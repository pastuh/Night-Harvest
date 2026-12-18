// The main-process save contract behind `settings:save`, `tagRules:save` and
// `watchRules:save`. Results instead of throws (`{ settings, warnings }`, `{ rules, warnings }`), no-op detection,
// and the effect table: the cheap storage effects run on every changed save, the expensive ones only for their
// keys. The Civitai profile refresh runs after the reply. The effects are injected, so the handlers are tested in
// Node against the real settings store.
import type {
  ApiKeyCheckResult,
  ApiKeyTestResult,
  AppSettings,
  AppSettingsPublic,
  AppSettingsSave,
  RulesSaveResult,
  SettingsSaveResult,
  SettingsWarning,
  TagFolderRule,
  WatchRule
} from '../shared/types'
import { SCHEDULER_SETTING_KEYS } from '../shared/settings-schema'
import { settingsWarningsFromIssues } from '../shared/settings-save-result'
import { normalizeHiddenTags } from '../shared/tag-routing'
import { decideSettingsSaveStorage } from './settings-save-storage'
import { noteUserSettingsKeys } from './settings-forced'
import {
  getSettings,
  getWatchRules,
  recordApiKeyCheck,
  removeApiKey,
  saveSettings,
  saveSettingsFromUiResult,
  saveTagRulesResult,
  saveWatchRulesResult,
  toPublicSettings
} from './settings-store'

type SettingsEffectId = 'always' | 'launchAtLogin' | 'keepAwake' | 'tray' | 'apiKey' | 'scheduler' | 'tagPolicy'

interface SettingsEffectRow {
  id: SettingsEffectId
  /** `every`: any save that changes at least one key. */
  keys: 'every' | readonly (keyof AppSettings)[]
  does: string
}

/** A no-op patch runs no row. */
export const SETTINGS_EFFECTS: readonly SettingsEffectRow[] = [
  { id: 'always', keys: 'every',
    does: 'clearOutputPathReachCache, resetStorageAlertGate, storage decision (pause only when a saved drive is gone), broadcast' },
  { id: 'launchAtLogin', keys: ['launchAtLogin'], does: 'applyLaunchAtLogin' },
  { id: 'keepAwake', keys: ['keepAwakeWhileRunning'], does: 'keep-awake refresh' },
  { id: 'tray', keys: ['locale'], does: 'tray menu and tooltip in the chosen language (desktopNotices.syncTrayTexts)' },
  { id: 'apiKey', keys: ['apiKey'], does: 'client pool update, key refusals cleared, Civitai profile refresh after the reply' },
  { id: 'scheduler', keys: SCHEDULER_SETTING_KEYS,
    does: 'ensureSchedulerStarted (storage ok), scheduler.onSettingsChanged (interval, EA watcher, crawl policy)' },
  { id: 'tagPolicy', keys: ['hiddenTags', 'bannedTags'], does: 'scheduler.onTagPolicyChanged' }
]

/** The rows a save with these changed keys runs, in table order. */
export function settingsEffectsFor(changedKeys: readonly string[]): SettingsEffectId[] {
  if (changedKeys.length === 0) return []
  return SETTINGS_EFFECTS.filter((row) => row.keys === 'every' || row.keys.some((key) => changedKeys.includes(key))).map(
    (row) => row.id
  )
}

type TagLists = { paused: string[]; banned: string[] }
/** A classified `/me` result; a result without `outcome` (older fakes) counts as ok when it names a user. */
type CivitaiProfile = { civitaiUsername?: string; civitaiUserTier?: string; outcome?: ApiKeyCheckResult['outcome'] }

/** What ipc-handlers.ts provides (module state there: queue, scheduler, client pool, window). */
interface SettingsSaveEffects {
  resetStorageAlertGate(): void
  clearOutputPathReachCache(): void
  describeUnreachableOutputPath(folder: string): string | null
  notifyOutputStorageUnavailable(message: string): void
  pauseDownloads(): void
  broadcastSettings(settings: AppSettingsPublic): void
  applyLaunchAtLogin(enabled: boolean): void
  refreshKeepAwake(): void
  /** Rebuild the tray menu and tooltip when the language changed. */
  refreshTrayTexts(): void
  updateClientPool(domain: AppSettings['domain'], apiKey: string): void
  clearKeyAccessRefusals(): void
  ensureSchedulerStarted(): void
  onSettingsChanged(): void
  onTagPolicyChanged(previous: TagLists, next: TagLists): Promise<void>
  refreshCivitaiProfile(): Promise<CivitaiProfile>
  /** Test key: one `/me` request for this key, classified (never retried). */
  checkApiKey(apiKey: string): Promise<ApiKeyCheckResult>
  applyCustomAssignmentDefaults(rules: TagFolderRule[]): void
  onWatchRulesChanged(previous: WatchRule[], next: WatchRule[]): Promise<void>
}

