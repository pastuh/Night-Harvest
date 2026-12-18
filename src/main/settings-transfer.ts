// Settings export and a safe import.
// Export: the exportable table keys (never the key, the profile or a file-only key), Tag Folders, Browse rules and
// tag display names, as one JSON file. Import: read (size-limited), normalize through the table and the store's
// rule normalizers, preview the changes (nothing written), then on confirm take an own-kind snapshot FIRST and write
// through the existing save handlers (one settings save, so every effect runs once). One pending import at a time.
import { randomBytes } from 'crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'fs'
import { basename, join } from 'path'
import type {
  AppSettings,
  AppSettingsSave,
  RulesSaveResult,
  SettingsSaveResult,
  SettingsWarningCode,
  TagFolderRule,
  WatchRule
} from '../shared/types'
import { isSettingKey, sanitizeSettingsPatch } from '../shared/settings-schema'
import { normalizeTagDisplayNames } from '../shared/persisted-ui'
import {
  SETTINGS_EXPORT_FORMAT,
  SETTINGS_EXPORT_FORMAT_VERSION,
  SETTINGS_IMPORT_MAX_BYTES,
  exportableSettingKeys,
  folderSettingKeys,
  sameSettingValue,
  type SettingsExportFile,
  type SettingsExportReply,
  type SettingsImportApplyOptions,
  type SettingsImportApplyResult,
  type SettingsImportIgnored,
  type SettingsImportPart,
  type SettingsImportPreviewReply,
  type SettingsValueChange
} from '../shared/settings-transfer'
import { SETTINGS_FILE, createSettingsSnapshot } from './data-backup'
import {
  SETTINGS_VERSION,
  getSettings,
  getSettingsStorageState,
  getTagDisplayNames,
  getTagRules,
  getWatchRules,
  migrateWatchRule,
  saveTagDisplayNamesResult
} from './settings-store'

type MaybePromise<T> = T | Promise<T>

interface SettingsTransferDeps {
  /** settings-save handlers: effects run once per call. */
  saveSettings: (partial: AppSettingsSave) => Promise<SettingsSaveResult>
  saveTagRules: (rules: TagFolderRule[]) => MaybePromise<RulesSaveResult<TagFolderRule>>
  saveWatchRules: (rules: WatchRule[]) => MaybePromise<RulesSaveResult<WatchRule>>
  appVersion: () => string
  userDataDir: () => string
  now?: () => Date
  newToken?: () => string
}

interface SettingsTransfer {
  buildExport(): SettingsExportFile
  exportTo(filePath: string): Promise<SettingsExportReply>
  previewFile(filePath: string): Promise<SettingsImportPreviewReply>
  previewText(text: string, fileName: string): SettingsImportPreviewReply
  apply(options: SettingsImportApplyOptions): Promise<SettingsImportApplyResult>
}

/** What a confirmed import writes; only the parts present in the file. */
interface PendingImport {
  token: string
  settings?: Partial<AppSettings>
  tagRules?: TagFolderRule[]
  watchRules?: WatchRule[]
  tagDisplayNames?: Record<string, string>
}

const STORAGE_ERRORS = ['storageReadOnly', 'storageWriteFailed'] as const
type StorageError = (typeof STORAGE_ERRORS)[number]

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * The text of the `settings-import` snapshot. A plain key (plain mode, or encryption unavailable) is
 * removed (empty string), so the backup never holds it; a sealed `secureApiKey` blob stays (useless without the
 * OS key). Restoring a snapshot with `apiKey: 'removed'` therefore needs the key entered again. Text that is not a
 * JSON object throws: the import then stops with `snapshotFailed` rather than copy bytes that may hold the key.
 */
