import { app, BrowserWindow, ipcMain, powerSaveBlocker, protocol } from 'electron'
import { realpathSync } from 'fs'
import { createKeepAwake, type KeepAwake } from './keep-awake'
import { getMediaAllowedRoots, previewCacheDirPath } from './media-cache-path'
import { createMediaRequestHandler } from './media-protocol'
import { isInsideCacheFolder, PREVIEW_CACHE_TOUCH_AFTER_MS, touchCacheFile } from './preview-cache-evict'
import { CivitaiClient } from '../shared/civitai-client'
import { CivitaiClientPool } from '../shared/civitai-client-pool'
import type {
  AppSettings,
  ContentFilter,
  InventoryRecord,
  WatchRule,
  WatchRuleSearchOptions,
  WatchRuleTestResult,
  CivitaiDomain,
  WatchRuleTestModel
} from '../shared/types'
import { collectLibraryScanRoots, apiNsfwParam, apiEarlyAccessParam, apiTagSearchVariants, matchesContentFilter, aggregateResultTags, browseModelDedupeKey, preferBrowseModel, civitaiSearchParamsFromRule, parseRuleFilterTags, isDisplayablePreviewUrl, normalizePreviewDisplayUrl } from '../shared/utils'
import { resolveSearchNextCursor, sanitizeCrawlCursor } from '../shared/civitai-pagination'
import { DownloadQueue } from './download-queue'
import { desktopNotices } from './desktop-notices'
import { DownloadService } from './download-service'
import { civitaiUserAgent } from './download-resolver'
import * as inventory from './inventory'
import { finalizeBrowseCards } from './browse-cache'
import { buildSampleModels, buildWatchRuleTestResult } from './browse-models'
import { supplementRuleSearchWithTagVariants } from './rule-search-supplement'
import { forgetSelection } from './model-forget'
import { announceAutoUpdateOff, type AutoUpdateTurnedOff } from './auto-update-off'
import { needsPermanentDelete } from '../shared/model-actions'
import { checkApiKeyOnce } from './api-key-store'
import { emitMissingList } from './missing-models'
import { configureDownloadLinkProbe } from './missing-link-check'
import { verifyLibraryHashes } from './library-hash-verify'
import { planLibrarySlugRename, syncLibrarySlugs } from './slug-rename'
import { createMaintenanceJobs } from './maintenance-jobs'
import { requeueMismatchedFile } from './library-file-repair'
import {
  HASH_VERIFY_BATCH,
  type HashVerifyMismatch,
  type LibrarySyncJobResult,
  type LibrarySyncPreview,
  type MaintenanceSnapshot,
  type MismatchRequeueOutcome
} from '../shared/maintenance'
import { sendToRenderer, setRendererReady, createThrottledProgressEmitter, bindRendererWindow, flushDeferredRendererMessages } from './window-notify'
import { ScanScheduler } from './scheduler'
import {
  getSettings,
  getAppearanceBootstrap,
  getTagRules,
  getMaintenanceState,
  saveMaintenanceState,
  saveSettings,
  toPublicSettings
} from './settings-store'
import { reportSettingsForced } from './settings-forced'
import { checkConfiguredOutputFoldersReachable, clearOutputPathReachCache, describeUnreachableOutputPath, isOutputPathRootReachable, isConfiguredOutputOffline } from './output-paths'
import { createSettingsSaveHandlers } from './settings-save'
import { applyLaunchAtLogin } from './launch-at-login'
import type { IpcContext } from './ipc/context'
import { registerSettingsIpc } from './ipc/settings'
import { registerPreviewsIpc } from './ipc/previews'
import { registerWatchIpc } from './ipc/watch'
import { registerInventoryIpc } from './ipc/inventory'
import { registerModelActionsIpc } from './ipc/model-actions'
import { registerLibraryEditsIpc } from './ipc/library-edits'
import { registerDownloadsIpc } from './ipc/downloads'
import { registerScanBrowseIpc } from './ipc/scan-browse'
import { registerAppWindowIpc } from './ipc/app-window'
import { registerPendingIpc } from './ipc/pending'
import { registerDeferredIpc } from './ipc/deferred'
import { registerIncompleteMissingIpc } from './ipc/incomplete-missing'
import { registerShellDiagnosticsIpc } from './ipc/shell-diagnostics'
import { registerModelDetailIpc } from './ipc/model-detail'
import { activityMessage, activityPart, activityJoin } from '../shared/activity-message'
import { ipcError } from '../shared/ipc-errors'

let storageAlertSent = false

