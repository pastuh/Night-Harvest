import { contextBridge, ipcRenderer } from 'electron'
import { toMediaProtocolUrl } from '../shared/media-url'
import type { AppInfo, ErrorReport } from '../shared/error-report'
import type { QuitRendererReply } from '../shared/quit-handshake'
import type { BrowseIdKind } from '../shared/browse-id-query'
import type {
  LibrarySyncPreview,
  MaintenanceRunReply,
  MaintenanceSnapshot,
  MismatchRequeueOutcome,
  SlugRenamePlan,
  SlugSyncResult
} from '../shared/maintenance'
import {
  applyAppearanceToDocument,
  DEFAULT_APPEARANCE,
  type AppearanceBootstrap
} from '../shared/appearance'
import type {
  AccessAttemptRequest,
  AccessAttemptResult,
  ApiKeyTestResult,
  AccessOutcomeEvent,
  AppSettingsPublic,
  AppSettingsSave,
  BannedModel,
  DownloadQueueItem,
  DownloadQueueProgressDelta,
  DownloadQueueState,
  DownloadRequest,
  DownloadResult,
  InventoryRecord,
  InventoryGetResult,
  InventoryGetOptions,
  InventoryDeltaResult,
  TagFolderRule,
  WatchRule,
  WatchRuleSearchOptions,
  ActivityEntry,
  AppStatus,
  PendingVersion,
  DeferredDownload,
  IncompleteModel,
  IncompleteDownloadResult,
  MissingModel,
  ExclusionReviewItem,
  BanModelStub,
  HiddenTagApplyProgress,
  ScanResult,
  LibraryVersionScanProgress,
  LibraryVersionScanResult,
  CivitaiEnums,
  CivitaiDomain,
  CivitaiModelDetail,
  LibraryHashVerifyResult,
  LibrarySyncProgress,
  LibraryHashVerifyProgress,
  VideoPreviewSyncProgress,
  VideoPreviewSyncResult,
  ContentFilter,
  SlugFormat,
  PreviewResolveRequest,
  PreviewResolveResult,
  CrawlPagePayload,
  RuleQueueAllResult,
  RulesSaveResult,
  SettingsForcedNotice,
  SettingsSaveResult,
  TagDisplayNamesSaveResult,
  WatchRuleTestResult,
  WatchRuleTestModel
} from '../shared/types'
import type { StoredViewPrefs, TagDisplayNames } from '../shared/persisted-ui'
import type { TagFoldersReconcileProgress } from '../shared/tag-folders-message'
import type {
  SettingsExportReply,
  SettingsImportApplyOptions,
  SettingsImportApplyResult,
  SettingsImportPreviewReply
} from '../shared/settings-transfer'

function readAppearanceBootstrapSync(): AppearanceBootstrap {
  try {
    const value = ipcRenderer.sendSync('appearance:getBootstrapSync') as AppearanceBootstrap | undefined
    if (value && typeof value.theme === 'string' && typeof value.uiMode === 'string') {
      return value
    }
  } catch {
    /* main process not ready — use defaults */
  }
  return DEFAULT_APPEARANCE
}

let initialAppearance: AppearanceBootstrap = DEFAULT_APPEARANCE