interface SettingsSaveHandlers {
  saveSettings(partial: AppSettingsSave): Promise<SettingsSaveResult>
  saveTagRules(rules: TagFolderRule[]): RulesSaveResult<TagFolderRule>
  saveWatchRules(rules: WatchRule[]): Promise<RulesSaveResult<WatchRule>>
  /** Deletes the blob and the plain key, username and tier; client pool and key refusals follow. */
  removeApiKey(): Promise<SettingsSaveResult>
  /** One request per click (a click while one runs joins it); the result never holds the key. */
  testApiKey(): Promise<ApiKeyTestResult>
  /** Resolves when every background profile refresh has finished (tests). */
  profileRefreshSettled(): Promise<void>
}

function differingKeys(a: AppSettings, b: AppSettings): (keyof AppSettings)[] {
  const x = a as unknown as Record<string, unknown>
  const y = b as unknown as Record<string, unknown>
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].filter(
    (key) => x[key] !== y[key] && JSON.stringify(x[key]) !== JSON.stringify(y[key])
  ) as (keyof AppSettings)[]
}

const tagLists = (s: AppSettings): TagLists => ({
  paused: normalizeHiddenTags(s.hiddenTags ?? []),
  banned: normalizeHiddenTags(s.bannedTags ?? [])
})