/** Tell the renderer — never use native dialog.showMessageBox (it freezes the UI). */
function notifyOutputStorageUnavailable(message: string): void {
  applyOutputStorageOfflinePolicy()
  // One modal/banner per offline episode (reset when folders become reachable again).
  if (storageAlertSent) return
  storageAlertSent = true
  sendToRenderer(() => mainWindow, 'app:storageError', message)
}

function resetStorageAlertGate(): void {
  storageAlertSent = false
}

/** Pause downloads and turn off Harvest while output drive is missing. */
function applyOutputStorageOfflinePolicy(): void {
  if (!isConfiguredOutputOffline()) return
  downloadQueue?.pause('outputMissing')
  const prev = getSettings()
  if (prev.nightMode || prev.crawlAutoDownload !== false) {
    saveSettings({ nightMode: false, crawlAutoDownload: false })
    const keys: (keyof AppSettings)[] = []
    if (prev.crawlAutoDownload !== false) keys.push('crawlAutoDownload')
    if (prev.nightMode) keys.push('nightMode')
    reportSettingsForced(keys, 'storageOffline')
  }
  if (scheduler) void scheduler.stopContinuousCrawl().catch(() => {})
  scheduler?.setStatus('idle')
  sendToRenderer(() => mainWindow, 'settings:changed', toPublicSettings(getSettings()))
}

/** Avoid media:// loads on offline roots (Chromium open of F:\ freezes the app). */
function maskOfflinePreviews(items: InventoryRecord[]): InventoryRecord[] {
  return items.map((r) =>
    isOutputPathRootReachable(r.previewPath || r.modelPath || r.outputFolder)
      ? r
      : { ...r, previewPath: '' }
  )
}

let mainWindow: BrowserWindow | null = null
let mainWindowChromeBoundId: number | null = null
let clientPool: CivitaiClientPool
let downloadService: DownloadService
let downloadQueue: DownloadQueue
let scheduler: ScanScheduler
let schedulerStarted = false
/** One power request for the whole app, shared across initIpc() re-runs. */
let keepAwake: KeepAwake | null = null

// The desktop notices read the settings and the queue of this module; index.ts attaches
// the tray and the window. Main writes the hint key (writer: 'main').
desktopNotices.configure({
  settings: () => getSettings(),
  markTrayHintShown: () => {
    saveSettings({ trayHintShown: true })
  },
  queueView: () => downloadQueue?.noticeView() ?? null,
  log: (line) => console.warn(line)
})

export function disposeKeepAwake(): void {
  keepAwake?.dispose()
  keepAwake = null
}

// Settings maintenance actions, one at a time; state shared across initIpc() re-runs.
let maintenanceMismatches: HashVerifyMismatch[] = []
const maintenanceJobs = createMaintenanceJobs({ emit: () => broadcastMaintenance() })

function maintenanceSnapshot(): MaintenanceSnapshot {
  const cursor = getMaintenanceState().hashVerify
  return {
    ...maintenanceJobs.snapshot(),
    hashCursor: cursor ? { checked: cursor.checked, total: cursor.total, updatedAt: cursor.updatedAt } : { checked: 0, total: 0, updatedAt: null },
    mismatches: maintenanceMismatches.map((m) => ({ ...m }))
  }
}

function broadcastMaintenance(): void {
  sendToRenderer(() => mainWindow, 'maintenance:state', maintenanceSnapshot())
}

const SLUG_FORMATS = new Set(['compact', 'versionName', 'modelTitle'])
function slugFormatOrSaved(value: unknown): import('../shared/types').SlugFormat {
  if (typeof value === 'string' && SLUG_FORMATS.has(value)) return value as import('../shared/types').SlugFormat
  return getSettings().slugFormat ?? 'versionName'
}

/** The last Sync result without the inventory rows (kept in main for the session). */
function syncJobSummary(result: import('../shared/types').InventoryGetResult): LibrarySyncJobResult {
  const { items: _items, suspiciousFiles: _files, ...summary } = result
  return summary
}