const api = {
  getInitialAppearance: (): AppearanceBootstrap => initialAppearance,
  getSettings: (): Promise<AppSettingsPublic> => ipcRenderer.invoke('settings:get'),
  saveSettings: (partial: AppSettingsSave): Promise<SettingsSaveResult> =>
    ipcRenderer.invoke('settings:save', partial),
  testApiKey: (): Promise<ApiKeyTestResult> => ipcRenderer.invoke('settings:testApiKey'),
  removeApiKey: (): Promise<SettingsSaveResult> => ipcRenderer.invoke('settings:removeApiKey'),
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('dialog:pickFolder'),

  /** The last setting main switched itself, with the reason (null: none this session). */
  getSettingsForced: (): Promise<SettingsForcedNotice | null> => ipcRenderer.invoke('settings:getForced'),

  /** Main shows the save dialog and writes the export (no secret, no profile). */
  exportSettings: (): Promise<SettingsExportReply> => ipcRenderer.invoke('settings:export'),
  /** Main shows the open dialog, reads and normalizes the file; nothing is written. */
  previewSettingsImport: (): Promise<SettingsImportPreviewReply> => ipcRenderer.invoke('settings:importPreview'),
  /** Snapshot first, then one settings save, rules and names; the token from the preview is consumed. */
  applySettingsImport: (options: SettingsImportApplyOptions): Promise<SettingsImportApplyResult> =>
    ipcRenderer.invoke('settings:importApply', options),

  getTagRules: (): Promise<TagFolderRule[]> => ipcRenderer.invoke('tagRules:get'),
  saveTagRules: (rules: TagFolderRule[]): Promise<RulesSaveResult<TagFolderRule>> =>
    ipcRenderer.invoke('tagRules:save', rules),
  /** null = never stored (the renderer imports its old localStorage map once). */
  getTagDisplayNames: (): Promise<TagDisplayNames | null> => ipcRenderer.invoke('tagDisplayNames:get'),
  saveTagDisplayNames: (names: TagDisplayNames): Promise<TagDisplayNamesSaveResult> =>
    ipcRenderer.invoke('tagDisplayNames:save', names),
  /** Library / Browse / Missing / Updates view prefs, behind PERSIST_VIEW_PREFS. */
  getViewPrefs: (): Promise<StoredViewPrefs | null> => ipcRenderer.invoke('viewPrefs:get'),
  saveViewPrefs: (prefs: StoredViewPrefs): Promise<void> => ipcRenderer.invoke('viewPrefs:save', prefs),

  getWatchRules: (): Promise<WatchRule[]> => ipcRenderer.invoke('watchRules:get'),
  saveWatchRules: (rules: WatchRule[]): Promise<RulesSaveResult<WatchRule>> =>
    ipcRenderer.invoke('watchRules:save', rules),

  getCivitaiEnums: (): Promise<CivitaiEnums> => ipcRenderer.invoke('civitai:getEnums'),
  testWatchRule: (rule: WatchRule, options?: WatchRuleSearchOptions): Promise<WatchRuleTestResult> =>
    ipcRenderer.invoke('watch:test', rule, options),

  queueAllWatchRule: (rule: WatchRule): Promise<RuleQueueAllResult> =>
    ipcRenderer.invoke('watch:queueAll', rule),

  resolvePreviewBatch: (
    items: PreviewResolveRequest[],
    contentFilter?: ContentFilter
  ): Promise<PreviewResolveResult[]> =>
    ipcRenderer.invoke('preview:resolveBatch', items, contentFilter),

  resolveVideoPreviewBatch: (
    items: PreviewResolveRequest[],
    contentFilter?: ContentFilter
  ): Promise<Array<Pick<PreviewResolveResult, 'versionId' | 'videoPreviewUrl' | 'videoPreviewUrls'>>> =>
    ipcRenderer.invoke('preview:resolveVideoBatch', items, contentFilter),

  getVersionVideoPreview: (
    versionIds: number[]
  ): Promise<Record<number, import('../shared/types').VersionVideoPreviewMeta>> =>
    ipcRenderer.invoke('preview:getVideoPreview', versionIds),

  markVersionVideoAbsent: (versionId: number, modelId: number): Promise<void> =>
    ipcRenderer.invoke('preview:markVideoAbsent', { versionId, modelId }),

  getVideoPreviewSyncPending: (): Promise<number> =>
    ipcRenderer.invoke('preview:getVideoSyncPending'),

  syncVideoPreviews: (): Promise<MaintenanceRunReply<VideoPreviewSyncResult>> =>
    ipcRenderer.invoke('preview:syncVideoAll'),

  getInventory: (options?: InventoryGetOptions): Promise<InventoryGetResult> =>
    ipcRenderer.invoke('inventory:getAll', options),
  /** Rows changed since a full getInventory / delta revision. */
  getInventoryDelta: (base: { epoch: string; since: number }): Promise<InventoryDeltaResult> =>
    ipcRenderer.invoke('inventory:getDelta', base),
  /** Fast library size for the Loading popup (COUNT only). */
  getInventoryCount: (): Promise<number> => ipcRenderer.invoke('inventory:count'),
  notifyRendererReady: (): Promise<void> => ipcRenderer.invoke('app:rendererReady'),
  /** After Loading popup closes — starts Harvest / scan / downloads. */
  startSession: (): Promise<void> => ipcRenderer.invoke('app:startSession'),
  /** Library and Updates lists loaded (or failed) — main starts Harvest now (else after 60 s). */
  notifyBootListsLoaded: (): Promise<void> => ipcRenderer.invoke('app:bootListsLoaded'),
  getAppIconDataUrl: (): Promise<string | null> => ipcRenderer.invoke('app:iconDataUrl'),
  hideWindow: (): Promise<void> => ipcRenderer.invoke('window:hide'),
  toggleFullscreen: (): Promise<boolean> => ipcRenderer.invoke('window:toggleFullscreen'),
  isFullScreen: (): Promise<boolean> => ipcRenderer.invoke('window:isFullScreen'),
  enrichDeferred: (): Promise<DeferredDownload[]> => ipcRenderer.invoke('deferred:enrich'),
  assignTag: (
    versionIds: number[],
    tagName: string,
    opts?: { lockRouting?: boolean }
  ): Promise<InventoryRecord[]> =>
    ipcRenderer.invoke('inventory:assignTag', {
      versionIds,
      tagName,
      lockRouting: opts?.lockRouting
    }),
  assignByCivitaiTag: (
    civitaiTag: string,
    routingTag: string
  ): Promise<{ moved: number; skipped: number; queueUpdated: number; versionIds: number[] }> =>
    ipcRenderer.invoke('inventory:assignByCivitaiTag', { civitaiTag, routingTag }),

  reconcileTagFolders: (opts?: {
    onlyCivitaiTags?: string[]
  }): Promise<{
    moved: number
    skipped: number
    queueUpdated: number
    versionIds: number[]
  }> => ipcRenderer.invoke('inventory:reconcileTagFolders', opts),

  deleteInventoryVersion: (
    versionId: number,
    options?: { ban?: boolean; modelId?: number }
  ): Promise<{
    modelId: number
    versionId: number
    banned: boolean
    versionExcluded?: boolean
    alreadyGone?: boolean
  }> =>
    ipcRenderer.invoke('inventory:deleteVersion', {
      versionId,
      ban: options?.ban,
      modelId: options?.modelId
    }),

  patchVersionNsfw: (
    versionId: number,
    patch: { isNsfw?: boolean | null; nsfwLevel?: number | null }
  ): Promise<void> => ipcRenderer.invoke('inventory:patchNsfw', { versionId, ...patch }),

  setPreviewFromUrl: (
    versionId: number,
    imageUrl: string,
    modelId?: number
  ): Promise<{ savedToLibrary: boolean; record?: InventoryRecord }> =>
    ipcRenderer.invoke('inventory:setPreviewFromUrl', { versionId, imageUrl, modelId }),

  getPreferredPreviewUrl: (versionId: number): Promise<string | undefined> =>
    ipcRenderer.invoke('inventory:getPreferredPreviewUrl', versionId),

  previewModel: (input: string) => ipcRenderer.invoke('model:preview', input),

  getModelBanScope: (payload: import('../shared/ban-scope').BanScopeRequest): Promise<import('../shared/ban-scope').BanScopeResult> =>
    ipcRenderer.invoke('model:getBanScope', payload),

  getModelDetail: (payload: {
    modelId: number
    versionId: number
    domain?: CivitaiDomain
    swarmPath?: string
    modelName?: string
    previewUrl?: string
    author?: string
    baseModel?: string
    modelType?: string
    /** Skip Civitai API — library/swarm only (Missing tab open until Retry). */
    localOnly?: boolean
  }): Promise<CivitaiModelDetail> => ipcRenderer.invoke('model:getDetail', payload),

  /** The next HASH_VERIFY_BATCH files from the saved cursor (main picks the batch). */
  verifyLibraryHashes: (): Promise<MaintenanceRunReply<LibraryHashVerifyResult>> => ipcRenderer.invoke('library:verifyHashes'),

  syncLibrarySlugs: (slugFormat?: SlugFormat): Promise<MaintenanceRunReply<SlugSyncResult>> =>
    ipcRenderer.invoke('library:syncSlugs', slugFormat),

  /** Maintenance jobs: state in main (running job, last results, hash cursor, mismatches). */
  getMaintenanceState: (): Promise<MaintenanceSnapshot> => ipcRenderer.invoke('maintenance:getState'),
  onMaintenanceState: (cb: (state: MaintenanceSnapshot) => void) => {
    const handler = (_: unknown, state: MaintenanceSnapshot) => cb(state)
    ipcRenderer.on('maintenance:state', handler)
    return () => { ipcRenderer.removeListener('maintenance:state', handler) }
  },
  cancelMaintenance: (): Promise<boolean> => ipcRenderer.invoke('maintenance:cancel'),
  planSlugRename: (slugFormat: SlugFormat): Promise<SlugRenamePlan> => ipcRenderer.invoke('maintenance:planRename', slugFormat),
  getLibrarySyncPreview: (): Promise<LibrarySyncPreview> => ipcRenderer.invoke('maintenance:syncPreview'),
  resetHashVerifyCursor: (): Promise<MaintenanceSnapshot> => ipcRenderer.invoke('maintenance:resetHashCursor'),
  redownloadHashMismatch: (versionId: number): Promise<MismatchRequeueOutcome> =>
    ipcRenderer.invoke('maintenance:redownloadMismatch', versionId),

  onLibrarySyncProgress: (cb: (p: LibrarySyncProgress) => void) => {
    const handler = (_: unknown, p: LibrarySyncProgress) => cb(p)
    ipcRenderer.on('library:syncProgress', handler)
    return () => { ipcRenderer.removeListener('library:syncProgress', handler) }
  },

  onStorageError: (cb: (message: string) => void) => {
    const handler = (_: unknown, message: string) => cb(message)
    ipcRenderer.on('app:storageError', handler)
    return () => { ipcRenderer.removeListener('app:storageError', handler) }
  },

  onSettingsChanged: (cb: (settings: AppSettingsPublic) => void) => {
    const handler = (_: unknown, settings: AppSettingsPublic) => cb(settings)
    ipcRenderer.on('settings:changed', handler)
    return () => { ipcRenderer.removeListener('settings:changed', handler) }
  },

  /** Main switched a setting itself (drive offline, Checkpoint rule); the reason for the UI. */
  onSettingsForced: (cb: (notice: SettingsForcedNotice) => void) => {
    const handler = (_: unknown, notice: SettingsForcedNotice) => cb(notice)
    ipcRenderer.on('settings:forced', handler)
    return () => { ipcRenderer.removeListener('settings:forced', handler) }
  },

  /** Main asks Settings to save pending edits (window hidden, minimized or closed to the tray). */
  onSettingsFlushRequest: (cb: () => void) => {
    const handler = () => cb()
    ipcRenderer.on('settings:flushRequest', handler)
    return () => { ipcRenderer.removeListener('settings:flushRequest', handler) }
  },

  /** Main reports the window hidden / minimized (true) or shown / restored (false). */
  onWindowVisibility: (cb: (hidden: boolean) => void) => {
    let active = true
    let pushed = false
    const handler = (_: unknown, hidden: boolean) => {
      pushed = true
      cb(hidden === true)
    }
    ipcRenderer.on('window:visibility', handler)
    // Pull the current state (a push sent before this subscription is not buffered); a push that
    // arrives first is newer and wins.
    void ipcRenderer.invoke('window:isHidden').then((hidden: unknown) => {
      if (active && !pushed && typeof hidden === 'boolean') cb(hidden)
    }).catch(() => {})
    return () => {
      active = false
      ipcRenderer.removeListener('window:visibility', handler)
    }
  },

  /** Quit handshake: main asks before quitting; the renderer flushes Settings and reports dirty editors. */
  onQuitRequest: (cb: (requestId: number) => void) => {
    const handler = (_: unknown, requestId: number) => cb(requestId)
    ipcRenderer.on('app:quitRequest', handler)
    return () => { ipcRenderer.removeListener('app:quitRequest', handler) }
  },
  sendQuitReply: (requestId: number, reply: QuitRendererReply) => ipcRenderer.send('app:quitReply', requestId, reply),

  onLibraryHashProgress: (cb: (p: LibraryHashVerifyProgress) => void) => {
    const handler = (_: unknown, p: LibraryHashVerifyProgress) => cb(p)
    ipcRenderer.on('library:hashProgress', handler)
    return () => { ipcRenderer.removeListener('library:hashProgress', handler) }
  },

  onVideoPreviewSyncProgress: (cb: (p: VideoPreviewSyncProgress) => void) => {
    const handler = (_: unknown, p: VideoPreviewSyncProgress) => cb(p)
    ipcRenderer.on('preview:videoSyncProgress', handler)
    return () => { ipcRenderer.removeListener('preview:videoSyncProgress', handler) }
  },

  onVideoPreviewSyncComplete: (cb: (result: VideoPreviewSyncResult) => void) => {
    const handler = (_: unknown, result: VideoPreviewSyncResult) => cb(result)
    ipcRenderer.on('preview:videoSyncComplete', handler)
    return () => { ipcRenderer.removeListener('preview:videoSyncComplete', handler) }
  },

  enqueueDownload: (
    request: DownloadRequest,
    meta?: {
      modelName?: string
      previewUrl?: string
      routingTag?: string
      modelType?: string
      author?: string
      civitaiTags?: string[]
      fileSizeBytes?: number
      nsfw?: boolean
      nsfwLevel?: number
      manual?: boolean
      startNow?: boolean
    }
  ): Promise<string> => ipcRenderer.invoke('download:enqueue', request, meta),

  /** One user click to ask Civitai for this version past the early-access gate. */
  downloadWithAccess: (request: AccessAttemptRequest): Promise<AccessAttemptResult> =>
    ipcRenderer.invoke('download:accessAttempt', request),

  /** Banner `Try now` — end the queue-wide wait after a 429 now. */
  clearDownloadRateLimit: (): Promise<DownloadQueueState> => ipcRenderer.invoke('download:clearRateLimit'),

  getDownloadQueue: (): Promise<DownloadQueueState> => ipcRenderer.invoke('download:getQueue'),
  reconcileDownloadQueue: (): Promise<DownloadQueueState> =>
    ipcRenderer.invoke('download:reconcile'),
  startDownloads: (): Promise<DownloadQueueState> => ipcRenderer.invoke('download:start'),
  cancelDownload: (versionId: number): Promise<void> => ipcRenderer.invoke('download:cancel', versionId),
  dismissDownload: (queueId: string): Promise<DownloadQueueState> =>
    ipcRenderer.invoke('download:dismiss', queueId),
  retryFailedDownload: (queueId: string): Promise<DownloadQueueState> =>
    ipcRenderer.invoke('download:retryFailed', queueId),
  runDownloadNow: (queueId: string): Promise<DownloadQueueState> =>
    ipcRenderer.invoke('download:runNow', queueId),
  prioritizeDownload: (queueId: string): Promise<DownloadQueueState> =>
    ipcRenderer.invoke('download:priority', queueId),
  setDownloadRouting: (versionId: number, routingTag: string): Promise<DownloadQueueState> =>
    ipcRenderer.invoke('download:setRouting', { versionId, routingTag }),
  clearDownloadQueue: (): Promise<{ queue: DownloadQueueState; settings: AppSettingsPublic }> =>
    ipcRenderer.invoke('download:clearQueue'),

  runScan: (): Promise<ScanResult[]> => ipcRenderer.invoke('scan:run'),
  scanLibraryVersions: (): Promise<LibraryVersionScanResult> =>
    ipcRenderer.invoke('scan:libraryVersions'),
  getScanStatus: (): Promise<AppStatus> => ipcRenderer.invoke('scan:status'),
  getScanScheduleInfo: (): Promise<import('../shared/types').ScanScheduleInfo> =>
    ipcRenderer.invoke('scan:scheduleInfo'),
  getActivity: (): Promise<ActivityEntry[]> => ipcRenderer.invoke('activity:get'),
  getPending: (): Promise<PendingVersion[]> => ipcRenderer.invoke('pending:get'),
  syncBrowseUpdates: (models: WatchRuleTestModel[]): Promise<{ offered: number }> =>
    ipcRenderer.invoke('pending:syncBrowse', models),
  getBrowseGallery: (): Promise<WatchRuleTestResult | null> =>
    ipcRenderer.invoke('browse:getGallery'),
  getBrowseCardCache: (
    versionIds: number[]
  ): Promise<Record<number, WatchRuleTestModel>> =>
    ipcRenderer.invoke('browse:getCardCache', versionIds),
  lookupBrowseId: (id: number | string, kind?: BrowseIdKind): Promise<WatchRuleTestModel | null> =>
    ipcRenderer.invoke('browse:lookupId', id, kind),
  lookupBrowsePack: (id: number | string): Promise<WatchRuleTestModel[]> =>
    ipcRenderer.invoke('browse:lookupPack', id),
  /** Text search against Civitai — full same-base version packs; not gated by Browse hide filters. */
  searchBrowseText: (query: string): Promise<WatchRuleTestModel[]> =>
    ipcRenderer.invoke('browse:searchText', query),
  approvePending: (payload: {
    modelId: number
    versionId: number
    routingTag?: string
  }): Promise<{ status: string; modelId: number; versionId: number }> =>
    ipcRenderer.invoke('pending:approve', payload),
  enablePendingAutoUpdate: (payload: {
    modelId: number
    modelName?: string
  }): Promise<{ modelId: number; enabled: true; queued: number; versionIds: number[] }> =>
    ipcRenderer.invoke('pending:enableAutoUpdate', payload),
  ignoreModel: (modelId: number): Promise<void> => ipcRenderer.invoke('pending:ignore', modelId),
  banModel: (
    modelId: number,
    modelName?: string,
    stub?: BanModelStub
  ): Promise<{ modelId: number; deletedVersions: number }> =>
    ipcRenderer.invoke('model:ban', { modelId, modelName, ...stub }),
  forgetModel: (
    modelId: number,
    modelName?: string,
    stub?: BanModelStub,
    options?: import('../shared/model-actions').ForgetOptions
  ): Promise<import('../shared/model-actions').ForgetResponse> =>
    ipcRenderer.invoke('model:forget', { modelId, modelName, ...stub, ...options }),
  forgetVersion: (payload: { modelId: number; versionId: number } & import('../shared/model-actions').ForgetOptions):
    Promise<import('../shared/model-actions').ForgetResponse> =>
    ipcRenderer.invoke('model:forgetVersion', payload),
  unforget: (payload: { modelId: number; versionId?: number }):
    Promise<{ modelId: number; versionId?: number; unforgotten: boolean }> =>
    ipcRenderer.invoke('model:unforget', payload),
  unbanModel: (
    modelId: number,
    opts?: {
      routingTag?: string
      versionId?: number
      modelName?: string
      modelType?: string
      baseModel?: string
      author?: string
      previewUrl?: string
      tags?: string[]
      sourceDomain?: 'com' | 'red'
    }
  ): Promise<{ modelId: number; queued?: boolean }> =>
    ipcRenderer.invoke('model:unban', modelId, opts),
  excludeVersion: (payload: {
    modelId: number
    versionId: number
    modelName?: string
    versionName?: string
    baseModel?: string
    author?: string
    previewUrl?: string
    modelType?: string
    tags?: string[]
    sourceDomain?: import('../shared/types').CivitaiDomain
  }): Promise<{ modelId: number; versionId: number }> =>
    ipcRenderer.invoke('model:excludeVersion', payload),
  allowVersion: (payload: {
    modelId: number
    versionId: number
    siblings?: Array<{
      versionId: number
      modelName?: string
      versionName?: string
      baseModel?: string
      author?: string
      previewUrl?: string
      modelType?: string
      tags?: string[]
    }>
  }): Promise<{
    modelId: number
    versionId: number
    wasModelBanned: boolean
    siblingExcludedIds: number[]
  }> => ipcRenderer.invoke('model:allowVersion', payload),
  getBannedModels: (): Promise<BannedModel[]> => ipcRenderer.invoke('model:getBanned'),
  getExclusions: (): Promise<ExclusionReviewItem[]> => ipcRenderer.invoke('exclusions:get'),
  dismissTagSkip: (modelId: number): Promise<{ modelId: number }> =>
    ipcRenderer.invoke('exclusions:dismissTagSkip', modelId),
  allowTagSkip: (
    modelId: number,
    stub?: {
      versionId?: number
      modelName?: string
      modelType?: string
      baseModel?: string
      author?: string
      previewUrl?: string
      tags?: string[]
      sourceDomain?: 'com' | 'red'
      routingTag?: string
    }
  ): Promise<{ modelId: number; queued: boolean }> =>
    ipcRenderer.invoke('exclusions:allowTagSkip', modelId, stub),
  getTagSkipAllowlist: (): Promise<{ modelIds: number[] }> =>
    ipcRenderer.invoke('exclusions:getTagSkipAllowlist'),
  acknowledgeTagSkip: (modelId: number): Promise<{ modelId: number }> =>
    ipcRenderer.invoke('exclusions:acknowledgeTagSkip', modelId),
  getMissingBanSeen: (): Promise<{
    byModelId: Record<number, string>
    countByDay: Record<string, number>
  }> => ipcRenderer.invoke('exclusions:getBanSeen'),
  markMissingBanSeen: (
    modelIds: number[],
    seenDay: string
  ): Promise<{
    marked: number[]
    byModelId: Record<number, string>
    countByDay: Record<string, number>
  }> => ipcRenderer.invoke('exclusions:markBanSeen', { modelIds, seenDay }),
  clearMissingBanSeen: (
    opts?: string | { day?: string; modelId?: number }
  ): Promise<{
    byModelId: Record<number, string>
    countByDay: Record<string, number>
  }> => {
    const payload =
      typeof opts === 'string' ? { day: opts } : opts && typeof opts === 'object' ? opts : {}
    return ipcRenderer.invoke('exclusions:clearBanSeen', payload)
  },
  pruneMissingBanSeen: (
    keepModelIds: number[]
  ): Promise<{
    byModelId: Record<number, string>
    countByDay: Record<string, number>
  }> => ipcRenderer.invoke('exclusions:pruneBanSeen', { keepModelIds }),
  setModelAutoUpdate: (modelId: number, enabled: boolean, modelName?: string) =>
    ipcRenderer.invoke('model:setAutoUpdate', { modelId, enabled, modelName }),
  getAutoUpdateModels: (): Promise<Array<{ modelId: number; modelName: string; enabledAt: string }>> => ipcRenderer.invoke('model:getAutoUpdate'),
  /** Main turned Always update off by itself (a ban); re-read getAutoUpdateModels. */
  onAutoUpdateModelsChanged: (cb: (payload: { modelId: number }) => void) => {
    const handler = (_: unknown, payload: { modelId: number }) => cb(payload)
    ipcRenderer.on('autoUpdate:changed', handler)
    return () => { ipcRenderer.removeListener('autoUpdate:changed', handler) }
  },
  dismissPending: (versionId: number): Promise<void> =>
    ipcRenderer.invoke('pending:dismiss', versionId),
  skipPending: (versionId: number): Promise<void> =>
    ipcRenderer.invoke('pending:skip', versionId),
  unskipPending: (versionId: number): Promise<void> =>
    ipcRenderer.invoke('pending:unskip', versionId),
  forgetPendingVersion: (versionId: number): Promise<void> =>
    ipcRenderer.invoke('pending:forgetVersion', versionId),
  getPendingSeen: (): Promise<{ byVersionId: Record<number, string> }> =>
    ipcRenderer.invoke('pending:getSeen'),
  markPendingSeen: (
    versionIds: number[],
    seenDay: string
  ): Promise<{ marked: number[]; byVersionId: Record<number, string> }> =>
    ipcRenderer.invoke('pending:markSeen', { versionIds, seenDay }),
  clearPendingSeen: (
    versionId?: number
  ): Promise<{ byVersionId: Record<number, string> }> =>
    ipcRenderer.invoke('pending:clearSeen', versionId ? { versionId } : {}),

  getDeferred: (): Promise<DeferredDownload[]> => ipcRenderer.invoke('deferred:get'),
  getEaAccessSeen: (): Promise<{ byVersionId: Record<number, string> }> =>
    ipcRenderer.invoke('deferred:getSeen'),
  markEaAccessSeen: (
    versionIds: number[],
    seenDay: string
  ): Promise<{ marked: number[]; byVersionId: Record<number, string> }> =>
    ipcRenderer.invoke('deferred:markSeen', { versionIds, seenDay }),
  pruneEaAccessSeen: (
    keepVersionIds: number[]
  ): Promise<{ byVersionId: Record<number, string> }> =>
    ipcRenderer.invoke('deferred:pruneSeen', { keepVersionIds }),
  getCrawlStatus: (): Promise<Record<string, import('../shared/types').RuleCrawlStatus>> =>
    ipcRenderer.invoke('crawl:getStatus'),
  retryAllDeferred: (): Promise<{
    count: number
    queue: DownloadQueueState
    deferred: DeferredDownload[]
  }> => ipcRenderer.invoke('deferred:retryAll'),
  retryDeferred: (
    versionId: number
  ): Promise<{ ok: boolean; queue: DownloadQueueState; deferred: DeferredDownload[] }> =>
    ipcRenderer.invoke('deferred:retry', versionId),
  dismissDeferred: (versionId: number): Promise<DeferredDownload[]> =>
    ipcRenderer.invoke('deferred:dismiss', versionId),

  getIncomplete: (): Promise<IncompleteModel[]> => ipcRenderer.invoke('incomplete:get'),
  recheckIncomplete: (): Promise<{
    checked: number
    resolved: number
    stoppedEarly?: boolean
    stopReason?: string
    items: IncompleteModel[]
  }> => ipcRenderer.invoke('incomplete:recheck'),
  downloadIncomplete: (payload: {
    modelId: number
    downloadUrl?: string
  }): Promise<
    IncompleteDownloadResult & { queue: DownloadQueueState; items: IncompleteModel[] }
  > => ipcRenderer.invoke('incomplete:download', payload),
  dismissIncomplete: (modelId: number): Promise<IncompleteModel[]> =>
    ipcRenderer.invoke('incomplete:dismiss', modelId),

  getMissing: (): Promise<MissingModel[]> => ipcRenderer.invoke('missing:get'),
  getMissingOne: (modelId: number): Promise<MissingModel | null> =>
    ipcRenderer.invoke('missing:getOne', modelId),
  recheckMissing: (
    opts?: { onlySuspect?: boolean }
  ): Promise<{
    checked: number
    recovered: number
    confirmed: number
    items: MissingModel[]
    throttled?: boolean
  }> => ipcRenderer.invoke('missing:recheck', opts),
  dismissMissing: (modelId: number): Promise<MissingModel[]> =>
    ipcRenderer.invoke('missing:dismiss', modelId),
  acknowledgeMissing: (modelId: number): Promise<MissingModel[]> =>
    ipcRenderer.invoke('missing:acknowledge', modelId),
  acknowledgeUnackedMissing: (): Promise<{ acknowledged: number; items: MissingModel[] }> =>
    ipcRenderer.invoke('missing:acknowledgeUnacked'),
  /** Ask the Civitai download link for the Missing row's version; the row comes back with the verdict. */
  checkMissingLink: (modelId: number): Promise<MissingModel | null> =>
    ipcRenderer.invoke('missing:checkLink', modelId),

  /**
   * Chromium-friendly local file URL for <img>/<video>.
   * Use media:///C:/... (forward slashes) — encodeURIComponent(whole Windows path)
   * puts %5C in the host and often fails to load (No image).
   */
  toMediaUrl: (filePath: string): string => {
    return toMediaProtocolUrl(filePath)
  },
  showInFolder: (filePath: string): Promise<void> => ipcRenderer.invoke('shell:showInFolder', filePath),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('shell:openExternal', url),
  openLogFolder: (): Promise<void> => ipcRenderer.invoke('diagnostics:openLogFolder'),
  getAppInfo: (): Promise<AppInfo> => ipcRenderer.invoke('diagnostics:appInfo'),
  /** Copies redacted diagnostics (versions, this session's errors plus `error`, log tail) to the clipboard. */
  copyDiagnostics: (error?: ErrorReport): Promise<void> => ipcRenderer.invoke('diagnostics:copy', error),
  reportRendererError: (error: ErrorReport): Promise<void> => ipcRenderer.invoke('diagnostics:reportError', error),

  /** Full queue state: structural changes (add, remove, status, pause, readiness, metadata). */
  onDownloadQueue: (cb: (state: DownloadQueueState) => void) => {
    const handler = (_: unknown, state: DownloadQueueState) => cb(state)
    ipcRenderer.on('download:queue', handler)
    return () => { ipcRenderer.removeListener('download:queue', handler) }
  },
  /** Throttled byte progress of downloading rows only; apply on top of the last full state. */
  onDownloadProgress: (cb: (delta: DownloadQueueProgressDelta) => void) => {
    const handler = (_: unknown, delta: DownloadQueueProgressDelta) => cb(delta)
    ipcRenderer.on('download:progress', handler)
    return () => { ipcRenderer.removeListener('download:progress', handler) }
  },
  /** Outcome codes of access attempts (started, granted, one terminal code per run). */
  onDownloadAccessOutcome: (cb: (event: AccessOutcomeEvent) => void) => {
    const handler = (_: unknown, event: AccessOutcomeEvent) => cb(event)
    ipcRenderer.on('download:accessOutcome', handler)
    return () => { ipcRenderer.removeListener('download:accessOutcome', handler) }
  },
  /** Reliable Session-downloads signal (survives done→prune races on download:queue). */
  onDownloadSessionComplete: (cb: (payload: { versionIds: number[]; sessionDownloadCount?: number }) => void) => {
    const handler = (_: unknown, payload: { versionIds: number[]; sessionDownloadCount?: number }) => cb(payload)
    ipcRenderer.on('download:sessionComplete', handler)
    return () => { ipcRenderer.removeListener('download:sessionComplete', handler) }
  },
  onActivity: (cb: (e: ActivityEntry) => void) => {
    const handler = (_: unknown, e: ActivityEntry) => cb(e)
    ipcRenderer.on('activity:entry', handler)
    return () => { ipcRenderer.removeListener('activity:entry', handler) }
  },
  onVersionScanProgress: (cb: (p: LibraryVersionScanProgress) => void) => {
    const handler = (_: unknown, p: LibraryVersionScanProgress) => cb(p)
    ipcRenderer.on('version-scan:progress', handler)
    return () => { ipcRenderer.removeListener('version-scan:progress', handler) }
  },
  onVersionScanComplete: (cb: () => void) => {
    const handler = () => cb()
    ipcRenderer.on('version-scan:complete', handler)
    return () => { ipcRenderer.removeListener('version-scan:complete', handler) }
  },
  onAppStatus: (cb: (s: AppStatus) => void) => {
    const handler = (_: unknown, s: AppStatus) => cb(s)
    ipcRenderer.on('app:status', handler)
    return () => { ipcRenderer.removeListener('app:status', handler) }
  },
  onPendingVersions: (cb: (p: PendingVersion[]) => void) => {
    const handler = (_: unknown, p: PendingVersion[]) => cb(p)
    ipcRenderer.on('pending:versions', handler)
    return () => { ipcRenderer.removeListener('pending:versions', handler) }
  },
  onDeferredVersions: (cb: (d: DeferredDownload[]) => void) => {
    const handler = (_: unknown, d: DeferredDownload[]) => cb(d)
    ipcRenderer.on('deferred:versions', handler)
    return () => { ipcRenderer.removeListener('deferred:versions', handler) }
  },
  onIncompleteList: (cb: (items: IncompleteModel[]) => void) => {
    const handler = (_: unknown, items: IncompleteModel[]) => cb(items)
    ipcRenderer.on('incomplete:list', handler)
    return () => { ipcRenderer.removeListener('incomplete:list', handler) }
  },
  onIncompleteRecheckProgress: (
    cb: (progress: {
      current: number
      total: number
      resolved: number
      modelId?: number
      done?: boolean
    }) => void
  ) => {
    const handler = (
      _: unknown,
      progress: {
        current: number
        total: number
        resolved: number
        modelId?: number
        done?: boolean
      }
    ) => cb(progress)
    ipcRenderer.on('incomplete:recheckProgress', handler)
    return () => { ipcRenderer.removeListener('incomplete:recheckProgress', handler) }
  },
  onMissingList: (cb: (items: MissingModel[]) => void) => {
    const handler = (_: unknown, items: MissingModel[]) => cb(items)
    ipcRenderer.on('missing:list', handler)
    return () => { ipcRenderer.removeListener('missing:list', handler) }
  },
  onModelForgotten: (cb: (result: import('../shared/model-actions').ForgetResult) => void) => {
    const handler = (_: unknown, result: import('../shared/model-actions').ForgetResult) => cb(result)
    ipcRenderer.on('model:forgotten', handler)
    return () => { ipcRenderer.removeListener('model:forgotten', handler) }
  },
  onExclusionsList: (cb: (items: ExclusionReviewItem[]) => void) => {
    const handler = (_: unknown, items: ExclusionReviewItem[]) => cb(items)
    ipcRenderer.on('exclusions:list', handler)
    return () => { ipcRenderer.removeListener('exclusions:list', handler) }
  },
  onExclusionsRemoved: (
    cb: (payload: { modelId: number; versionId?: number; kinds?: string[] }) => void
  ) => {
    const handler = (
      _: unknown,
      payload: { modelId: number; versionId?: number; kinds?: string[] }
    ) => cb(payload)
    ipcRenderer.on('exclusions:removed', handler)
    return () => { ipcRenderer.removeListener('exclusions:removed', handler) }
  },
  onHiddenTagApplyProgress: (cb: (payload: HiddenTagApplyProgress) => void) => {
    const handler = (_: unknown, payload: HiddenTagApplyProgress) => cb(payload)
    ipcRenderer.on('hiddenTags:applyProgress', handler)
    return () => { ipcRenderer.removeListener('hiddenTags:applyProgress', handler) }
  },
  onTagFoldersReconcileProgress: (cb: (payload: TagFoldersReconcileProgress) => void) => {
    const handler = (_: unknown, payload: TagFoldersReconcileProgress) => cb(payload)
    ipcRenderer.on('tagFolders:reconcileProgress', handler)
    return () => { ipcRenderer.removeListener('tagFolders:reconcileProgress', handler) }
  },
  onScanComplete: (cb: (r: ScanResult[]) => void) => {
    const handler = (_: unknown, r: ScanResult[]) => cb(r)
    ipcRenderer.on('scan:complete', handler)
    return () => { ipcRenderer.removeListener('scan:complete', handler) }
  },
  onCrawlPage: (cb: (payload: CrawlPagePayload) => void) => {
    const handler = (_: unknown, payload: CrawlPagePayload) => cb(payload)
    ipcRenderer.on('crawl:page', handler)
    return () => { ipcRenderer.removeListener('crawl:page', handler) }
  },
  onCrawlBrowseReset: (cb: (payload?: { galleryGeneration?: number; keepGallery?: boolean }) => void) => {
    const handler = (
      _: unknown,
      payload?: { galleryGeneration?: number; keepGallery?: boolean }
    ) => cb(payload)
    ipcRenderer.on('crawl:browseReset', handler)
    return () => { ipcRenderer.removeListener('crawl:browseReset', handler) }
  },
  onCrawlProgress: (cb: (payload: import('../shared/types').CrawlProgressPayload | null) => void) => {
    const handler = (_: unknown, payload: import('../shared/types').CrawlProgressPayload | null) =>
      cb(payload)
    ipcRenderer.on('crawl:progress', handler)
    return () => { ipcRenderer.removeListener('crawl:progress', handler) }
  },
  onFullscreenChange: (cb: (full: boolean) => void) => {
    const handler = (_: unknown, full: boolean) => cb(full)
    ipcRenderer.on('window:fullscreenChanged', handler)
    return () => { ipcRenderer.removeListener('window:fullscreenChanged', handler) }
  },
  onBrowsePreviewPref: (
    cb: (payload: { modelId: number; versionId: number; previewUrl: string }) => void
  ) => {
    const handler = (
      _: unknown,
      payload: { modelId: number; versionId: number; previewUrl: string }
    ) => cb(payload)
    ipcRenderer.on('browse:previewPref', handler)
    return () => { ipcRenderer.removeListener('browse:previewPref', handler) }
  }
}

contextBridge.exposeInMainWorld('api', api)

try {
  initialAppearance = readAppearanceBootstrapSync()
  if (document.documentElement) {
    applyAppearanceToDocument(document, initialAppearance)
    document.documentElement.classList.add('appearance-ready')
  }
} catch (err) {
  console.error('[preload] appearance bootstrap failed:', err)
}

export type Api = typeof api
