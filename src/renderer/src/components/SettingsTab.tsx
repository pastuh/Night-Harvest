import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { intlLocale, normalizeLocale, type AppLocale } from '../../../shared/locale'
import type {
  ApiKeyCheckResult,
  AppSettings,
  AppSettingsPublic,
  AppSettingsSave,
  ContentFilter,
  SettingsForcedReason
} from '../../../shared/types'
import { PERSIST_VIEW_PREFS } from '../../../shared/persisted-ui'
import { preserveFiltersLabelKeys } from '../view-prefs'
import {
  HASH_VERIFY_BATCH,
  type HashVerifyMismatch,
  type LibrarySyncPreview,
  type MaintenanceJobKind,
  type SlugRenamePlan
} from '../../../shared/maintenance'
import { useMaintenanceState } from '../hooks/useMaintenanceState'
import {
  hashCursorText,
  hashResultText,
  maintenanceBusyText,
  maintenanceJobLabel,
  maintenanceLastText,
  maintenanceProgressText,
  redownloadOutcomeText,
  renameResultText,
  videoSyncResultText
} from '../utils/maintenance-text'
import { storageNotSavedCode } from '../../../shared/settings-save-result'
import { DEFAULT_ACTIVITY_LOG_TOPICS, resolveActivityLogTopics, type ActivityLogTopic } from '../../../shared/activity-log-policy'
import { GRID_SIZE_MAX_PX, GRID_SIZE_MIN_PX, clampGridSizePx } from '../../../shared/grid-size'
import {
  computeOptimizationScore,
  diffOptimizationSettings,
  nearestOptimizationRing,
  optimizationSlicesEqual,
  optimizationStepForSettings,
  settingsForOptimizationStep,
  sliceOptimizationSettings,
  type OptimizationChange,
  type OptimizationChangeField
} from '../../../shared/optimization-score'
import { formatLibrarySyncSummary } from '../utils/library-sync-summary'
import { createSettingsSaveQueue, type SettingsEditMode, type SettingsSaveQueue } from '../utils/settings-draft'
import { useI18n, type MessageKey, type TranslateFn } from '../i18n/context'
import { ipcErrorText } from '../utils/ipc-error'
import { modelNameText } from '../utils/civitai-labels'
import { RangeSlider } from './RangeSlider'
import { ExplainLabel, ExplainNote, ExplainToggle, SettingsExplainScope, SettingsExplainState } from './settings/SettingsExplain'
import { ConfirmModal } from './ConfirmModal'
import { LocaleOptions } from './LocaleOptions'
import { useAppInfo } from '../hooks/useAppInfo'
import { UnsavedChangesPrompt, useGuardedImport, useSettingsQuitFlush } from '../hooks/useUnsavedGuard'
import { SETTINGS_SCHEMA } from '../../../shared/settings-schema'
import {
  matchesSettingsFilter,
  settingsLayout,
  settingsRowGroup,
  settingsRowTextKeys,
  type LabeledSettingKey,
  type SettingsRowId,
  type SettingsSectionId
} from './settings/settings-layout'
import {
  resetSectionPatch,
  resettableSectionKeys,
  type SettingsImportPart,
  type SettingsImportPreview,
  type SettingsValueChange
} from '../../../shared/settings-transfer'

/** Eight sections from the table; computed once. */
const layout = settingsLayout()
/** Sections with a "Reset section…" button (rows that a reset may put back to the defaults). */
const RESETTABLE_SECTIONS: ReadonlySet<SettingsSectionId> = new Set(
  layout.filter((section) => resettableSectionKeys(section.id).length > 0).map((section) => section.id)
)
const SCHEMA_LABELS = SETTINGS_SCHEMA as unknown as Record<string, { labelKey?: string } | undefined>
/**
 * Rows kept mounted but never shown, the filter included. Start with Windows: from a source run
 * the login entry would start an empty Electron window; the stored value and its save path stay as they are.
 */
const HIDDEN_ROWS: ReadonlySet<SettingsRowId> = new Set<SettingsRowId>(['launchAtLogin'])

/** A setting's Settings label, or its key when it has no row. */
function settingLabel(t: TranslateFn, key: string): string {
  const labelKey = SCHEMA_LABELS[key]?.labelKey
  return labelKey ? t(labelKey as MessageKey) : key
}

/** A value in a reset or import list (booleans on/off, lists as a count). */
function settingValueText(t: TranslateFn, value: unknown): string {
  if (typeof value === 'boolean') return t(value ? 'settings.reset.on' : 'settings.reset.off')
  if (Array.isArray(value)) return String(value.length)
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'object') return String(Object.keys(value as object).length)
  return String(value)
}

function settingChangeText(t: TranslateFn, change: SettingsValueChange): string {
  return `${settingLabel(t, change.key)}: ${settingValueText(t, change.from)} → ${settingValueText(t, change.to)}`
}
const SECTION_CLASS: Partial<Record<SettingsSectionId, string>> = {
  maintenance: 'settings-maintenance',
  optimization: 'settings-optimization'
}

/** The key line under the field; `apiKeyStatus` missing (an older main) keeps the old "Key saved". */
function apiKeyStatusText(t: TranslateFn, settings: AppSettingsPublic): string | null {
  switch (settings.apiKeyStatus) {
    case undefined:
      return settings.hasApiKey ? t('settings.notes.keySaved') : null
    case 'pending':
      return t('settings.apiKeyStore.statusPending')
    case 'none':
      return null
    case 'ok':
      return t('settings.apiKeyStore.statusOk')
    case 'unverified':
      return t('settings.apiKeyStore.statusUnverified')
    case 'rejected':
      return t('settings.apiKeyStore.statusRejected')
    case 'unreadable':
      return t('settings.apiKeyStore.statusUnreadable')
    case 'plain':
      return settings.apiKeyStorage === 'plain' ? t('settings.apiKeyStore.statusPlainChosen') : t('settings.apiKeyStore.statusPlain')
  }
}

function apiKeyTestText(t: TranslateFn, result: ApiKeyCheckResult): string {
  switch (result.outcome) {
    case 'ok': {
      if (!result.civitaiUsername) return t('settings.apiKeyStore.testOkNoUser')
      const user = result.civitaiUserTier ? `${result.civitaiUsername} (${result.civitaiUserTier})` : result.civitaiUsername
      return t('settings.apiKeyStore.testOk', { user })
    }
    case 'rejected':
      return t('settings.apiKeyStore.testRejected')
    case 'limited':
      return t('settings.apiKeyStore.testLimited')
    case 'unreachable':
      return t('settings.apiKeyStore.testUnreachable')
    case 'error':
      return t('settings.apiKeyStore.testError', { status: result.httpStatus ?? '?' })
    case 'none':
      return t('settings.apiKeyStore.testNone')
  }
}

interface Props {
  settings: AppSettingsPublic
  /** Resolves with the server settings after the save (or nothing); rejects when it was not stored. */
  onSave: (partial: AppSettingsSave) => Promise<AppSettingsPublic | void | undefined>
  /** Same gate as header Night — returns false if folders/drive block enable. */
  onSetNightMode?: (enabled: boolean) => Promise<boolean>
  /** The header's ⏸ handler (checked = paused); without it the row edits crawlAutoDownload. */
  onSetDownloadsPaused?: (paused: boolean) => Promise<unknown>
  /** Why main paused downloads (shown only while they are paused). */
  downloadsPausedReason?: SettingsForcedReason | null
  /** The header's Auto / Manual handler (reconciles the queue on Auto). */
  onSetQueueMode?: (manual: boolean) => Promise<unknown>
  /** The Blocked tags links (Browse = `watch`). */
  onOpenTab?: (tab: 'watch' | 'missing') => void
  onOpenHelp?: () => void
  onRefreshInventory?: (
    syncDiskOrOpts?: boolean | import('../../../shared/types').InventoryGetOptions
  ) => Promise<import('../../../shared/types').InventoryGetResult | null>
  onWithBusy?: <T,>(
    message: string,
    action: () => Promise<T>,
    subMessage?: string,
    options?: { onCancel?: () => void }
  ) => Promise<T>
  tagSuggestions?: string[]
  /** After an import wrote rules (main broadcasts only the settings; the app re-reads the written rule lists). */
  onSettingsImported?: (written: readonly SettingsImportPart[]) => void | Promise<void>
}