const IPC_CHANNELS = [
  'settings:get',
  'settings:save',
  'settings:removeApiKey',
  'settings:testApiKey',
  'settings:getForced',
  'settings:export',
  'settings:importPreview',
  'settings:importApply',
  'dialog:pickFolder',
  'tagRules:get',
  'tagRules:save',
  'tagDisplayNames:get',
  'tagDisplayNames:save',
  'viewPrefs:get',
  'viewPrefs:save',
  'watchRules:get',
  'watchRules:save',
  'civitai:getEnums',
  'watch:test',
  'watch:queueAll',
  'inventory:getAll',
  'inventory:getDelta',
  'inventory:count',
  'model:ban',
  'model:forget',
  'model:forgetVersion',
  'model:unforget',
  'model:unban',
  'model:getBanned',
  'model:setAutoUpdate',
  'model:getAutoUpdate',
  'inventory:assignTag',
  'inventory:assignByCivitaiTag',
  'inventory:reconcileTagFolders',
  'inventory:deleteVersion',
  'inventory:patchNsfw',
  'inventory:setPreviewFromUrl',
  'inventory:getPreferredPreviewUrl',
  'model:preview',
  'download:enqueue',
  'download:accessAttempt',
  'download:getQueue',
  'download:reconcile',
  'download:start',
  'download:cancel',
  'download:dismiss',
  'download:retryFailed',
  'download:runNow',
  'download:priority',
  'download:clearRateLimit',
  'download:setRouting',
  'download:clearQueue',
  'scan:run',
  'scan:libraryVersions',
  'scan:status',
  'activity:get',
  'pending:get',
  'pending:syncBrowse',
  'pending:approve',
  'pending:enableAutoUpdate',
  'pending:ignore',
  'pending:dismiss',
  'pending:skip',
  'pending:unskip',
  'pending:forgetVersion',
  'pending:getSeen',
  'pending:markSeen',
  'pending:clearSeen',
  'deferred:get',
  'deferred:getSeen',
  'deferred:markSeen',
  'deferred:pruneSeen',
  'deferred:enrich',
  'deferred:retry',
  'deferred:retryAll',
  'deferred:dismiss',
  'shell:showInFolder',
  'shell:openExternal',
  'diagnostics:openLogFolder',
  'diagnostics:appInfo',
  'diagnostics:copy',
  'diagnostics:reportError',
  'preview:resolveBatch',
  'preview:resolveVideoBatch',
  'preview:getVideoPreview',
  'preview:markVideoAbsent',
  'preview:syncVideoAll',
  'preview:getVideoSyncPending',
  'browse:getCardCache',
  'model:getDetail',
  'model:getBanScope',
  'library:verifyHashes',
  'library:syncSlugs',
  'maintenance:getState',
  'maintenance:cancel',
  'maintenance:planRename',
  'maintenance:syncPreview',
  'maintenance:resetHashCursor',
  'maintenance:redownloadMismatch',
  'app:rendererReady',
  'app:startSession',
  'app:bootListsLoaded',
  'app:iconDataUrl',
  'window:hide',
  'window:toggleFullscreen',
  'window:isFullScreen',
  'window:isHidden',
  'missing:checkLink'
] as const

function clearIpcHandlers(): void {
  for (const channel of IPC_CHANNELS) {
    ipcMain.removeHandler(channel)
  }
}

function ruleContentFilter(rule: WatchRule): ContentFilter {
  return rule.contentFilter ?? getSettings().contentFilter
}

function persistResolvedVideoPreviews(
  items: import('../shared/types').PreviewResolveRequest[],
  results: Array<{
    versionId: number
    videoPreviewUrl?: string
    videoPreviewUrls?: string[]
  }>
): void {
  for (let i = 0; i < results.length; i++) {
    const req = items[i]
    const res = results[i]
    if (!req || !res || res.versionId <= 0 || req.modelId <= 0) continue
    if (!res.videoPreviewUrl && !res.videoPreviewUrls?.length) continue
    inventory.upsertVersionVideoPreview({
      versionId: res.versionId,
      modelId: req.modelId,
      videoPreviewUrl: res.videoPreviewUrl,
      videoPreviewUrls: res.videoPreviewUrls
    })
  }
}

function persistResolvedImagePreviews(
  items: import('../shared/types').PreviewResolveRequest[],
  results: Array<{
    versionId: number
    previewUrl?: string
    previewUrls?: string[]
    videoPreviewUrl?: string
    videoPreviewUrls?: string[]
  }>
): void {
  for (let i = 0; i < results.length; i++) {
    const req = items[i]
    const res = results[i]
    if (!req || !res || res.versionId <= 0 || req.modelId <= 0) continue

    let imageUrl = normalizePreviewDisplayUrl(res.previewUrl ?? res.previewUrls?.[0] ?? '')
    if (!isDisplayablePreviewUrl(imageUrl)) {
      const video = res.videoPreviewUrl ?? res.videoPreviewUrls?.[0]
      imageUrl = video ? normalizePreviewDisplayUrl(video) : undefined
    }
    if (!isDisplayablePreviewUrl(imageUrl)) continue

    const previewUrls = (res.previewUrls?.length ? res.previewUrls : [imageUrl])
      .map((raw) => normalizePreviewDisplayUrl(raw))
      .filter((url): url is string => Boolean(url && isDisplayablePreviewUrl(url)))
    inventory.patchBrowseCardCachePreview(
      res.versionId,
      req.modelId,
      imageUrl,
      previewUrls.length ? previewUrls : [imageUrl],
      res.videoPreviewUrl,
      res.videoPreviewUrls
    )

    const deferred = inventory.getDeferredDownload(res.versionId)
    if (deferred) {
      inventory.upsertDeferredDownload({
        ...deferred,
        previewUrl: imageUrl,
        bumpAttempt: false
      })
      downloadQueue.patchItemPreviewUrl(res.versionId, imageUrl)
    }
  }
}