export function createSettingsSaveHandlers(effects: SettingsSaveEffects): SettingsSaveHandlers {
  let profileSeq = 0
  const profileTasks = new Set<Promise<void>>()
  const publicNow = (): AppSettingsPublic => toPublicSettings(getSettings())
  /** The settings the effects last ran for (initIpc builds the client pool and the scheduler from these). */
  let applied: AppSettings = getSettings()

  /** After the reply: only the newest request for the key still stored is applied. */
  function refreshProfileLater(apiKey: string): void {
    const seq = ++profileSeq
    const task = (async () => {
      let me: CivitaiProfile
      try {
        me = await effects.refreshCivitaiProfile()
      } catch {
        me = { outcome: 'unreachable' }
      }
      if (seq !== profileSeq || getSettings().apiKey !== apiKey) return
      // A 401/403 marks the key rejected, so Settings stops saying "Key saved".
      const outcome = me.outcome ?? (me.civitaiUsername ? 'ok' : 'unreachable')
      recordApiKeyCheck(apiKey, outcome)
      const named = outcome === 'ok'
      saveSettings({ civitaiUsername: named ? me.civitaiUsername : undefined, civitaiUserTier: named ? me.civitaiUserTier : undefined })
      effects.broadcastSettings(publicNow())
    })().catch((error: unknown) => {
      // Name only: an error message from a request may quote a URL or header.
      console.warn(`[settings] Civitai profile refresh after a key change failed (${error instanceof Error ? error.name : 'error'})`)
    })
    profileTasks.add(task)
    void task.finally(() => profileTasks.delete(task))
  }

  async function saveSettingsHandler(partial: AppSettingsSave): Promise<SettingsSaveResult> {
    const outcome = saveSettingsFromUiResult(partial)
    const warnings: SettingsWarning[] = settingsWarningsFromIssues(outcome.issues)
    if (outcome.notSaved) {
      // Nothing changed in the file or in memory: no effect, no broadcast.
      warnings.push({ code: outcome.notSaved.code })
      return { settings: publicNow(), warnings }
    }
    // A patch that changes nothing runs nothing.
    if (outcome.changedKeys.length === 0) return { settings: publicNow(), warnings }
    // The user decided the pause again, so a forced-pause reason no longer applies.
    noteUserSettingsKeys(outcome.changedKeys)
    const prev = outcome.previous
    const next = outcome.settings
    // Effects also cover what changed since the last handled save without one (a hand edit reloaded from disk, a
    // main-process flip), so the next changed save applies it.
    const before = applied
    const effectKeys = [...new Set([...outcome.changedKeys, ...differingKeys(before, next)])]
    applied = next
    const run = new Set(settingsEffectsFor(effectKeys))
    const changed = (key: keyof AppSettings): boolean => effectKeys.includes(key)

    if (run.has('keepAwake')) effects.refreshKeepAwake()
    if (run.has('launchAtLogin')) effects.applyLaunchAtLogin(next.launchAtLogin)
    if (run.has('tray')) effects.refreshTrayTexts()
    effects.resetStorageAlertGate()
    effects.clearOutputPathReachCache()
    // Empty or just-edited folders are drafts; pause only when a saved drive is gone (on every changed
    // save). pump() and start() still refuse to download while any folder is unreachable.
    const storage = decideSettingsSaveStorage(prev, next, effects.describeUnreachableOutputPath)
    if (storage.action === 'pause') {
      effects.notifyOutputStorageUnavailable(storage.message)
      effects.pauseDownloads()
      warnings.push({ code: 'storagePaused', message: storage.message })
    } else {
      if (storage.action === 'draft') warnings.push({ code: 'storageDraft', message: storage.message })
      // ensureSchedulerStarted() raises the storage notice itself, so only call it when ok.
      if (storage.action === 'ok' && run.has('scheduler')) effects.ensureSchedulerStarted()
    }
    if (run.has('apiKey')) {
      effects.updateClientPool(next.domain, next.apiKey)
      effects.clearKeyAccessRefusals()
    }
    // The lists the scheduler last applied (`before`), not only this save's start.
    if (run.has('tagPolicy')) await effects.onTagPolicyChanged(tagLists(before), tagLists(next))
    if (run.has('scheduler')) effects.onSettingsChanged()
    if (changed('apiKey')) {
      if (next.apiKey) refreshProfileLater(next.apiKey)
      else if (before.apiKey) saveSettings({ civitaiUsername: undefined, civitaiUserTier: undefined })
    }
    const settings = publicNow()
    // On a pause the offline policy (notifyOutputStorageUnavailable) broadcasts.
    if (storage.action !== 'pause') effects.broadcastSettings(settings)
    return { settings, warnings }
  }

  /** A click joins a running test only for the same key value. */
  let testInFlight: { apiKey: string; run: Promise<ApiKeyTestResult> } | null = null

  async function runKeyTest(apiKey: string): Promise<ApiKeyTestResult> {
    let result: ApiKeyCheckResult
    try {
      result = await effects.checkApiKey(apiKey)
    } catch {
      result = { outcome: 'unreachable' }
    }
    // Only fields without a key value leave main.
    result = {
      outcome: result.outcome,
      ...(result.httpStatus !== undefined ? { httpStatus: result.httpStatus } : {}),
      ...(result.outcome === 'ok' && result.civitaiUsername ? { civitaiUsername: result.civitaiUsername } : {}),
      ...(result.outcome === 'ok' && result.civitaiUserTier ? { civitaiUserTier: result.civitaiUserTier } : {})
    }
    if (getSettings().apiKey !== apiKey) return { result, settings: publicNow() }
    recordApiKeyCheck(apiKey, result.outcome)
    if (result.outcome === 'ok') saveSettings({ civitaiUsername: result.civitaiUsername, civitaiUserTier: result.civitaiUserTier })
    const settings = publicNow()
    effects.broadcastSettings(settings)
    return { result, settings }
  }

  return {
    saveSettings: saveSettingsHandler,

    async removeApiKey() {
      const removed = removeApiKey()
      if (removed.notSaved) return { settings: publicNow(), warnings: [{ code: removed.notSaved.code }] }
      // A profile refresh still running for the removed key must not write its name back.
      profileSeq++
      applied = removed.settings
      effects.updateClientPool(removed.settings.domain, '')
      effects.clearKeyAccessRefusals()
      const settings = publicNow()
      effects.broadcastSettings(settings)
      return { settings, warnings: [] }
    },

    testApiKey() {
      const apiKey = getSettings().apiKey
      if (!apiKey) return Promise.resolve({ result: { outcome: 'none' }, settings: publicNow() })
      if (testInFlight?.apiKey === apiKey) return testInFlight.run
      const entry: { apiKey: string; run: Promise<ApiKeyTestResult> } = { apiKey, run: Promise.resolve(null as never) }
      entry.run = runKeyTest(apiKey).finally(() => {
        if (testInFlight === entry) testInFlight = null
      })
      testInFlight = entry
      return entry.run
    },

    saveTagRules(rules) {
      const saved = saveTagRulesResult(rules)
      if (saved.notSaved) return { rules: saved.rules, warnings: [{ code: saved.notSaved }] }
      effects.applyCustomAssignmentDefaults(saved.rules)
      return { rules: saved.rules, warnings: [] }
    },

    async saveWatchRules(rules) {
      const prev = getWatchRules()
      const saved = saveWatchRulesResult(rules)
      if (saved.notSaved) return { rules: saved.rules, warnings: [{ code: saved.notSaved }] }
      await effects.onWatchRulesChanged(prev, saved.rules)
      return { rules: saved.rules, warnings: [] }
    },

    async profileRefreshSettled() {
      while (profileTasks.size > 0) await Promise.all([...profileTasks])
    }
  }
}