export function SettingsTab({
  settings,
  onSave,
  onSetNightMode,
  onSetDownloadsPaused,
  downloadsPausedReason,
  onSetQueueMode,
  onOpenTab,
  onOpenHelp,
  onRefreshInventory,
  onWithBusy,
  onSettingsImported
}: Props) {
  const { t, locale } = useI18n()
  // One save queue per mount; only dirty keys are sent, an echo never replaces an edit.
  const onSaveRef = useRef(onSave)
  onSaveRef.current = onSave
  const queueRef = useRef<SettingsSaveQueue | null>(null)
  if (!queueRef.current) {
    queueRef.current = createSettingsSaveQueue({ server: settings, save: (patch) => onSaveRef.current(patch) })
  }
  const queue = queueRef.current
  const [snapshot, setSnapshot] = useState(() => queue.getSnapshot())
  const draft = snapshot.draft
  const downloadsPaused = draft.crawlAutoDownload === false
  const preserveFilterKeys = preserveFiltersLabelKeys(PERSIST_VIEW_PREFS)
  const typedApiKey = typeof snapshot.state.dirty.apiKey === 'string' ? snapshot.state.dirty.apiKey : ''
  const [nightError, setNightError] = useState<string | null>(null)
  const [policyError, setPolicyError] = useState<string | null>(null)
  const [videoSyncPending, setVideoSyncPending] = useState<number | null>(null)
  // The running job, last results, cursor and mismatches come from main.
  const [maintenance, setMaintenance] = useMaintenanceState()
  const maintenanceRunning = maintenance.running
  const [renamePlan, setRenamePlan] = useState<SlugRenamePlan | null>(null)
  const [syncPreview, setSyncPreview] = useState<LibrarySyncPreview | null>(null)
  const [maintenanceAsking, setMaintenanceAsking] = useState(false)
  const [maintenanceNote, setMaintenanceNote] = useState<{ kind: MaintenanceJobKind; text: string } | null>(null)
  const [redownloadTarget, setRedownloadTarget] = useState<HashVerifyMismatch | null>(null)
  const [mismatchNote, setMismatchNote] = useState<string | null>(null)
  const maintenanceBlocked = maintenanceRunning !== null || maintenanceAsking
  const [logFolderError, setLogFolderError] = useState<string | null>(null)
  const [diagnosticsStatus, setDiagnosticsStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  const appInfo = useAppInfo()
  const [optimizationChanges, setOptimizationChanges] = useState<OptimizationChange[]>([])
  /** When set, slider thumb follows the preset rung (avoids jump vs computed score). */
  const [optimizationTarget, setOptimizationTarget] = useState<number | null>(null)
  /** Settings before this slider gesture — diffs stay meaningful while dragging. */
  const optimizationBaselineRef = useRef<ReturnType<typeof sliceOptimizationSettings> | null>(null)
  // Key status from main (memory only), Test key and Remove key (with confirm).
  const [keyTest, setKeyTest] = useState<{ busy: boolean; text: string | null }>({ busy: false, text: null })
  const [confirmRemoveKey, setConfirmRemoveKey] = useState(false)
  // Per-section reset (confirm first) and the settings export / import.
  const [resetAsk, setResetAsk] = useState<{
    section: SettingsSectionId
    changes: SettingsValueChange[]
    patch: AppSettingsSave
  } | null>(null)
  const [resetNothing, setResetNothing] = useState<SettingsSectionId | null>(null)
  const [transferBusy, setTransferBusy] = useState(false)
  const [transferNote, setTransferNote] = useState<string | null>(null)
  const [importPreview, setImportPreview] = useState<SettingsImportPreview | null>(null)
  const [skipFolders, setSkipFolders] = useState(false)
  const keyStatus = settings.apiKeyStatus
  const keyStatusText = apiKeyStatusText(t, settings)
  const keyStatusWarn = keyStatus === 'rejected' || keyStatus === 'unreadable' || keyStatus === 'plain'
  const keyShowsUser = keyStatus === undefined || keyStatus === 'ok' || keyStatus === 'unverified' || keyStatus === 'plain'
  const hadKeyRef = useRef(settings.hasApiKey)
  useEffect(() => {
    // A newly entered key starts without the previous key's Test / Remove message.
    if (settings.hasApiKey && !hadKeyRef.current) setKeyTest((prev) => (prev.busy ? prev : { busy: false, text: null }))
    hadKeyRef.current = settings.hasApiKey
  }, [settings.hasApiKey])

  const testKey = async (): Promise<void> => {
    setKeyTest({ busy: true, text: null })
    try {
      const { result } = await window.api.testApiKey()
      setKeyTest({ busy: false, text: apiKeyTestText(t, result) })
    } catch (err) {
      setKeyTest({ busy: false, text: t('settings.apiKeyStore.failed', { message: err instanceof Error ? err.message : String(err) }) })
    }
  }

  const removeKey = async (): Promise<void> => {
    setConfirmRemoveKey(false)
    try {
      const result = await window.api.removeApiKey()
      const notSaved = storageNotSavedCode(result.warnings)
      setKeyTest({
        busy: false,
        text: notSaved
          ? t(notSaved === 'storageReadOnly' ? 'settings.storage.readOnlyNotSaved' : 'settings.storage.writeFailed')
          : t('settings.apiKeyStore.removed')
      })
    } catch (err) {
      setKeyTest({ busy: false, text: t('settings.apiKeyStore.failed', { message: err instanceof Error ? err.message : String(err) }) })
    }
  }

  useEffect(() => {
    if (!(draft.browseVideoPreviews ?? settings.browseVideoPreviews)) {
      setVideoSyncPending(null)
      return
    }
    let cancelled = false
    void window.api.getVideoPreviewSyncPending().then((pending) => {
      if (!cancelled) setVideoSyncPending(pending)
    })
    return () => {
      cancelled = true
    }
  }, [draft.browseVideoPreviews, settings.browseVideoPreviews, maintenance.last.videoSync?.finishedAt])

  useEffect(() => {
    setSnapshot(queue.getSnapshot())
    const unsubscribe = queue.subscribe(setSnapshot)
    return () => {
      unsubscribe()
      // Leaving Settings inside the debounce window (or with a field not yet blurred) still saves the edit.
      void queue.flush().catch(() => {})
    }
  }, [queue])

  useEffect(() => {
    queue.setServer(settings)
  }, [queue, settings])

  useEffect(() => {
    // Main asks when the window hides or goes to the tray (`visibilitychange` may never fire there with
    // backgroundThrottling off); the visibility event is only an extra trigger.
    const flushPending = () => {
      void queue.flush().catch(() => {})
    }
    const offFlushRequest = window.api.onSettingsFlushRequest?.(flushPending)
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushPending()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      offFlushRequest?.()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [queue])

  // The quit handshake waits for this flush (pending and held edits) before main quits.
  useSettingsQuitFlush(() => queue.flush())
  const importGuard = useGuardedImport()

  useEffect(() => {
    const root = document.documentElement
    const gallery = draft.galleryGridMinPx ?? 160
    const queue = draft.queueGridMinPx ?? 160
    root.style.setProperty('--gallery-grid-min', `${gallery}px`)
    root.style.setProperty('--queue-grid-min', `${queue}px`)
    root.style.setProperty('--queue-card-width', `${queue}px`)
  }, [draft.galleryGridMinPx, draft.queueGridMinPx])

  const clearOptimizationResult = () => {
    setOptimizationChanges([])
    setOptimizationTarget(null)
    optimizationBaselineRef.current = null
  }

  /** A user edit: sliders and selects debounce, toggles save at once, text fields wait for blur or Enter. */
  const edit = (patch: AppSettingsSave, mode: SettingsEditMode) => {
    setNightError(null)
    queue.edit(patch, mode)
    clearOptimizationResult()
  }

  const update = <K extends keyof AppSettingsPublic>(
    key: K,
    value: AppSettingsPublic[K],
    mode: SettingsEditMode = 'debounce'
  ) => {
    edit({ [key]: value } as AppSettingsSave, mode)
  }

  const toggle = <K extends keyof AppSettingsPublic>(key: K, value: AppSettingsPublic[K]) => update(key, value, 'now')

  /** Props for a field that saves on blur or Enter only (folders, the key). */
  const commitOn = (key: keyof AppSettingsSave & string) => ({
    onBlur: () => queue.commit([key]),
    onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'Enter') queue.commit([key])
    }
  })

  const saveNow = () => {
    void queue.flush().catch(() => {})
  }

  const applyOptimizationSlider = (rawScore: number) => {
    const target = nearestOptimizationRing(rawScore)
    if (!optimizationBaselineRef.current) {
      optimizationBaselineRef.current = sliceOptimizationSettings(queue.getSnapshot().draft)
    }
    const next = settingsForOptimizationStep(target, optimizationBaselineRef.current)
    const changes = diffOptimizationSettings(optimizationBaselineRef.current, next)
    setOptimizationTarget(target)
    setOptimizationChanges(changes)
    // Only the keys that differ from the draft (an absent Reduce animations stays absent while it is off).
    const current = sliceOptimizationSettings(queue.getSnapshot().draft)
    // The slider's memory keys (level before Off, own Reduce animations) are written the same way; an absent
    // one is never written as undefined.
    const patch: Partial<Record<keyof typeof next, unknown>> = {}
    for (const key of Object.keys(next) as (keyof typeof next)[]) {
      if (next[key] !== undefined && next[key] !== current[key]) patch[key] = next[key]
    }
    if (Object.keys(patch).length > 0) queue.edit(patch as AppSettingsSave, 'debounce')
  }

  const pickLoraFolder = async () => {
    const path = await window.api.pickFolder()
    if (path) update('loraOutputFolder', path, 'now')
  }

  const pickCheckpointFolder = async () => {
    const path = await window.api.pickFolder()
    if (path) update('checkpointOutputFolder', path, 'now')
  }

  const pickMediaCacheFolder = async () => {
    const path = await window.api.pickFolder()
    if (path) update('mediaCacheFolder', path, 'now')
  }

  const hasAnyScanFolder = Boolean(
    draft.loraOutputFolder?.trim() || draft.checkpointOutputFolder?.trim()
  )
  const foldersReadyForHarvest = Boolean(
    draft.loraOutputFolder?.trim() && draft.checkpointOutputFolder?.trim()
  )

  const changeLocale = (locale: AppLocale) => {
    update('locale', locale, 'now')
  }

  const slugFormatLabel = (format: AppSettingsPublic['slugFormat']) => {
    if (format === 'versionName') return t('settings.options.slugVersionName')
    if (format === 'modelTitle') return t('settings.options.slugModelTitle')
    return t('settings.options.slugCompact')
  }

  // ---- Maintenance actions --------------------------------------------------------------------------------------
  const errorMessage = (err: unknown): string => ipcErrorText(t, locale, err)
  const failedNote = (kind: MaintenanceJobKind, err: unknown) =>
    setMaintenanceNote({ kind, text: t('settings.maintenance.failed', { message: errorMessage(err) }) })
  const cancelMaintenance = () => {
    void window.api.cancelMaintenance().catch(() => {})
  }
  const withJobOverlay = (message: string, sub: string, run: () => Promise<void>): Promise<void> =>
    onWithBusy ? onWithBusy(message, run, sub, { onCancel: cancelMaintenance }) : run()

  /** The dry run first; nothing is renamed or saved (slugFormat included) until the confirm. */
  const askRename = async () => {
    setMaintenanceNote(null)
    setMaintenanceAsking(true)
    try {
      const plan = await window.api.planSlugRename(draft.slugFormat ?? 'versionName')
      if (plan.toRename > 0) setRenamePlan(plan)
      else
        setMaintenanceNote({
          kind: 'rename',
          text: t('settings.maintenance.renameNothing', { matched: plan.matched, format: slugFormatLabel(plan.format) })
        })
    } catch (err) {
      failedNote('rename', err)
    } finally {
      setMaintenanceAsking(false)
    }
  }

  const runRename = (plan: SlugRenamePlan) => {
    setRenamePlan(null)
    void withJobOverlay(t('settings.actions.slugSyncBusy'), t('settings.notes.slugSyncSub'), async () => {
      // A pending slugFormat edit reaches the file first, so new downloads and renamed files agree.
      await queue.flush()
      const reply = await window.api.syncLibrarySlugs(plan.format)
      if (!reply.started) {
        setMaintenanceNote({ kind: 'rename', text: maintenanceBusyText(t, reply.busy) })
        return
      }
      // The rename repairs the paths itself; only re-read the rows. A full Sync here would quarantine files
      // without its confirm and outside the job.
      await onRefreshInventory?.(false)
    }).catch((err) => failedNote('rename', err))
  }

  /** The confirm shows what Sync does with the folder and file counts from main. */
  const askSync = async () => {
    setMaintenanceNote(null)
    setMaintenanceAsking(true)
    try {
      setSyncPreview(await window.api.getLibrarySyncPreview())
    } catch (err) {
      failedNote('sync', err)
    } finally {
      setMaintenanceAsking(false)
    }
  }

  const runSync = () => {
    setSyncPreview(null)
    void withJobOverlay(t('settings.actions.diskSyncBusy'), `${t('settings.notes.diskSyncHint')} ${t('settings.notes.diskSyncInvalidWarn')}`, async () => {
      // Pending edits (folders typed but not yet saved) reach main before the scan.
      await queue.flush()
      const inv = await onRefreshInventory?.({ syncDisk: true, skipHashBackfill: true, repairPreviews: true, maintenanceJob: true })
      if (inv?.maintenanceBusy) setMaintenanceNote({ kind: 'sync', text: maintenanceBusyText(t, inv.maintenanceBusy) })
    }).catch((err) => failedNote('sync', err))
  }

  const runHashVerify = async () => {
    setMaintenanceNote(null)
    setMismatchNote(null)
    try {
      const reply = await window.api.verifyLibraryHashes()
      if (!reply.started) setMaintenanceNote({ kind: 'hashVerify', text: maintenanceBusyText(t, reply.busy) })
    } catch (err) {
      failedNote('hashVerify', err)
    }
  }

  const resetHashCursor = async () => {
    setMaintenanceNote(null)
    setMismatchNote(null)
    try {
      const next = await window.api.resetHashVerifyCursor()
      if (next) setMaintenance(next)
    } catch (err) {
      failedNote('hashVerify', err)
    }
  }

  const runRedownload = async (mismatch: HashVerifyMismatch) => {
    setRedownloadTarget(null)
    try {
      setMismatchNote(redownloadOutcomeText(t, await window.api.redownloadHashMismatch(mismatch.versionId)))
    } catch (err) {
      setMismatchNote(t('settings.maintenance.failed', { message: errorMessage(err) }))
    }
  }

  const runVideoSync = async () => {
    setMaintenanceNote(null)
    try {
      const reply = await window.api.syncVideoPreviews()
      if (!reply.started) setMaintenanceNote({ kind: 'videoSync', text: maintenanceBusyText(t, reply.busy) })
      else if (reply.last.result) setVideoSyncPending(reply.last.result.pending)
    } catch (err) {
      failedNote('videoSync', err)
    }
  }

  const noteFor = (kind: MaintenanceJobKind) =>
    maintenanceNote?.kind === kind ? <p className="muted settings-field-note settings-note-result">{maintenanceNote.text}</p> : null
  const lastFor = (text: string | null) =>
    text ? <span className="muted settings-field-note settings-slug-sync-result">{text}</span> : null
  const syncLastText = maintenanceLastText(t, maintenance.last.sync, (r) =>
    formatLibrarySyncSummary({ ...(r as import('../../../shared/maintenance').LibrarySyncJobResult), items: [] }, draft.locale ?? 'en'))
  const renameLastText = maintenanceLastText(t, maintenance.last.rename, (r) =>
    renameResultText(t, r as import('../../../shared/maintenance').SlugSyncResult, slugFormatLabel((r as { format: AppSettingsPublic['slugFormat'] }).format)))
  const hashLastText = maintenanceLastText(t, maintenance.last.hashVerify, (r) =>
    hashResultText(t, r as import('../../../shared/types').LibraryHashVerifyResult))
  const videoLastText = maintenanceLastText(t, maintenance.last.videoSync, (r) =>
    videoSyncResultText(t, r as import('../../../shared/types').VideoPreviewSyncResult))

  // ---- Section reset and settings transfer --------------------------------------------------------------------
  /** The defaults of the section's resettable rows; header switches, folders and the language are never reset. */
  const askReset = (section: SettingsSectionId) => {
    setResetNothing(null)
    const { changes, patch } = resetSectionPatch(section, queue.getSnapshot().draft as Partial<AppSettings>)
    if (changes.length === 0) {
      setResetNothing(section)
      return
    }
    setResetAsk({ section, changes, patch: patch as AppSettingsSave })
  }

  const runReset = (patch: AppSettingsSave) => {
    setResetAsk(null)
    // The normal save path: one edit saved at once (no new IPC).
    edit(patch, 'now')
    saveNow()
  }

  const runExport = async () => {
    setTransferNote(null)
    setTransferBusy(true)
    try {
      // A pending edit reaches the file first, so the export holds what the user sees.
      await queue.flush().catch(() => {})
      const reply = await window.api.exportSettings()
      if (reply.saved) setTransferNote(t('settings.transfer.exported', { file: reply.fileName }))
      else if (reply.error) setTransferNote(t('settings.transfer.exportFailed'))
    } catch {
      setTransferNote(t('settings.transfer.exportFailed'))
    } finally {
      setTransferBusy(false)
    }
  }

  const askImport = async () => {
    setTransferNote(null)
    setTransferBusy(true)
    try {
      // The preview compares against what main has, so a pending edit reaches main first.
      await queue.flush().catch(() => {})
      const reply = await window.api.previewSettingsImport()
      if (reply.ok) {
        setSkipFolders(false)
        setImportPreview(reply.preview)
      } else if (reply.error !== 'cancelled') {
        setTransferNote(t(`settings.transfer.error.${reply.error}`))
      }
    } catch {
      setTransferNote(t('settings.transfer.error.readFailed'))
    } finally {
      setTransferBusy(false)
    }
  }

  const runImport = async (preview: SettingsImportPreview, withoutFolders: boolean) => {
    setImportPreview(null)
    setTransferNote(null)
    setTransferBusy(true)
    try {
      // Pending edits are saved before the import replaces them (and before its backup).
      await queue.flush()
      const result = await window.api.applySettingsImport({ token: preview.token, skipFolders: withoutFolders })
      const notSaved = result.ok
        ? (result.warnings ?? []).find(
            (code): code is 'storageReadOnly' | 'storageWriteFailed' => code === 'storageReadOnly' || code === 'storageWriteFailed'
          )
        : undefined
      const failure = result.ok ? notSaved : (result.error ?? 'storageWriteFailed')
      // What main wrote (missing = an older main: treat an ok apply as having written the rules).
      const written = result.written
      const snapshot = result.snapshot || null
      if (failure) {
        const parts = [t(`settings.transfer.error.${failure}`)]
        if (written && written.length === 0) {
          parts.push(snapshot ? t('settings.transfer.error.nothingWrittenSnapshot', { snapshot }) : t('settings.transfer.error.nothingWritten'))
        } else if (written) {
          parts.push(snapshot ? t('settings.transfer.error.partial', { snapshot }) : t('settings.transfer.error.partialNoSnapshot'))
        }
        setTransferNote(parts.join(' '))
      } else {
        setTransferNote(snapshot ? t('settings.transfer.imported', { snapshot }) : t('settings.transfer.importedNoSnapshot'))
      }
      // Main broadcasts only the settings: the app re-reads the rules whenever they were written (also on an error),
      // and only the written ones. An older main without `written`: an ok apply wrote both rule lists.
      const parts: SettingsImportPart[] = written ?? (result.ok ? ['tagRules', 'watchRules'] : [])
      const rulesWritten = parts.includes('tagRules') || parts.includes('watchRules')
      if (rulesWritten) await Promise.resolve(onSettingsImported?.(parts)).catch(() => {})
    } catch (err) {
      setTransferNote(t('settings.maintenance.failed', { message: errorMessage(err) }))
    } finally {
      setTransferBusy(false)
    }
  }

  // Browse rules stay mounted under Settings and the import replaces them; a dirty draft is asked about
  // first (Save and continue / Discard / Stay). Stay drops the import; its token stays until the next preview.
  const guardedImport = (preview: SettingsImportPreview, withoutFolders: boolean) => {
    setImportPreview(null)
    importGuard.run(() => void runImport(preview, withoutFolders))
  }

  const exportedAtText = (iso: string): string => {
    const date = new Date(iso)
    return Number.isNaN(date.getTime()) ? iso : date.toLocaleString(intlLocale(normalizeLocale(draft.locale), 'en'))
  }

  const activityLogTopicKeys: ActivityLogTopic[] = [
    'errors',
    'download',
    'new_version',
    'library',
    'early_access',
    'crawl',
    'repair_sync',
    'discovery',
    'skipped_find',
    'banned',
    'other'
  ]

  const activityTopicLabel = (topic: ActivityLogTopic) => {
    const keyMap: Record<ActivityLogTopic, MessageKey> = {
      errors: 'activity.categories.errors',
      download: 'activity.categories.download',
      new_version: 'activity.categories.newVersion',
      library: 'activity.categories.library',
      early_access: 'activity.categories.earlyAccess',
      crawl: 'activity.categories.crawl',
      repair_sync: 'activity.categories.repairSync',
      discovery: 'activity.categories.discovery',
      skipped_find: 'activity.categories.skippedFind',
      banned: 'activity.categories.banned',
      other: 'activity.categories.other'
    }
    return t(keyMap[topic])
  }

  const optimization = useMemo(() => computeOptimizationScore(draft), [draft])
  const draftOptimizationSlice = useMemo(() => sliceOptimizationSettings(draft), [draft])
  // The thumb shows the step these settings are (also after a remount); settings that match no step are Custom.
  const optimizationStep = useMemo(() => optimizationStepForSettings(draftOptimizationSlice), [draftOptimizationSlice])
  const optimizationCustom = optimizationTarget === null && optimizationStep === null
  const optimizationSliderValue = optimizationTarget ?? optimizationStep ?? nearestOptimizationRing(optimization.score)
  // The "Applied from slider" list describes the step's settings; a change from elsewhere (the header Live Browse
  // toggle, another window, an import) makes it stale, so it is cleared.
  useEffect(() => {
    const baseline = optimizationBaselineRef.current
    if (optimizationTarget === null || !baseline) return
    if (!optimizationSlicesEqual(draftOptimizationSlice, settingsForOptimizationStep(optimizationTarget, baseline))) {
      setOptimizationChanges([])
      setOptimizationTarget(null)
      optimizationBaselineRef.current = null
    }
  }, [draftOptimizationSlice, optimizationTarget])

  const topicEnabled = (topic: ActivityLogTopic): boolean => {
    const custom = draft.activityLogTopics?.[topic]
    if (draft.activityLogVerbosity === 'custom') {
      return custom ?? DEFAULT_ACTIVITY_LOG_TOPICS[topic]
    }
    return custom ?? DEFAULT_ACTIVITY_LOG_TOPICS[topic]
  }

  const setTopicEnabled = (topic: ActivityLogTopic, enabled: boolean) => {
    const current = queue.getSnapshot().draft
    edit(
      {
        activityLogVerbosity: 'custom',
        activityLogTopics: { ...DEFAULT_ACTIVITY_LOG_TOPICS, ...current.activityLogTopics, [topic]: enabled }
      },
      'now'
    )
  }

  const saveError = snapshot.error ?? nightError ?? policyError
  const saveRow = (extraClass?: string) => (
    <div className={['settings-save-row', extraClass].filter(Boolean).join(' ')}>
      {snapshot.saving ? (
        <span className="muted">{t('common.saving')}</span>
      ) : saveError ? (
        <span className="settings-field-warn">{saveError}</span>
      ) : snapshot.saved ? (
        <span className="muted">{t('common.saved')}</span>
      ) : (
        <span className="muted">{t('settings.autoSaveHint')}</span>
      )}
    </div>
  )


  const [filter, setFilter] = useState('')
  // The explanations the user opened or closed ("?"); a new search drops the closed ones, so a match on an
  // explanation shows it again.
  const [explainChosen, setExplainChosen] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const explainState = useMemo(
    () => ({
      chosen: explainChosen,
      setChosen: (id: string, open: boolean) => setExplainChosen((prev) => new Map(prev).set(id, open))
    }),
    [explainChosen]
  )
  const changeFilter = (value: string) => {
    setFilter(value)
    setExplainChosen((prev) => {
      if (![...prev.values()].includes(false)) return prev
      return new Map([...prev].filter(([, open]) => open))
    })
  }

  // ---- Rows by id; the layout (sections, order) comes from settings-layout.ts and the table ----------------------
  const checkboxRow = (key: keyof AppSettingsPublic & SettingsRowId, checked: boolean, note?: MessageKey, disabled?: boolean) => (
    <div className="field field-checkbox">
      <div className="settings-label-line">
        <label>
          <input
            type="checkbox"
            checked={checked}
            disabled={disabled}
            onChange={(e) => toggle(key, e.target.checked as AppSettingsPublic[typeof key])}
          />
          {t(SETTINGS_SCHEMA[key as LabeledSettingKey].labelKey as MessageKey)}
        </label>
        {note ? <ExplainToggle /> : null}
      </div>
      {note ? <ExplainNote>{t(note)}</ExplainNote> : null}
    </div>
  )

  const rowNodes: Record<SettingsRowId, ReactNode> = {
    // General & display
    locale: (
      <div className="field">
        <label className="field-label">{t('settings.fields.language')}</label>
        <select value={normalizeLocale(draft.locale)} onChange={(e) => void changeLocale(e.target.value as AppLocale)}>
          <LocaleOptions stored={normalizeLocale(draft.locale)} />
        </select>
      </div>
    ),
    theme: (
      <div className="field">
        <label className="field-label">{t('settings.fields.theme')}</label>
        <select
          value={draft.theme ?? 'dark'}
          onChange={(e) => update('theme', e.target.value as AppSettingsPublic['theme'])}
        >
          <option value="dark">{t('settings.options.themeDark')}</option>
          <option value="light">{t('settings.options.themeLight')}</option>
          <option value="gothic">{t('settings.options.themeGothic')}</option>
          <option value="candy">{t('settings.options.themeCandy')}</option>
          <option value="aroma">{t('settings.options.themeAroma')}</option>
        </select>
      </div>
    ),
    uiMode: (
      <div className="field">
        <label className="field-label">{t('settings.fields.uiMode')}</label>
        <select
          value={draft.uiMode ?? 'minimal'}
          onChange={(e) => update('uiMode', e.target.value as AppSettingsPublic['uiMode'])}
        >
          <option value="minimal">{t('settings.options.uiMinimal')}</option>
          <option value="extended">{t('settings.options.uiExtended')}</option>
        </select>
      </div>
    ),
    blurPreviews: checkboxRow('blurPreviews', draft.blurPreviews ?? false),
    blurVideoPreviews: checkboxRow(
      'blurVideoPreviews',
      draft.blurVideoPreviews ?? false,
      'settings.notes.blurVideoPreviews',
      !(draft.blurPreviews ?? false)
    ),
    galleryGridMinPx: (
      <RangeSlider
        label={t('settings.fields.galleryGridSize')}
        value={draft.galleryGridMinPx ?? 160}
        min={GRID_SIZE_MIN_PX}
        max={GRID_SIZE_MAX_PX}
        step={8}
        onChange={(v) => update('galleryGridMinPx', clampGridSizePx(v))}
        formatValue={(v) => `${v}px`}
      />
    ),
    queueGridMinPx: (
      <>
        <RangeSlider
          label={t('settings.fields.queueGridSize')}
          value={draft.queueGridMinPx ?? 160}
          min={GRID_SIZE_MIN_PX}
          max={GRID_SIZE_MAX_PX}
          step={8}
          onChange={(v) => update('queueGridMinPx', clampGridSizePx(v))}
          formatValue={(v) => `${v}px`}
          labelExtra={<ExplainToggle />}
        />
        <ExplainNote>{t('settings.notes.gridSizeRange', { min: GRID_SIZE_MIN_PX, max: GRID_SIZE_MAX_PX })}</ExplainNote>
      </>
    ),
    downloadStripVisibility: (
      <div className="field">
        <ExplainLabel>
          <label className="field-label">{t('settings.fields.downloadStripVisibility')}</label>
        </ExplainLabel>
        <select
          value={draft.downloadStripVisibility ?? 'off'}
          onChange={(e) =>
            update('downloadStripVisibility', e.target.value as AppSettingsPublic['downloadStripVisibility'])
          }
        >
          <option value="off">{t('settings.options.stripVisibilityOff')}</option>
          <option value="browse">{t('settings.options.stripVisibilityBrowse')}</option>
          <option value="browseAndLibrary">{t('settings.options.stripVisibilityBrowseLibrary')}</option>
          <option value="always">{t('settings.options.stripVisibilityAlways')}</option>
        </select>
        <ExplainNote>{t('settings.notes.downloadStripVisibility')}</ExplainNote>
      </div>
    ),
    downloadStripLayout: (
      <div className="field">
        <label className="field-label">{t('settings.fields.downloadStripLayout')}</label>
        <select
          value={draft.downloadStripLayout ?? 'minimal'}
          onChange={(e) => update('downloadStripLayout', e.target.value as AppSettingsPublic['downloadStripLayout'])}
          disabled={(draft.downloadStripVisibility ?? 'off') === 'off'}
        >
          <option value="horizontal">{t('settings.options.stripLayoutRow')}</option>
          <option value="grid">{t('settings.options.stripLayoutGrid')}</option>
          <option value="minimal">{t('settings.options.stripLayoutMinimal')}</option>
        </select>
      </div>
    ),
    reduceAnimations: checkboxRow('reduceAnimations', draft.reduceAnimations === true, 'settings.notes.reduceAnimations'),

    // Civitai account
    apiKey: (
      <div className="field">
        <label className="field-label">{t('settings.fields.apiKey')}</label>
        <input
          type="password"
          value={typedApiKey}
          onChange={(e) => edit({ apiKey: e.target.value }, 'hold')}
          {...commitOn('apiKey')}
          placeholder={
            settings.hasApiKey ? t('settings.placeholders.apiKeyNew') : t('settings.placeholders.apiKeyEmpty')
          }
        />
        <span className="muted settings-field-note settings-api-key-note settings-api-key-warn">
          {t('settings.nsfwCallout')}
        </span>
        {!typedApiKey && keyStatusText && (
          <span
            className={`muted settings-field-note${keyStatusWarn ? ' settings-api-key-warn' : ''}`}
            data-api-key-status={keyStatus ?? 'legacy'}
          >
            {keyStatusText}
            {keyShowsUser && settings.civitaiUsername ? (
              <>
                {' '}
                · {settings.civitaiUsername}
                {settings.civitaiUserTier ? ` (${settings.civitaiUserTier})` : ''}
              </>
            ) : null}
          </span>
        )}
        {(settings.hasApiKey || keyStatus === 'unreadable') && (
          <div className="row settings-api-key-actions">
            {settings.hasApiKey && (
              <button type="button" disabled={keyTest.busy} onClick={() => void testKey()}>
                {keyTest.busy ? t('settings.apiKeyStore.testing') : t('settings.apiKeyStore.test')}
              </button>
            )}
            <button type="button" className="danger-btn" disabled={keyTest.busy} onClick={() => setConfirmRemoveKey(true)}>
              {t('settings.apiKeyStore.remove')}
            </button>
          </div>
        )}
        {keyTest.text && <span className="muted settings-field-note settings-api-key-test">{keyTest.text}</span>}
      </div>
    ),

    // Folders & files
    loraOutputFolder: (
      <div className="field">
        <label className="field-label">{t('settings.fields.loraFolder')}</label>
        <div className="row">
          <input
            value={draft.loraOutputFolder ?? ''}
            onChange={(e) => update('loraOutputFolder', e.target.value, 'hold')}
            {...commitOn('loraOutputFolder')}
            placeholder={t('settings.placeholders.loraFolder')}
          />
          <button type="button" onClick={() => void pickLoraFolder()} style={{ flex: 'none' }}>
            {t('common.browse')}
          </button>
        </div>
      </div>
    ),
    checkpointOutputFolder: (
      <div className="field">
        <ExplainLabel>
          <label className="field-label">{t('settings.fields.checkpointFolder')}</label>
        </ExplainLabel>
        <div className="row">
          <input
            value={draft.checkpointOutputFolder ?? ''}
            onChange={(e) => update('checkpointOutputFolder', e.target.value, 'hold')}
            {...commitOn('checkpointOutputFolder')}
            placeholder={t('settings.placeholders.checkpointFolder')}
          />
          <button type="button" onClick={() => void pickCheckpointFolder()} style={{ flex: 'none' }}>
            {t('common.browse')}
          </button>
        </div>
        <ExplainNote>{t('settings.notes.outputFolders')}</ExplainNote>
        {!foldersReadyForHarvest && (
          <span className="muted settings-field-note settings-field-warn">
            {t('settings.notes.outputFoldersRequired')}
          </span>
        )}
      </div>
    ),
    mediaCacheFolder: (
      <div className="field">
        <ExplainLabel>
          <label className="field-label">{t('settings.fields.mediaCacheFolder')}</label>
        </ExplainLabel>
        <div className="row">
          <input
            value={draft.mediaCacheFolder ?? ''}
            onChange={(e) => update('mediaCacheFolder', e.target.value, 'hold')}
            {...commitOn('mediaCacheFolder')}
            placeholder={t('settings.placeholders.mediaCacheFolder')}
          />
          <button type="button" onClick={() => void pickMediaCacheFolder()} style={{ flex: 'none' }}>
            {t('common.browse')}
          </button>
        </div>
        <ExplainNote>{t('settings.notes.mediaCacheFolder')}</ExplainNote>
      </div>
    ),
    slugFormat: (
      <div className="field">
        <ExplainLabel>
          <label className="field-label">{t('settings.fields.slugFormat')}</label>
        </ExplainLabel>
        <select
          value={draft.slugFormat ?? 'versionName'}
          onChange={(e) => update('slugFormat', e.target.value as AppSettingsPublic['slugFormat'])}
        >
          <option value="compact">{t('settings.options.slugCompact')}</option>
          <option value="versionName">{t('settings.options.slugVersionName')}</option>
          <option value="modelTitle">{t('settings.options.slugModelTitle')}</option>
        </select>
        <ExplainNote>{t('settings.notes.slugFormat')}</ExplainNote>
      </div>
    ),
    onDiskVerifyMode: (
      <div className="field">
        <ExplainLabel>
          <label className="field-label">{t('settings.fields.onDiskVerifyMode')}</label>
        </ExplainLabel>
        <select
          value={draft.onDiskVerifyMode ?? 'auto'}
          onChange={(e) => update('onDiskVerifyMode', e.target.value as AppSettingsPublic['onDiskVerifyMode'])}
        >
          <option value="auto">{t('settings.options.verifyAuto')}</option>
          <option value="sha256">{t('settings.options.verifySha256')}</option>
          <option value="sidecar">{t('settings.options.verifySidecar')}</option>
        </select>
        <ExplainNote>{t('settings.notes.onDiskVerifyMode')}</ExplainNote>
      </div>
    ),

    // Harvest & downloads
    nightMode: (
      <div className="field field-checkbox">
        <ExplainLabel>
          <label>
            <input
              type="checkbox"
              checked={draft.nightMode ?? false}
              onChange={(e) => {
                const enabled = e.target.checked
                if (onSetNightMode) {
                  // Same gate as the header: App saves Harvest; its echo updates the draft and other dirty
                  // keys stay dirty.
                  setNightError(null)
                  onSetNightMode(enabled).catch((err: unknown) => {
                    setNightError(err instanceof Error ? err.message : String(err))
                  })
                  return
                }
                edit(
                  {
                    nightMode: enabled,
                    ...(enabled && draft.scanIntervalMinutes <= 0 ? { scanIntervalMinutes: 60 } : {})
                  },
                  'now'
                )
              }}
            />
            {t('settings.fields.nightMode')}
          </label>
        </ExplainLabel>
        <ExplainNote>{t('settings.notes.harvest')}</ExplainNote>
      </div>
    ),
    crawlAutoDownload: (
      <div className="field field-checkbox">
        <ExplainLabel>
          <label>
            <input
              type="checkbox"
              checked={downloadsPaused}
              onChange={(e) => {
                const paused = e.target.checked
                if (onSetDownloadsPaused) {
                  // The header's handler; its echo updates the draft (other dirty keys stay dirty).
                  setPolicyError(null)
                  onSetDownloadsPaused(paused).catch((err: unknown) => {
                    setPolicyError(err instanceof Error ? err.message : String(err))
                  })
                  return
                }
                toggle('crawlAutoDownload', !paused)
              }}
            />
            {t('settings.fields.downloadsPaused')}
          </label>
        </ExplainLabel>
        <ExplainNote>{t('settings.notes.downloadsPaused')}</ExplainNote>
        {downloadsPaused && downloadsPausedReason ? (
          <p className="settings-field-note settings-forced-reason" role="status">
            {t(downloadsPausedReason === 'storageOffline' ? 'settings.forced.storageOffline' : 'settings.forced.checkpointRule')}
          </p>
        ) : null}
      </div>
    ),
    manualQueueMode: (
      <div className="field">
        <ExplainLabel>
          <label className="field-label" htmlFor="settings-queue-mode">
            {t('settings.fields.queueMode')}
          </label>
        </ExplainLabel>
        <select
          id="settings-queue-mode"
          value={draft.manualQueueMode ? 'manual' : 'auto'}
          onChange={(e) => {
            const manual = e.target.value === 'manual'
            if (onSetQueueMode) {
              setPolicyError(null)
              onSetQueueMode(manual).catch((err: unknown) => {
                setPolicyError(err instanceof Error ? err.message : String(err))
              })
              return
            }
            toggle('manualQueueMode', manual)
          }}
        >
          <option value="auto">{t('settings.options.queueAuto')}</option>
          <option value="manual">{t('settings.options.queueManual')}</option>
        </select>
        <ExplainNote>{t('settings.notes.queueMode')}</ExplainNote>
      </div>
    ),
    autoDownloadNewVersions: checkboxRow('autoDownloadNewVersions', draft.autoDownloadNewVersions ?? false),
    scanIntervalMinutes: (
      <RangeSlider
        label={t('settings.fields.scanInterval')}
        value={draft.scanIntervalMinutes}
        min={0}
        max={240}
        step={5}
        onChange={(v) => update('scanIntervalMinutes', v)}
        formatValue={(v) => (v === 0 ? t('settings.options.scanOff') : t('settings.options.minutes', { n: v }))}
      />
    ),
    backfillCatalog: checkboxRow('backfillCatalog', draft.backfillCatalog ?? true),
    scanOnStartup: checkboxRow('scanOnStartup', draft.scanOnStartup),
    autoRetryDeferred: checkboxRow('autoRetryDeferred', draft.autoRetryDeferred),
    downloadConcurrency: (
      <RangeSlider
        label={t('settings.fields.parallelDownloads')}
        value={Math.min(6, Math.max(1, draft.downloadConcurrency || 2))}
        min={1}
        max={6}
        step={1}
        onChange={(v) => update('downloadConcurrency', v)}
      />
    ),
    downloadStreams: (
      <RangeSlider
        label={t('settings.fields.connectionsPerFile')}
        value={draft.downloadStreams ?? 2}
        min={1}
        max={32}
        step={1}
        onChange={(v) => update('downloadStreams', v)}
      />
    ),
    newestPeekIntervalMinutes: (
      <RangeSlider
        label={t('settings.fields.newestPeek')}
        value={draft.newestPeekIntervalMinutes ?? 15}
        min={5}
        max={120}
        step={5}
        onChange={(v) => update('newestPeekIntervalMinutes', v)}
        formatValue={(v) => t('settings.options.minutes', { n: v })}
      />
    ),
    blockedTags: (
      <div className="field settings-blocked-tags">
        <ExplainLabel>
          <span className="field-label">{t('settings.blockedTags.title')}</span>
        </ExplainLabel>
        <p className="settings-blocked-tags-summary">
          {t('settings.blockedTags.summary', {
            paused: settings.hiddenTags?.length ?? 0,
            banned: settings.bannedTags?.length ?? 0
          })}
        </p>
        <ExplainNote>{t('settings.blockedTags.note')}</ExplainNote>
        {onOpenTab ? (
          <div className="row settings-blocked-tags-actions">
            <button type="button" className="btn-sm" onClick={() => onOpenTab('watch')}>
              {t('settings.blockedTags.openBrowse')}
            </button>
            <button type="button" className="btn-sm" onClick={() => onOpenTab('missing')}>
              {t('settings.blockedTags.openMissing')}
            </button>
          </div>
        ) : null}
      </div>
    ),
    allowHighPriorityTagBypass: (
      <div className="field field-checkbox">
        <ExplainLabel>
          <label>
            <input
              type="checkbox"
              checked={draft.allowHighPriorityTagBypass ?? false}
              onChange={(e) => toggle('allowHighPriorityTagBypass', e.target.checked)}
            />
            {t('settings.fields.allowHighPriorityTagBypass')}
          </label>
        </ExplainLabel>
        <ExplainNote>{t('settings.notes.allowHighPriorityTagBypass')}</ExplainNote>
      </div>
    ),
    updateBrowseOnCrawl: checkboxRow(
      'updateBrowseOnCrawl',
      draft.updateBrowseOnCrawl ?? false,
      'settings.notes.updateBrowseOnCrawl'
    ),

    // Browse & Library
    contentFilter: (
      <div className="field">
        <label className="field-label">{t('settings.fields.contentFilter')}</label>
        <select
          value={draft.contentFilter ?? 'all'}
          onChange={(e) => update('contentFilter', e.target.value as ContentFilter)}
        >
          <option value="all">{t('settings.options.contentAll')}</option>
          <option value="sfw">{t('settings.options.contentSfw')}</option>
          <option value="nsfw">{t('settings.options.contentNsfw')}</option>
        </select>
      </div>
    ),
    preserveFilters: (
      <div className="field field-checkbox">
        <ExplainLabel>
          <label>
            <input
              type="checkbox"
              checked={draft.preserveFilters ?? false}
              onChange={(e) => toggle('preserveFilters', e.target.checked)}
            />
            {t(preserveFilterKeys.label)}
          </label>
        </ExplainLabel>
        <ExplainNote>{t(preserveFilterKeys.note)}</ExplainNote>
      </div>
    ),
    banFunctionMode: checkboxRow('banFunctionMode', draft.banFunctionMode ?? false, 'settings.notes.banFunctionMode'),
    fastTagMode: checkboxRow('fastTagMode', draft.fastTagMode ?? false, 'settings.notes.fastTagMode'),
    confirmTagFolderMoves: checkboxRow(
      'confirmTagFolderMoves',
      draft.confirmTagFolderMoves !== false,
      'settings.notes.confirmTagFolderMoves'
    ),
    showCustomAssignmentSubfolders: checkboxRow(
      'showCustomAssignmentSubfolders',
      draft.showCustomAssignmentSubfolders !== false,
      'settings.notes.showCustomAssignmentSubfolders'
    ),
    showTagStats: checkboxRow('showTagStats', draft.showTagStats ?? false, 'settings.notes.showTagStats'),
    showConcealedTags: checkboxRow('showConcealedTags', draft.showConcealedTags === true, 'settings.notes.showConcealedTags'),
    browseSettledToEnd: checkboxRow(
      'browseSettledToEnd',
      draft.browseSettledToEnd ?? false,
      'settings.notes.browseSettledToEnd'
    ),
    browseSettledDimPercent: (
      <>
        <RangeSlider
          label={t('settings.fields.browseSettledDimPercent')}
          value={draft.browseSettledDimPercent ?? 50}
          min={0}
          max={100}
          step={5}
          formatValue={(v) => (v <= 0 ? t('settings.options.dimOff') : `${v}%`)}
          onChange={(v) => update('browseSettledDimPercent', v)}
          labelExtra={<ExplainToggle />}
        />
        <ExplainNote>{t('settings.notes.browseSettledDimPercent')}</ExplainNote>
      </>
    ),
    showTemporaryUpdates: checkboxRow(
      'showTemporaryUpdates',
      draft.showTemporaryUpdates !== false,
      'settings.notes.showTemporaryUpdates'
    ),
    resultsDisplayMode: (
      <div className="field">
        <ExplainLabel>
          <label htmlFor="results-display-mode">{t('settings.fields.resultsDisplayMode')}</label>
        </ExplainLabel>
        <select
          id="results-display-mode"
          value={draft.resultsDisplayMode ?? 'autoAdvance'}
          onChange={(e) => update('resultsDisplayMode', e.target.value as AppSettingsPublic['resultsDisplayMode'])}
        >
          <option value="lazy">{t('settings.options.resultsLazy')}</option>
          <option value="pages">{t('settings.options.resultsPages')}</option>
          <option value="autoAdvance">{t('settings.options.resultsAutoAdvance')}</option>
        </select>
        <ExplainNote>{t('settings.notes.resultsDisplayMode')}</ExplainNote>
      </div>
    ),
    resultsPageSize: (
      <div className="field">
        <ExplainLabel>
          <label htmlFor="results-page-size">{t('settings.fields.resultsPageSize')}</label>
        </ExplainLabel>
        <select
          id="results-page-size"
          value={draft.resultsPageSize ?? 100}
          onChange={(e) => update('resultsPageSize', Number(e.target.value) as 60 | 100)}
        >
          <option value={60}>60</option>
          <option value={100}>100</option>
        </select>
        <ExplainNote>{t('settings.notes.resultsPageSize')}</ExplainNote>
      </div>
    ),
    browseVideoPreviews: checkboxRow(
      'browseVideoPreviews',
      draft.browseVideoPreviews ?? false,
      'settings.notes.browseVideoPreviews'
    ),

    // System & logs
    launchAtLogin: checkboxRow('launchAtLogin', draft.launchAtLogin ?? false),
    keepAwakeWhileRunning: checkboxRow(
      'keepAwakeWhileRunning',
      draft.keepAwakeWhileRunning ?? true,
      'help.settingsRef.keepAwakeWhileRunning'
    ),
    desktopNotifications: checkboxRow(
      'desktopNotifications',
      draft.desktopNotifications !== false,
      'help.settingsRef.desktopNotifications'
    ),
    activityLogVerbosity: (
      <div className="field">
        <ExplainLabel>
          <label className="field-label">{t('settings.fields.activityLogVerbosity')}</label>
        </ExplainLabel>
        <select
          value={draft.activityLogVerbosity ?? 'minimal'}
          onChange={(e) => {
            const value = e.target.value as AppSettingsPublic['activityLogVerbosity']
            if (value === 'custom') {
              const prev = draft.activityLogVerbosity ?? 'minimal'
              const seedVerbosity = prev === 'custom' || prev === 'off' ? 'minimal' : prev
              edit(
                {
                  activityLogVerbosity: value,
                  activityLogTopics: resolveActivityLogTopics({ verbosity: seedVerbosity })
                },
                'debounce'
              )
            } else {
              update('activityLogVerbosity', value)
            }
          }}
        >
          <option value="off">{t('settings.options.activityLogOff')}</option>
          <option value="minimal">{t('settings.options.activityLogMinimal')}</option>
          <option value="normal">{t('settings.options.activityLogNormal')}</option>
          <option value="verbose">{t('settings.options.activityLogVerbose')}</option>
          <option value="custom">{t('settings.options.activityLogCustom')}</option>
        </select>
        <ExplainNote>
          {t('settings.notes.activityLogHint')}{' '}
          {draft.activityLogVerbosity === 'off' && t('settings.notes.activityLogOff')}
          {draft.activityLogVerbosity === 'minimal' && t('settings.notes.activityLogMinimal')}
          {draft.activityLogVerbosity === 'normal' && t('settings.notes.activityLogNormal')}
          {draft.activityLogVerbosity === 'verbose' && t('settings.notes.activityLogVerbose')}
          {draft.activityLogVerbosity === 'custom' && t('settings.notes.activityLogCustom')}
        </ExplainNote>
      </div>
    ),
    activityLogTopics:
      draft.activityLogVerbosity === 'custom' ? (
        <div className="field settings-activity-topics">
          <span className="field-label">{t('settings.fields.activityLogTopics')}</span>
          <div className="settings-checkbox-grid">
            {activityLogTopicKeys.map((topic) => (
              <label key={topic} className="settings-topic-check">
                <input
                  type="checkbox"
                  checked={topicEnabled(topic)}
                  onChange={(e) => setTopicEnabled(topic, e.target.checked)}
                />
                {activityTopicLabel(topic)}
              </label>
            ))}
          </div>
        </div>
      ) : null,
    logFiles: (
      <div className="field">
        <ExplainLabel>
          <span className="field-label">{t('settings.fields.logFiles')}</span>
        </ExplainLabel>
        <ExplainNote>{t('settings.notes.fileLogHint')}</ExplainNote>
        {/* The privacy caveat stays visible outside the "?". */}
        <span className="muted settings-field-note settings-field-warn">{t('settings.notes.fileLogPathsWarn')}</span>
        <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
          <button
            type="button"
            className="btn-sm"
            onClick={() => {
              setLogFolderError(null)
              window.api.openLogFolder().catch((err: unknown) => {
                setLogFolderError(err instanceof Error ? err.message : String(err))
              })
            }}
          >
            {t('settings.actions.openLogFolder')}
          </button>
          <button
            type="button"
            className="btn-sm"
            onClick={() => {
              setDiagnosticsStatus('idle')
              window.api.copyDiagnostics().then(
                () => setDiagnosticsStatus('copied'),
                () => setDiagnosticsStatus('failed')
              )
            }}
          >
            {t('settings.actions.copyDiagnostics')}
          </button>
        </div>
        {logFolderError && <span className="muted settings-field-note settings-field-warn">{logFolderError}</span>}
        {diagnosticsStatus === 'copied' && (
          <span className="muted settings-field-note settings-note-result">{t('settings.notes.diagnosticsCopied')}</span>
        )}
        {diagnosticsStatus === 'failed' && (
          <span className="muted settings-field-note settings-field-warn">{t('settings.notes.diagnosticsCopyFailed')}</span>
        )}
        {appInfo && (
          <span className="muted settings-field-note settings-app-version">
            {t('settings.notes.appVersion', { version: appInfo.version, electron: appInfo.electron })}
          </span>
        )}
      </div>
    ),

    // Maintenance
    maintenanceSync: (
      <div className="field">
        <ExplainLabel>
          <label className="field-label">{t('settings.maintenance.syncTitle')}</label>
        </ExplainLabel>
        <ExplainNote>{t('settings.notes.diskSyncHint')}</ExplainNote>
        {/* What Sync does to invalid files stays visible outside the "?". */}
        <span className="muted settings-field-note settings-field-warn">{t('settings.notes.diskSyncInvalidWarn')}</span>
        <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
          <button
            type="button"
            className="btn-sm"
            disabled={maintenanceBlocked || !hasAnyScanFolder}
            onClick={() => void askSync()}
          >
            {maintenanceRunning?.kind === 'sync' ? t('settings.actions.diskSyncBusy') : t('settings.actions.diskSync')}
          </button>
        </div>
        {noteFor('sync')}
        {lastFor(syncLastText)}
      </div>
    ),
    maintenanceRename: (
      <div className="field">
        <ExplainLabel>
          <label className="field-label">{t('settings.maintenance.renameTitle')}</label>
        </ExplainLabel>
        <ExplainNote>
          {t('settings.maintenance.renameNote', { format: slugFormatLabel(draft.slugFormat ?? 'versionName') })}
        </ExplainNote>
        <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
          <button type="button" className="btn-sm" disabled={maintenanceBlocked} onClick={() => void askRename()}>
            {maintenanceRunning?.kind === 'rename' ? t('settings.actions.slugSyncBusy') : t('settings.actions.slugSync')}
          </button>
        </div>
        {noteFor('rename')}
        {lastFor(renameLastText)}
      </div>
    ),
    hashVerify: (
      <div className="field">
        <ExplainLabel>
          <label className="field-label">{t('settings.fields.hashVerify')}</label>
        </ExplainLabel>
        <ExplainNote>{t('help.settingsRef.hashVerify')}</ExplainNote>
        {!settings.hasApiKey && (
          <span className="muted settings-field-note settings-field-warn">{t('settings.maintenance.hashNeedsKey')}</span>
        )}
        <span className="muted settings-field-note">{hashCursorText(t, maintenance.hashCursor)}</span>
        <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
          <button
            type="button"
            className="btn-sm"
            disabled={!settings.hasApiKey || maintenanceBlocked}
            onClick={() => void runHashVerify()}
          >
            {t('settings.maintenance.hashRun', { count: HASH_VERIFY_BATCH })}
          </button>
          <button
            type="button"
            className="btn-sm"
            disabled={maintenanceRunning?.kind === 'hashVerify'}
            onClick={() => void resetHashCursor()}
          >
            {t('settings.maintenance.hashReset')}
          </button>
        </div>
        {noteFor('hashVerify')}
        {lastFor(hashLastText)}
        {maintenance.mismatches.length > 0 && (
          <div className="maintenance-mismatches">
            <span className="field-label">
              {t('settings.maintenance.hashMismatches', { count: maintenance.mismatches.length })}
            </span>
            <ul>
              {maintenance.mismatches.map((m) => (
                <li key={m.versionId} className="row" style={{ flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                  <span title={m.modelPath}>{modelNameText(m.modelName, t)}</span>
                  <span className="muted">{t('settings.maintenance.mismatchVersion', { id: m.versionId })}</span>
                  <button type="button" className="btn-sm" onClick={() => void window.api.showInFolder(m.modelPath)}>
                    {t('settings.maintenance.openFolder')}
                  </button>
                  <button
                    type="button"
                    className="btn-sm"
                    disabled={maintenanceRunning !== null}
                    onClick={() => setRedownloadTarget(m)}
                  >
                    {t('settings.maintenance.redownload')}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {mismatchNote && <p className="muted settings-field-note settings-note-result">{mismatchNote}</p>}
      </div>
    ),
    videoPreviewSync:
      (draft.browseVideoPreviews ?? settings.browseVideoPreviews) ? (
        <div className="field">
          <ExplainLabel>
            <label className="field-label">{t('settings.fields.videoPreviewSync')}</label>
          </ExplainLabel>
          <ExplainNote>{t('settings.notes.videoPreviewSync')}</ExplainNote>
          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
            <button type="button" className="btn-sm" disabled={maintenanceBlocked} onClick={() => void runVideoSync()}>
              {maintenanceRunning?.kind === 'videoSync'
                ? t('settings.notes.videoPreviewSyncRunning')
                : t('settings.notes.videoPreviewSyncRun')}
            </button>
            {videoSyncPending != null && videoSyncPending > 0 && maintenanceRunning?.kind !== 'videoSync' ? (
              <span className="muted settings-field-note">
                {t('settings.notes.videoPreviewSyncPending', { count: videoSyncPending })}
              </span>
            ) : null}
          </div>
          {noteFor('videoSync')}
          {lastFor(videoLastText)}
        </div>
      ) : null,
    settingsTransfer: (
      <div className="field">
        <ExplainLabel>
          <label className="field-label">{t('settings.transfer.title')}</label>
        </ExplainLabel>
        <ExplainNote>{t('help.settingsRef.settingsTransfer')}</ExplainNote>
        <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
          <button type="button" className="btn-sm" disabled={transferBusy} onClick={() => void runExport()}>
            {t('settings.transfer.export')}
          </button>
          <button type="button" className="btn-sm" disabled={transferBusy} onClick={() => void askImport()}>
            {t('settings.transfer.import')}
          </button>
        </div>
        {transferNote ? (
          <p className="muted settings-field-note" role="status">
            {transferNote}
          </p>
        ) : null}
      </div>
    ),

    // Optimization
    optimizationScore: (
      <>
        <div className="settings-optimization-score">
          <div className="settings-optimization-score-head">
            <span>{t('settings.optimization.scoreLabel')}</span>
            <strong>
              {optimizationCustom
                ? t('settings.optimization.custom')
                : t('settings.optimization.scoreValue', { score: optimizationSliderValue })}
            </strong>
          </div>
          <div className="settings-optimization-slider-labels">
            <span>{t('settings.optimization.comfort')}</span>
            <span>{t('settings.optimization.speed')}</span>
          </div>
          <input
            type="range"
            className="range-slider-input settings-optimization-slider"
            min={0}
            max={100}
            step={1}
            value={optimizationSliderValue}
            aria-label={t('settings.optimization.scoreLabel')}
            aria-valuetext={optimizationCustom ? t('settings.optimization.custom') : undefined}
            onChange={(e) => applyOptimizationSlider(Number(e.target.value))}
          />
        </div>
        {optimizationTarget !== null && (
          <div className="settings-optimization-applied">
            <p className="settings-optimization-applied-title">{t('settings.optimization.appliedTitle')}</p>
            {optimizationChanges.length > 0 ? (
              <ul className="settings-optimization-tips">
                {optimizationChanges.map((c) => (
                  <li key={`${c.field}-${c.changeKey}`}>{t(`settings.optimization.changes.${c.changeKey}`, c.vars)}</li>
                ))}
              </ul>
            ) : (
              <p className="muted settings-field-note">{t('settings.optimization.appliedNone')}</p>
            )}
            <p className="muted settings-field-note">{t('settings.optimization.appliedHint')}</p>
          </div>
        )}
      </>
    )
  }

  /** A row's filter text is its label plus its help and notes, in the current locale. */
  const rowFilterTexts = (id: SettingsRowId): string[] => {
    const keys = settingsRowTextKeys(
      id,
      id === 'preserveFilters' ? { label: preserveFilterKeys.label, notes: [preserveFilterKeys.note] } : undefined
    )
    return [t(keys.label), ...keys.help.map((key) => t(key))]
  }
  const query = filter.trim()
  const sectionViews = layout.map((section) => {
    const rows = section.rows
      .filter((id) => rowNodes[id] != null)
      .map((id) => ({ id, shown: !HIDDEN_ROWS.has(id) && (!query || matchesSettingsFilter(query, rowFilterTexts(id))) }))
    // A running maintenance job keeps its progress and Cancel visible whatever the filter.
    const keep = section.id === 'maintenance' && maintenanceRunning !== null
    return { section, rows, shown: keep || rows.some((row) => row.shown) }
  })
  const anyRowShown = sectionViews.some((view) => view.rows.some((row) => row.shown))

  const rowElement = (row: { id: SettingsRowId; shown: boolean }) => {
    const label = rowFilterTexts(row.id)[0]
    // A row shown by a search that misses its label matched its explanation; show that expanded.
    const forced = Boolean(query) && row.shown && !matchesSettingsFilter(query, [label])
    return (
      <div key={row.id} className="settings-row" data-settings-row={row.id} hidden={!row.shown}>
        <SettingsExplainScope.Provider value={{ id: row.id, label, forced }}>{rowNodes[row.id]}</SettingsExplainScope.Provider>
      </div>
    )
  }
  /** Rows of one SETTINGS_ROW_GROUPS entry share a compact line (Language, Theme, Interface). */
  const renderRows = (rows: { id: SettingsRowId; shown: boolean }[]): ReactNode[] => {
    const out: ReactNode[] = []
    for (let i = 0; i < rows.length; ) {
      const group = settingsRowGroup(rows[i].id)
      if (group < 0) {
        out.push(rowElement(rows[i++]))
        continue
      }
      const members: typeof rows = []
      while (i < rows.length && settingsRowGroup(rows[i].id) === group) members.push(rows[i++])
      out.push(
        <div
          key={`group-${members[0].id}`}
          className="row settings-row-compact settings-row-group"
          hidden={!members.some((m) => m.shown)}
        >
          {members.map(rowElement)}
        </div>
      )
    }
    return out
  }

  /** The section note behind the "?" by the title; a search that matches the note shows it expanded. */
  const sectionScope = (id: string, titleKey: MessageKey, noteKey: MessageKey | undefined, shown: boolean) => ({
    id: `section-${id}`,
    label: t(titleKey),
    forced: Boolean(query) && shown && noteKey !== undefined && matchesSettingsFilter(query, [t(noteKey)])
  })

  const maintenanceRunningBox = maintenanceRunning ? (
    <div className="hash-verify-progress maintenance-running">
      <div className="hash-verify-progress-head">
        <span>{t('settings.maintenance.running', { job: maintenanceJobLabel(t, maintenanceRunning.kind) })}</span>
        <span>{maintenanceProgressText(t, maintenanceRunning)}</span>
      </div>
      <div className="progress-bar">
        <div
          className="progress-fill"
          style={{
            width: `${
              maintenanceRunning.progress && maintenanceRunning.progress.total > 0
                ? Math.round((maintenanceRunning.progress.current / maintenanceRunning.progress.total) * 100)
                : 0
            }%`
          }}
        />
      </div>
      {maintenanceRunning.progress?.modelName ? (
        <p className="muted hash-verify-current-file" title={modelNameText(maintenanceRunning.progress.modelName, t)}>
          {modelNameText(maintenanceRunning.progress.modelName, t)}
        </p>
      ) : null}
      <div className="row" style={{ gap: 8 }}>
        <button type="button" className="btn-sm" disabled={maintenanceRunning.cancelling} onClick={cancelMaintenance}>
          {maintenanceRunning.cancelling ? t('settings.maintenance.cancelling') : t('settings.maintenance.cancel')}
        </button>
      </div>
    </div>
  ) : null

  return (
    <div className="panel settings-panel">
      <div className="settings-panel-head">
        <div className="settings-filter">
          <input
            type="search"
            className="settings-filter-input"
            value={filter}
            placeholder={t('settings.filter.placeholder')}
            aria-label={t('settings.filter.label')}
            onChange={(e) => changeFilter(e.target.value)}
            onKeyDown={(e) => {
              // Escape while an IME composes cancels the composition only.
              if (e.key === 'Escape' && filter && !e.nativeEvent.isComposing) {
                e.preventDefault()
                e.stopPropagation()
                changeFilter('')
              }
            }}
          />
        </div>
        {saveRow('settings-save-row-top')}
      </div>
      {settings.settingsReadOnly && (
        <p className="settings-lead settings-field-warn" role="alert">
          {t('settings.storage.readOnlyBanner')}
        </p>
      )}
      {onOpenHelp && (
        <p className="settings-lead muted">
          {t('settings.lead')}{' '}
          <button type="button" className="btn-ghost btn-sm" onClick={onOpenHelp}>
            {t('tabs.help')}
          </button>
        </p>
      )}
      {/* Always mounted, so screen readers announce the text when it appears; empty = not shown. */}
      <div className="settings-filter-empty" role="status" aria-live="polite">
        {query && !anyRowShown ? (
          <>
            <p className="muted">{t('settings.filter.empty', { query })}</p>
            <button type="button" className="btn-sm" onClick={() => changeFilter('')}>
              {t('settings.filter.clear')}
            </button>
          </>
        ) : null}
      </div>

      <SettingsExplainState.Provider value={explainState}>
        {sectionViews.map(({ section, rows, shown }) => (
          <section
            key={section.id}
            className={['settings-section', SECTION_CLASS[section.id]].filter(Boolean).join(' ')}
            data-settings-section={section.id}
            hidden={!shown}
          >
            <SettingsExplainScope.Provider value={sectionScope(section.id, section.titleKey, section.noteKey, shown)}>
              <div className="settings-section-head">
                <h3>{t(section.titleKey)}</h3>
                {section.noteKey ? <ExplainToggle /> : null}
                {RESETTABLE_SECTIONS.has(section.id) ? (
                  <button
                    type="button"
                    className="btn-sm btn-ghost settings-section-reset"
                    disabled={settings.settingsReadOnly === true}
                    onClick={() => askReset(section.id)}
                  >
                    {t('settings.reset.button')}
                  </button>
                ) : null}
              </div>
              {resetNothing === section.id ? (
                <p className="muted settings-field-note settings-reset-note" role="status">
                  {t('settings.reset.nothing')}
                </p>
              ) : null}
              {section.noteKey ? <ExplainNote section>{t(section.noteKey)}</ExplainNote> : null}
            </SettingsExplainScope.Provider>
            {section.id === 'maintenance' ? maintenanceRunningBox : null}
            {renderRows(rows)}
          </section>
        ))}
      </SettingsExplainState.Provider>

      {confirmRemoveKey && (
        <ConfirmModal
          title={t('settings.apiKeyStore.removeTitle')}
          message={t('settings.apiKeyStore.removeMessage')}
          confirmLabel={t('settings.apiKeyStore.removeConfirm')}
          danger
          onCancel={() => setConfirmRemoveKey(false)}
          onConfirm={() => void removeKey()}
        />
      )}
      {renamePlan && (
        <ConfirmModal
          title={t('settings.maintenance.renameConfirmTitle')}
          message={t('settings.maintenance.renameConfirmMessage', {
            count: renamePlan.toRename,
            format: slugFormatLabel(renamePlan.format),
            matched: renamePlan.matched,
            skipped: renamePlan.skipped,
            blocked: renamePlan.blocked
          })}
          detail={
            <ul>
              {renamePlan.samples.map((s) => (
                <li key={`${s.from}->${s.to}`} title={modelNameText(s.name, t)}>{`${s.from} → ${s.to}`}</li>
              ))}
            </ul>
          }
          confirmLabel={t('settings.maintenance.renameConfirm')}
          onCancel={() => setRenamePlan(null)}
          onConfirm={() => runRename(renamePlan)}
        />
      )}
      {syncPreview && (
        <ConfirmModal
          title={t('settings.maintenance.syncConfirmTitle')}
          message={t('settings.maintenance.syncConfirmMessage', { folders: syncPreview.folders, files: syncPreview.files })}
          detail={
            <ul>
              <li>{t('settings.maintenance.syncConfirmInvalid')}</li>
              <li>{t('settings.maintenance.syncConfirmQueue')}</li>
              {syncPreview.queuePaused && <li>{t('settings.maintenance.syncConfirmPaused')}</li>}
              <li>{t('settings.maintenance.syncConfirmCivitai')}</li>
            </ul>
          }
          confirmLabel={t('settings.maintenance.syncConfirm')}
          onCancel={() => setSyncPreview(null)}
          onConfirm={runSync}
        />
      )}
      {resetAsk && (
        <ConfirmModal
          title={t('settings.reset.title', {
            section: t(layout.find((s) => s.id === resetAsk.section)?.titleKey ?? 'settings.sections.general')
          })}
          message={t('settings.reset.message')}
          detail={
            <ul>
              {resetAsk.changes.map((change) => (
                <li key={change.key}>{settingChangeText(t, change)}</li>
              ))}
            </ul>
          }
          confirmLabel={t('settings.reset.confirm')}
          onCancel={() => setResetAsk(null)}
          onConfirm={() => runReset(resetAsk.patch)}
        />
      )}
      {importPreview && (
        <ConfirmModal
          title={t('settings.transfer.confirm', { file: importPreview.fileName })}
          message={
            importPreview.appVersion
              ? t('settings.transfer.confirmMessage', {
                  date: exportedAtText(importPreview.exportedAt),
                  version: importPreview.appVersion
                })
              : t('settings.transfer.confirmMessageNoVersion', { date: exportedAtText(importPreview.exportedAt) })
          }
          detail={
            <div className="settings-import-preview">
              <p className="settings-field-warn">{t('settings.transfer.sideEffects')}</p>
              <p className="field-label">{t('settings.transfer.changes', { count: importPreview.changes.length })}</p>
              {importPreview.changes.length > 0 ? (
                <ul>
                  {importPreview.changes.map((change) => (
                    <li key={change.key}>{settingChangeText(t, change)}</li>
                  ))}
                </ul>
              ) : (
                <p className="muted">{t('settings.transfer.noChanges')}</p>
              )}
              {importPreview.folders.length > 0 ? (
                <>
                  <p className="field-label">{t('settings.transfer.folders', { count: importPreview.folders.length })}</p>
                  <ul>
                    {importPreview.folders.map((change) => (
                      <li key={change.key}>{settingChangeText(t, change)}</li>
                    ))}
                  </ul>
                  <label className="checkbox-field">
                    <input type="checkbox" checked={skipFolders} onChange={(e) => setSkipFolders(e.target.checked)} />
                    {t('settings.transfer.skipFolders')}
                  </label>
                </>
              ) : null}
              <p className="field-label">{t('settings.transfer.rules')}</p>
              <ul>
                <li>{t('settings.transfer.tagRules', importPreview.tagRules)}</li>
                <li>{t('settings.transfer.watchRules', importPreview.watchRules)}</li>
                <li>{t('settings.transfer.tagDisplayNames', importPreview.tagDisplayNames)}</li>
              </ul>
              {(importPreview.tagRulesWithFolderPath ?? 0) > 0 ? (
                <p className="muted">
                  {t('settings.transfer.tagRulesFolders', { count: importPreview.tagRulesWithFolderPath })}
                </p>
              ) : null}
              {importPreview.ignored.length > 0 ? (
                <>
                  <p className="field-label">{t('settings.transfer.ignored', { count: importPreview.ignored.length })}</p>
                  <ul>
                    {importPreview.ignored.map((item) => (
                      <li key={item.key}>
                        {item.key}: {t(`settings.transfer.ignoredReason.${item.reason}`)}
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
            </div>
          }
          confirmLabel={t('settings.transfer.confirmButton')}
          onCancel={() => setImportPreview(null)}
          onConfirm={() => guardedImport(importPreview, skipFolders)}
        />
      )}
      <UnsavedChangesPrompt prompt={importGuard.prompt} />
      {redownloadTarget && (
        <ConfirmModal
          title={t('settings.maintenance.redownloadTitle')}
          message={t('settings.maintenance.redownloadMessage', { name: modelNameText(redownloadTarget.modelName, t) })}
          confirmLabel={t('settings.maintenance.redownloadConfirm')}
          danger
          onCancel={() => setRedownloadTarget(null)}
          onConfirm={() => void runRedownload(redownloadTarget)}
        />
      )}

      {saveRow('settings-save-row-bottom')}
    </div>
  )
}