function mergeBrowseSampleModels(lists: WatchRuleTestModel[][]): WatchRuleTestModel[] {
  const byKey = new Map<string, WatchRuleTestModel>()
  for (const list of lists) {
    for (const m of list) {
      const key = browseModelDedupeKey(m)
      const prev = byKey.get(key)
      byKey.set(key, prev ? preferBrowseModel(prev, m) : m)
    }
  }
  return [...byKey.values()]
}

function emptyBrowseResult(enums: WatchRuleTestResult['enums']): WatchRuleTestResult {
  return buildWatchRuleTestResult([], { pageSize: 0, currentPage: 1, nextCursor: null }, enums)
}

function mergeWatchRuleBrowsePages(
  pages: Array<{ domain: CivitaiDomain; result: WatchRuleTestResult }>,
  enums: WatchRuleTestResult['enums']
): WatchRuleTestResult {
  if (!pages.length) return emptyBrowseResult(enums)
  if (pages.length === 1) {
    const { domain, result } = pages[0]
    const cursor = result.nextCursor ?? null
    return {
      ...result,
      domainCursors: { [domain]: cursor }
    }
  }

  const merged = mergeBrowseSampleModels(pages.map((p) => p.result.sampleModels))
  const domainCursors: Partial<Record<CivitaiDomain, string | null>> = {}
  let totalItems = 0
  let maxPage = 1
  let maxTotalPages = 1
  let searchApiTag: string | null | undefined = pages[0].result.searchApiTag

  for (const { domain, result } of pages) {
    domainCursors[domain] = result.nextCursor ?? null
    totalItems += result.totalItems ?? result.sampleModels.length
    maxPage = Math.max(maxPage, result.currentPage)
    maxTotalPages = Math.max(maxTotalPages, result.totalPages ?? 1)
    searchApiTag = result.searchApiTag ?? searchApiTag
  }

  const hasMore = Object.values(domainCursors).some(Boolean)
  const primary = pages[0].result

  return {
    ...primary,
    sampleModels: merged,
    tagsInResults: aggregateResultTags(merged),
    totalItems,
    totalPages: maxTotalPages,
    pageSize: merged.length,
    currentPage: maxPage,
    nextCursor: hasMore ? primary.nextCursor ?? 'both' : null,
    domainCursors,
    searchApiTag: searchApiTag ?? null,
    enums
  }
}

async function fetchWatchRuleTestPageSafe(
  domain: CivitaiDomain,
  rule: WatchRule,
  options: WatchRuleSearchOptions,
  enums: WatchRuleTestResult['enums']
): Promise<WatchRuleTestResult | null> {
  try {
    return await fetchWatchRuleTestPage(domain, rule, options, enums)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (rule.modelId && rule.modelId > 0 && msg.includes('404')) {
      return null
    }
    throw err
  }
}

async function finalizeBrowseSampleModels(
  items: import('../shared/types').CivitaiModel[],
  client: CivitaiClient,
  filter: ContentFilter
): Promise<WatchRuleTestModel[]> {
  const sampleModels = buildSampleModels(items, client, filter)
  return finalizeBrowseCards(sampleModels)
}