function importSnapshotContent(text: string): { content: string; apiKey: 'removed' | 'sealed' | 'none' } {
  const raw: unknown = JSON.parse(text)
  if (!isPlainRecord(raw)) throw new Error('The settings file is not a JSON object')
  const settings = raw.settings
  if (isPlainRecord(settings) && typeof settings.apiKey === 'string' && settings.apiKey !== '') {
    return { content: JSON.stringify({ ...raw, settings: { ...settings, apiKey: '' } }, undefined, '\t'), apiKey: 'removed' }
  }
  return { content: JSON.stringify(raw, undefined, '\t'), apiKey: raw.secureApiKey !== undefined ? 'sealed' : 'none' }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** JSON copy: the file holds data only, and no stored object is shared with the caller. */
function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

const TAG_RULE_MODEL_TYPES: readonly string[] = ['LORA', 'Checkpoint'] satisfies NonNullable<TagFolderRule['assignmentModelType']>[]

/**
 * One Tag Folders rule against the `TagFolderRule` type (src/shared/types.ts): `id`, `tagName`,
 * `folderPath` strings; optional `subfolderName` / `assignmentBaseModel` strings, `customAssignment` boolean,
 * `assignmentModelType` 'LORA' | 'Checkpoint', `priority` finite number. A wrong field makes the rule (and the file)
 * invalid, because the effects after the save (applyCustomAssignmentDefaults) rely on the shape. Only the known
 * fields are copied, so an unknown field (also `__proto__`) is dropped.
 */
function readTagRule(raw: unknown): TagFolderRule | null {
  if (!isPlainObject(raw)) return null
  const own = (key: string): boolean => Object.prototype.hasOwnProperty.call(raw, key)
  const { id, tagName, folderPath } = raw
  if (typeof id !== 'string' || typeof tagName !== 'string' || typeof folderPath !== 'string') return null
  const rule: TagFolderRule = { id, tagName, folderPath }
  if (own('subfolderName')) {
    if (typeof raw.subfolderName !== 'string') return null
    rule.subfolderName = raw.subfolderName
  }
  if (own('customAssignment')) {
    if (typeof raw.customAssignment !== 'boolean') return null
    rule.customAssignment = raw.customAssignment
  }
  if (own('assignmentModelType')) {
    if (typeof raw.assignmentModelType !== 'string' || !TAG_RULE_MODEL_TYPES.includes(raw.assignmentModelType)) return null
    rule.assignmentModelType = raw.assignmentModelType as TagFolderRule['assignmentModelType']
  }
  if (own('assignmentBaseModel')) {
    if (typeof raw.assignmentBaseModel !== 'string') return null
    rule.assignmentBaseModel = raw.assignmentBaseModel
  }
  if (own('priority')) {
    if (typeof raw.priority !== 'number' || !Number.isFinite(raw.priority)) return null
    rule.priority = raw.priority
  }
  return rule
}

/** Tag Folders of the file; one malformed rule makes the list (and the file) wrongFormat. */
function readTagRules(raw: unknown): TagFolderRule[] | null {
  if (!Array.isArray(raw)) return null
  const rules: TagFolderRule[] = []
  for (const item of raw) {
    const rule = readTagRule(item)
    if (!rule) return null
    rules.push(rule)
  }
  return rules
}

/** Browse rules through the store's read normalizer; a non-object item makes the list garbage. */
function readWatchRules(raw: unknown): WatchRule[] | null {
  if (!Array.isArray(raw)) return null
  if (!raw.every(isPlainObject)) return null
  return cloneJson((raw as Record<string, unknown>[]).map((rule) => migrateWatchRule(rule)))
}

type ParsedSettings = { settings: Partial<AppSettings>; ignored: SettingsImportIgnored[] }

/**
 * Each key of the file through the table, one at a time so the reason is per key: not a table key -> unknown;
 * a table key that is not exportable (secret, legacy, main- or file-written, header switch) -> notExportable;
 * a value the table drops or changes (wrong type, out of range, bad items) -> invalid. Ignored entries never hold
 * the value.
 */
function readSettings(raw: Record<string, unknown>): ParsedSettings {
  const exportable = new Set<string>(exportableSettingKeys())
  const settings: Record<string, unknown> = {}
  const ignored: SettingsImportIgnored[] = []
  for (const [key, value] of Object.entries(raw)) {
    if (!isSettingKey(key)) {
      ignored.push({ key, reason: 'unknown' })
      continue
    }
    if (!exportable.has(key)) {
      ignored.push({ key, reason: 'notExportable' })
      continue
    }
    const { patch, issues } = sanitizeSettingsPatch({ [key]: value }, 'renderer')
    if (issues.length > 0 || !Object.prototype.hasOwnProperty.call(patch, key)) {
      ignored.push({ key, reason: 'invalid' })
      continue
    }
    settings[key] = (patch as Record<string, unknown>)[key]
  }
  return { settings: settings as Partial<AppSettings>, ignored }
}

function newRandomToken(): string {
  return randomBytes(16).toString('hex')
}

export function createSettingsTransfer(deps: SettingsTransferDeps): SettingsTransfer {
  const now = deps.now ?? (() => new Date())
  const newToken = deps.newToken ?? newRandomToken
  let pending: PendingImport | null = null

  function buildExport(): SettingsExportFile {
    const current = getSettings() as unknown as Record<string, unknown>
    const settings: Record<string, unknown> = {}
    for (const key of exportableSettingKeys()) {
      if (current[key] !== undefined) settings[key] = cloneJson(current[key])
    }
    // Never-stored display names stay absent, so an import of this file keeps them never-stored.
    const names = getTagDisplayNames()
    return {
      format: SETTINGS_EXPORT_FORMAT,
      formatVersion: SETTINGS_EXPORT_FORMAT_VERSION,
      appVersion: deps.appVersion(),
      exportedAt: now().toISOString(),
      settings: settings as Partial<AppSettings>,
      tagRules: cloneJson(getTagRules()),
      watchRules: cloneJson(getWatchRules()),
      ...(names ? { tagDisplayNames: names } : {})
    }
  }

  async function exportTo(filePath: string): Promise<SettingsExportReply> {
    const file = buildExport()
    try {
      writeFileSync(filePath, JSON.stringify(file, null, 2), 'utf8')
    } catch (error) {
      // Name only: the message quotes the path.
      console.warn(`[settings] Settings export failed (${error instanceof Error ? error.name : 'error'})`)
      return { saved: false, error: 'writeFailed' }
    }
    return {
      saved: true,
      fileName: basename(filePath),
      counts: { settings: Object.keys(file.settings).length, tagRules: file.tagRules.length, watchRules: file.watchRules.length }
    }
  }

  function previewText(text: string, fileName: string): SettingsImportPreviewReply {
    let parsed: unknown
    try {
      parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
    } catch {
      return { ok: false, error: 'notJson' }
    }
    if (!isPlainObject(parsed) || parsed.format !== SETTINGS_EXPORT_FORMAT) return { ok: false, error: 'wrongFormat' }
    const version = parsed.formatVersion
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) return { ok: false, error: 'wrongFormat' }
    if (version > SETTINGS_EXPORT_FORMAT_VERSION) return { ok: false, error: 'newerFormat' }
    if (parsed.settings !== undefined && !isPlainObject(parsed.settings)) return { ok: false, error: 'wrongFormat' }
    if (parsed.tagDisplayNames !== undefined && !isPlainObject(parsed.tagDisplayNames)) return { ok: false, error: 'wrongFormat' }
    const tagRules = parsed.tagRules === undefined ? undefined : readTagRules(parsed.tagRules)
    const watchRules = parsed.watchRules === undefined ? undefined : readWatchRules(parsed.watchRules)
    if (tagRules === null || watchRules === null) return { ok: false, error: 'wrongFormat' }
    const tagDisplayNames = parsed.tagDisplayNames === undefined ? undefined : normalizeTagDisplayNames(parsed.tagDisplayNames)

    const fileSettings = parsed.settings as Record<string, unknown> | undefined
    const { settings, ignored } = readSettings(fileSettings ?? {})
    const current = getSettings() as unknown as Record<string, unknown>
    const folders = new Set<string>(folderSettingKeys())
    const changes: SettingsValueChange[] = []
    const folderChanges: SettingsValueChange[] = []
    for (const [key, to] of Object.entries(settings)) {
      const from = current[key]
      if (sameSettingValue(from, to)) continue
      ;(folders.has(key) ? folderChanges : changes).push({ key, from: cloneJsonOrUndefined(from), to: cloneJson(to) })
    }
    const currentTagRules = getTagRules().length
    const currentWatchRules = getWatchRules().length
    const currentNames = Object.keys(getTagDisplayNames() ?? {}).length

    const token = newToken()
    // One pending import: a new preview replaces (expires) the older one.
    pending = { token, settings: fileSettings === undefined ? undefined : settings, tagRules, watchRules, tagDisplayNames }
    return {
      ok: true,
      preview: {
        token,
        fileName: basename(fileName),
        appVersion: typeof parsed.appVersion === 'string' ? parsed.appVersion : '',
        exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '',
        changes,
        folders: folderChanges,
        ignored,
        tagRules: { current: currentTagRules, incoming: tagRules?.length ?? currentTagRules },
        tagRulesWithFolderPath: (tagRules ?? []).filter((rule) => rule.folderPath.trim() !== '').length,
        watchRules: { current: currentWatchRules, incoming: watchRules?.length ?? currentWatchRules },
        tagDisplayNames: { current: currentNames, incoming: tagDisplayNames ? Object.keys(tagDisplayNames).length : currentNames }
      }
    }
  }

  async function previewFile(filePath: string): Promise<SettingsImportPreviewReply> {
    let text: string
    try {
      const stat = statSync(filePath)
      if (!stat.isFile()) return { ok: false, error: 'readFailed' }
      // The file is not read at all when it is too large.
      if (stat.size > SETTINGS_IMPORT_MAX_BYTES) return { ok: false, error: 'tooLarge' }
      text = readFileSync(filePath, 'utf8')
    } catch {
      return { ok: false, error: 'readFailed' }
    }
    return previewText(text, filePath)
  }

  function storageError(warnings: readonly { code: SettingsWarningCode }[]): StorageError | null {
    for (const code of STORAGE_ERRORS) if (warnings.some((w) => w.code === code)) return code
    return null
  }

  async function apply(options: SettingsImportApplyOptions): Promise<SettingsImportApplyResult> {
    const item = pending
    if (!item || !options || typeof options.token !== 'string' || options.token !== item.token) {
      return { ok: false, error: 'expired', warnings: [], written: [] }
    }
    // Consumed on use: a second click (or a retry after a failure) needs a new preview.
    pending = null

    try {
      getSettings()
      if (getSettingsStorageState().readOnly) return { ok: false, error: 'storageReadOnly', warnings: [], written: [] }
    } catch {
      return { ok: false, error: 'applyFailed', warnings: [], written: [] }
    }

    // Snapshot FIRST: nothing is written unless the copy of the current file is complete. A profile without a
    // settings file yet has nothing to keep.
    let snapshot: string | undefined
    try {
      const userDataDir = deps.userDataDir()
      const liveFile = join(userDataDir, SETTINGS_FILE)
      if (existsSync(liveFile)) {
        const { content, apiKey } = importSnapshotContent(readFileSync(liveFile, 'utf8'))
        snapshot = createSettingsSnapshot({
          userDataDir,
          kind: 'settings-import',
          fromVersion: SETTINGS_VERSION,
          toVersion: SETTINGS_VERSION,
          now,
          content,
          meta: { apiKey }
        }).name
      }
    } catch (error) {
      console.warn(`[settings] Snapshot before the settings import failed (${error instanceof Error ? error.name : 'error'})`)
      return { ok: false, error: 'snapshotFailed', warnings: [], written: [] }
    }

    const warnings = new Set<SettingsWarningCode>()
    const written: SettingsImportPart[] = []
    const done = (error?: StorageError | 'applyFailed'): SettingsImportApplyResult => ({
      ok: !error,
      ...(error ? { error } : {}),
      ...(snapshot ? { snapshot } : {}),
      warnings: [...warnings],
      written: [...written]
    })

    /**
     * One part through its save. A throw (the save or one of its effects) becomes `applyFailed`, never an
     * IPC rejection; the part counts as written when the stored value changed before the throw.
     */
    async function step(
      part: SettingsImportPart,
      read: () => unknown,
      run: () => MaybePromise<{ warnings: readonly { code: SettingsWarningCode }[] }>
    ): Promise<StorageError | 'applyFailed' | null> {
      const before = read()
      try {
        const result = await run()
        for (const w of result.warnings) warnings.add(w.code)
        const error = storageError(result.warnings)
        if (error) return error
        written.push(part)
        return null
      } catch (error) {
        console.warn(`[settings] Settings import: saving ${part} failed (${error instanceof Error ? error.name : 'error'})`)
        try {
          if (!sameSettingValue(before, read())) written.push(part)
        } catch {
          // The store cannot be read: report the part as possibly written, so the renderer reloads it.
          written.push(part)
        }
        return 'applyFailed'
      }
    }

    try {
      if (item.settings) {
        const patch: Record<string, unknown> = cloneJson(item.settings)
        if (options.skipFolders === true) for (const key of folderSettingKeys()) delete patch[key]
        // ONE save for the whole import, so each effect row runs once.
        const error = await step('settings', getSettings, () => deps.saveSettings(patch as AppSettingsSave))
        if (error) return done(error)
      }
      const tagRules = item.tagRules
      if (tagRules) {
        const error = await step('tagRules', getTagRules, () => deps.saveTagRules(cloneJson(tagRules)))
        if (error) return done(error)
      }
      const watchRules = item.watchRules
      if (watchRules) {
        const error = await step('watchRules', getWatchRules, () => deps.saveWatchRules(cloneJson(watchRules)))
        if (error) return done(error)
      }
      const names = item.tagDisplayNames
      if (names) {
        const error = await step('tagDisplayNames', getTagDisplayNames, () => {
          const result = saveTagDisplayNamesResult(names)
          return { warnings: result.notSaved ? [{ code: result.notSaved }] : [] }
        })
        if (error) return done(error)
      }
    } catch (error) {
      console.warn(`[settings] Settings import failed (${error instanceof Error ? error.name : 'error'})`)
      return done('applyFailed')
    }
    return done()
  }

  return { buildExport, exportTo, previewFile, previewText, apply }
}

function cloneJsonOrUndefined(value: unknown): unknown {
  return value === undefined ? undefined : cloneJson(value)
}