async function fetchWatchRuleTestPage(
  domain: CivitaiDomain,
  rule: WatchRule,
  options: WatchRuleSearchOptions,
  enums: WatchRuleTestResult['enums']
): Promise<WatchRuleTestResult> {
  const client = clientPool.forDomain(domain)
  const filter = ruleContentFilter(rule)
  const apiTag = options.apiTag
  const cursor = sanitizeCrawlCursor(options.cursor) ?? undefined
  const page = options.page ?? 1

  const emitProgress = (payload: import('../shared/types').CrawlProgressPayload) => {
    sendToRenderer(() => mainWindow, 'crawl:progress', payload)
  }

  if (rule.modelId && rule.modelId > 0) {
    const model = await client.getModel(rule.modelId, { pace: 'interactive' })
    const items = [model].filter((m) => matchesContentFilter(m.nsfw, filter))
    const sampleModels = await finalizeBrowseSampleModels(items, client, filter)
    return buildWatchRuleTestResult(
      sampleModels,
      {
        totalItems: 1,
        totalPages: 1,
        pageSize: 1,
        currentPage: 1,
        nextCursor: null,
        searchApiTag: null
      },
      enums
    )
  }

  const searchOpts = civitaiSearchParamsFromRule(rule)
  const keywords = parseRuleFilterTags(rule.query ?? '')
  const tagPrimary =
    apiTag || (!cursor && keywords.length > 0 ? apiTagSearchVariants(keywords[0])[0] : undefined)
  if (!cursor) {
    emitProgress({
      ruleId: rule.id,
      ruleName: rule.name,
      phase: 'fetching',
      pageNumber: page,
      domain
    })
  }
  const result = await client.searchModels({
    query: tagPrimary ? undefined : rule.query || undefined,
    types: rule.modelType,
    baseModels: rule.baseModels || undefined,
    tag: tagPrimary,
    limit: 100,
    page: cursor ? undefined : page,
    cursor,
    nsfw: apiNsfwParam(filter),
    earlyAccess: apiEarlyAccessParam(),
    sort: searchOpts.sort,
    period: searchOpts.period,
    username: searchOpts.username,
    checkpointType: searchOpts.checkpointType,
    pace: 'interactive'
  })

  let items = result.items.filter((m) => matchesContentFilter(m.nsfw, filter))
  items = await supplementRuleSearchWithTagVariants(client, rule, filter, items, {
    hasCursor: Boolean(cursor),
    pageNumber: page,
    domain,
    onProgress: emitProgress
  })
  items = items.filter((m) => matchesContentFilter(m.nsfw, filter))
  const sampleModels = await finalizeBrowseSampleModels(items, client, filter)

  return buildWatchRuleTestResult(
    sampleModels,
    {
      totalItems: result.metadata.totalItems,
      totalPages: result.metadata.totalPages,
      pageSize: result.metadata.pageSize ?? items.length,
      currentPage: result.metadata.currentPage ?? page,
      nextCursor: result.metadata.nextCursor ?? resolveSearchNextCursor(result.metadata),
      searchApiTag: apiTag ?? null
    },
    enums
  )
}

export function setMainWindow(win: BrowserWindow): void {
  mainWindow = win
  if (mainWindowChromeBoundId === win.id) return
  mainWindowChromeBoundId = win.id
  const notifyFullscreen = () => {
    if (win.isDestroyed()) return
    sendToRenderer(() => mainWindow, 'window:fullscreenChanged', win.isFullScreen())
  }
  win.on('enter-full-screen', notifyFullscreen)
  win.on('leave-full-screen', notifyFullscreen)
}

/** Real paths of the cache folders (a junction or a different spelling); failures are retried, never cached. */
const cacheFolderRealpaths = new Map<string, string>()
function cacheFolderRealpath(folder: string): string | null {
  const cached = cacheFolderRealpaths.get(folder)
  if (cached) return cached
  try {
    const real = realpathSync.native(folder)
    cacheFolderRealpaths.set(folder, real)
    return real
  } catch {
    return null
  }
}

/** A media:// hit on a preview cache file refreshes its LRU mtime (at most once a day; there is no video cache). */
function touchServedCacheFile(path: string, mtimeMs: number): void {
  if (!(Date.now() - mtimeMs > PREVIEW_CACHE_TOUCH_AFTER_MS)) return
  const configured = [previewCacheDirPath()]
  const folders = [...configured, ...configured.map(cacheFolderRealpath).filter((p): p is string => p !== null)]
  if (isInsideCacheFolder(path, folders)) void touchCacheFile(path, mtimeMs)
}

export function registerMediaProtocol(): void {
  const handler = createMediaRequestHandler({
    roots: getMediaAllowedRoots,
    isReachable: isOutputPathRootReachable,
    onServed: touchServedCacheFile
  })
  try {
    protocol.handle('media', async (request) => {
      try {
        return await handler(request)
      } catch {
        return new Response(null, { status: 500 })
      }
    })
  } catch (err) {
    console.warn('Media protocol already registered:', err)
  }
}

export function initIpc(): void {
  clearIpcHandlers()
  ipcMain.removeAllListeners('appearance:getBootstrapSync')
  ipcMain.on('appearance:getBootstrapSync', (event) => {
    event.returnValue = getAppearanceBootstrap()
  })
  scheduler?.stop()
  setRendererReady(false)
  schedulerStarted = false

  const settings = getSettings()
  clientPool = new CivitaiClientPool(settings.domain, settings.apiKey)
  downloadService?.setActivityListener(undefined)
  scheduler?.setStatusListener(undefined)
  keepAwake?.setActive('downloads', false)
  keepAwake?.setActive('harvest', false)
  downloadService = new DownloadService(clientPool, { userAgent: civitaiUserAgent() })
  configureDownloadLinkProbe({
    fetch: (input, init) => fetch(input, init),
    userAgent: civitaiUserAgent(),
    apiKey: () => getSettings().apiKey?.trim() ?? ''
  })
  keepAwake ??= createKeepAwake({
    blocker: powerSaveBlocker,
    isEnabled: () => getSettings().keepAwakeWhileRunning !== false
  })
  downloadService.setActivityListener((running) => keepAwake?.setActive('downloads', running > 0))
  let sched!: ScanScheduler
  downloadQueue = new DownloadQueue(downloadService, () => mainWindow, {
    log: (level, text, meta) =>
      sched?.log(level, text, undefined, { source: 'download', modelId: meta?.modelId, versionId: meta?.versionId }),
    onAllIdle: () => {
      sched?.setStatus('idle')
      // Top up toward AUTO_QUEUE_PIPELINE_CAP after the pump drains (debounced in maybeFill).
      sched?.maybeFillDownloadQueue()
    },
    onQueueMutated: () => {
      // Ban / dismiss / finish frees slots — refill up to the auto-queue cap (not only when empty).
      sched?.maybeFillDownloadQueue()
    },
    onDownloaded: (info) => {
      sched?.offerSiblingVersionsAfterDownload(info)
    },
    onNoticeState: () => desktopNotices.queueChanged()
  })
  scheduler = new ScanScheduler(clientPool, downloadQueue, () => mainWindow)
  scheduler.setStatusListener((status) => keepAwake?.setActive('harvest', status === 'scanning' || status === 'checking'))
  bindRendererWindow(() => mainWindow)
  sched = scheduler
  // restoreFromDisk / inventory hydrate run in startSession — not here (blocks UI).

  // Results with warnings, no-op saves run nothing, effects key-gated (SETTINGS_EFFECTS),
  // the Civitai profile refresh after the reply. Module state is read when an effect runs (initIpc re-creates it).
  const settingsSave = createSettingsSaveHandlers({
    resetStorageAlertGate,
    clearOutputPathReachCache,
    describeUnreachableOutputPath,
    notifyOutputStorageUnavailable,
    pauseDownloads: () => downloadQueue.pause('outputMissing'),
    broadcastSettings: (next) => sendToRenderer(() => mainWindow, 'settings:changed', next),
    applyLaunchAtLogin,
    refreshKeepAwake: () => keepAwake?.refresh(),
    refreshTrayTexts: () => desktopNotices.syncTrayTexts(),
    updateClientPool: (domain, apiKey) => clientPool.update(domain, apiKey),
    clearKeyAccessRefusals: () => downloadQueue.clearKeyAccessRefusals(),
    ensureSchedulerStarted: () => void ensureSchedulerStarted(),
    onSettingsChanged: () => scheduler.onSettingsChanged(),
    onTagPolicyChanged: (previous, next) => sched.onTagPolicyChanged(previous, next),
    refreshCivitaiProfile: () => checkApiKeyOnce({ apiKey: getSettings().apiKey, domain: clientPool.primaryDomain() }),
    checkApiKey: (apiKey) => checkApiKeyOnce({ apiKey, domain: clientPool.primaryDomain() }),
    applyCustomAssignmentDefaults: (rules) => inventory.applyCustomAssignmentDefaults(rules),
    onWatchRulesChanged: (previous, next) => scheduler.onWatchRulesChanged(previous, next)
  })

  const runForget = async (selection: import('../shared/model-actions').ForgetSelection, allowPermanentDelete?: boolean) => {
    const forgotten: { autoUpdateOff?: AutoUpdateTurnedOff } = {}
    const announceForgottenOff = (): void => announceAutoUpdateOff(forgotten.autoUpdateOff, 'forgotten',
      (text, modelId) => scheduler.log('info', text, undefined, { source: 'system', modelId }), () => mainWindow)
    let result: Awaited<ReturnType<typeof forgetSelection>>
    try {
      result = await forgetSelection(selection, { queue: downloadQueue, scheduler,
        onAutoUpdateOff: (off) => { forgotten.autoUpdateOff = off } }, { allowPermanentDelete: allowPermanentDelete === true })
    } catch (err) {
      // A step after the commit threw; the turn-off happened, so it is still announced.
      announceForgottenOff()
      throw err
    }
    if (needsPermanentDelete(result)) {
      scheduler.log('warn', activityMessage('forgetWaits', {
        count: result.permanentDeleteRequired.length,
        trashed: result.trashedFiles ? activityPart('forgetWaitsTrashed', { count: result.trashedFiles }) : ''
      }), undefined,
        { source: 'manual', modelId: selection.modelId, versionId: selection.versionId })
      return result
    }
    if (selection.versionId == null) {
      const favorites = getSettings().eaFavoriteModelIds ?? []
      if (favorites.includes(selection.modelId)) {
        saveSettings({ eaFavoriteModelIds: favorites.filter(id => id !== selection.modelId) })
        sendToRenderer(() => mainWindow, 'settings:changed', toPublicSettings(getSettings()))
      }
    }
    sendToRenderer(() => mainWindow, 'model:forgotten', result)
    emitMissingList(() => mainWindow)
    sendToRenderer(() => mainWindow, 'deferred:list', inventory.getAllDeferredDownloads())
    sendToRenderer(() => mainWindow, 'incomplete:list', inventory.getAllIncompleteModels())
    const fileParts = [
      ...(result.trashedFiles ? [activityPart('forgotTrashed', { count: result.trashedFiles })] : []),
      ...(result.deletedFiles ? [activityPart('forgotDeleted', { count: result.deletedFiles })] : [])
    ]
    const files = fileParts.length ? activityPart('forgotFiles', { files: activityJoin(fileParts, 'comma') }) : ''
    // The English stays exactly 'Forgot model #id' / 'Forgot version #v of model #m' (persistent-forget-v1 reads it).
    scheduler.log('info', selection.versionId == null
      ? activityMessage('forgotModel', { modelId: selection.modelId, files })
      : activityMessage('forgotVersion', { versionId: selection.versionId, modelId: selection.modelId, files }), undefined,
      { source: 'manual', modelId: selection.modelId, versionId: selection.versionId })
    // After the Forgot line, so Activity reads cause then effect; the renderer copy re-reads.
    announceForgottenOff()
    return result
  }

  const ctx: IpcContext = {
    get clientPool() {
      return clientPool
    },
    get downloadQueue() {
      return downloadQueue
    },
    get mainWindow() {
      return mainWindow
    },
    get scheduler() {
      return scheduler
    },
    emptyBrowseResult,
    ensureSchedulerStarted,
    fetchWatchRuleTestPageSafe,
    maintenanceJobs,
    maskOfflinePreviews,
    mergeWatchRuleBrowsePages,
    notifyOutputStorageUnavailable,
    onRendererReady,
    persistResolvedImagePreviews,
    persistResolvedVideoPreviews,
    resetStorageAlertGate,
    runForget,
    settingsSave,
    syncJobSummary
  }

  registerSettingsIpc(ctx)
  registerPreviewsIpc(ctx)
  registerWatchIpc(ctx)
  registerInventoryIpc(ctx)
  registerModelActionsIpc(ctx)
  registerLibraryEditsIpc(ctx)
  registerDownloadsIpc(ctx)
  registerScanBrowseIpc(ctx)
  registerAppWindowIpc(ctx)
  registerPendingIpc(ctx)
  registerDeferredIpc(ctx)
  registerIncompleteMissingIpc(ctx)
  registerShellDiagnosticsIpc(ctx)
  registerModelDetailIpc(ctx)

  // HASH_VERIFY_BATCH files per click from the saved cursor; the renderer cannot choose the size.
  ipcMain.handle('library:verifyHashes', async () => {
    if (!getSettings().apiKey) {
      throw new Error(ipcError('hashVerifyKeyRequired'))
    }
    return maintenanceJobs.run('hashVerify', async (job) => {
      const result = await verifyLibraryHashes(clientPool, {
        maxFiles: HASH_VERIFY_BATCH,
        afterVersionId: getMaintenanceState().hashVerify?.afterVersionId,
        signal: job.signal,
        onProgress: (p) => {
          sendToRenderer(() => mainWindow, 'library:hashProgress', p)
          job.progress(p)
        }
      })
      if (result.cursor) {
        const { afterVersionId, checked, total } = result.cursor
        saveMaintenanceState({ ...getMaintenanceState(), hashVerify: { afterVersionId, checked, total, updatedAt: new Date().toISOString() } })
      }
      const found = new Map(maintenanceMismatches.map((m) => [m.versionId, m]))
      for (const m of result.mismatches) found.set(m.versionId, { ...m })
      maintenanceMismatches = [...found.values()]
      return result
    })
  })

  ipcMain.handle('library:syncSlugs', async (_e, slugFormat?: unknown) => {
    const format = slugFormatOrSaved(slugFormat)
    const onProgress = createThrottledProgressEmitter(() => mainWindow, 'library:syncProgress', 300)
    return maintenanceJobs.run('rename', (job) =>
      syncLibrarySlugs(format, (p) => {
        onProgress(p)
        job.progress(p)
      }, job.signal)
    )
  })

  ipcMain.handle('maintenance:getState', () => maintenanceSnapshot())

  ipcMain.handle('maintenance:cancel', () => maintenanceJobs.cancel())

  // The dry run; it writes nothing (not even slugFormat).
  ipcMain.handle('maintenance:planRename', (_e, slugFormat?: unknown) => planLibrarySlugRename(slugFormatOrSaved(slugFormat)))

  // The counts the Sync confirm shows.
  ipcMain.handle('maintenance:syncPreview', (): LibrarySyncPreview => {
    const settings = getSettings()
    return {
      folders: collectLibraryScanRoots(settings.loraOutputFolder ?? '', settings.checkpointOutputFolder ?? '', getTagRules()).length,
      files: inventory.countVersions(),
      queuePaused: downloadQueue.isPaused()
    }
  })

  ipcMain.handle('maintenance:resetHashCursor', () => {
    if (maintenanceJobs.runningKind() !== 'hashVerify') {
      const { hashVerify: _drop, ...rest } = getMaintenanceState()
      saveMaintenanceState(rest)
      maintenanceMismatches = []
      broadcastMaintenance()
    }
    return maintenanceSnapshot()
  })

  // Only a mismatch found this session; a normal manual enqueue (a paused queue stays paused).
  ipcMain.handle('maintenance:redownloadMismatch', (_e, versionId: unknown): MismatchRequeueOutcome => {
    const id = typeof versionId === 'number' && Number.isInteger(versionId) ? versionId : 0
    const listed = maintenanceMismatches.find((m) => m.versionId === id)
    if (!listed) return { status: 'gone' }
    // Never while a Sync or Rename moves files; only the file that mismatched.
    if (maintenanceJobs.runningKind()) return { status: 'busy' }
    const outcome = requeueMismatchedFile(id, downloadQueue, { modelPath: listed.modelPath, actual: listed.actual })
    if (outcome.status === 'queued' || outcome.status === 'notQueuedKept' || outcome.status === 'gone') {
      maintenanceMismatches = maintenanceMismatches.filter((m) => m.versionId !== id)
      if (outcome.status !== 'gone') {
        scheduler.log('warn', activityMessage(outcome.status === 'queued' ? 'hashMismatchQueued' : 'hashMismatchNotQueued', { versionId: id }), undefined, { source: 'library' })
      }
      broadcastMaintenance()
    }
    return outcome
  })
}

async function onRendererReady(): Promise<void> {
  bindRendererWindow(() => mainWindow)
  // Drop anything queued while the Loading popup was up (incl. leftover harvest from a
  // renderer reload). startSession restores Browse from cache after the popup closes.
  setRendererReady(false)
  setRendererReady(true)
  // Harvest / scan start only after the Loading popup closes (app:startSession).
}

export function onRendererUnload(): void {
  setRendererReady(false)
}

export async function ensureSchedulerStarted(): Promise<void> {
  if (schedulerStarted || !scheduler) return
  // Do not start crawl/downloads while output drive is missing — keeps UI responsive.
  const reach = checkConfiguredOutputFoldersReachable()
  if (!reach.ok) {
    // Must notify here: startAfterLibraryReady() never runs if we skip scheduler.start().
    notifyOutputStorageUnavailable(reach.message)
    return
  }
  schedulerStarted = true
  await scheduler.start()
}

export function stopScheduler(): void {
  scheduler?.stop()
  // Stop the queue's own timers (60s auto-retry, 12s quick-retry, persist/progress) so they
  // do not keep firing in the background after the scheduler has already stopped.
  downloadQueue?.dispose()
}

export function recoverFromNetworkError(): void {
  scheduler?.recoverAfterNetworkError()
}

export function flushDownloadQueuePersist(): void {
  downloadQueue?.flushPersist()
}

/**
 * Sink for non-network unhandled errors/rejections. Network faults are already handled by
 * `recoverFromNetworkError`; we want genuine logic bugs to surface in the Activity log
 * (and the renderer's system stream) instead of vanishing into stderr.
 *
 * Safe to call before the scheduler is initialized — it just no-ops in that case.
 */
export function logUnhandledError(label: 'uncaughtException' | 'unhandledRejection', err: unknown): void {
  const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
  try {
    scheduler?.log('error', activityMessage('unhandledError', { label, error: msg }), undefined, { source: 'system' })
  } catch {
    /* scheduler not ready or logging failed — fall through to stderr */
  }
  // Always also stderr so a crash log / electron dev console still sees the full stack.
  console.error(`[${label}]`, err)
}
