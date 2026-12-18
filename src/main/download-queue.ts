import { randomUUID } from 'crypto'
import type { BrowserWindow } from 'electron'
import type {
  AccessAttemptRequest,
  AccessAttemptResult,
  AccessOutcomeEvent,
  AccessStopReason,
  ActivityEntry,
  ActivityLogMeta,
  DownloadProgress,
  DownloadQueueItem,
  DownloadQueueProgressDelta,
  DownloadQueueState,
  DownloadRequest,
  DownloadResult
} from '../shared/types'
import { formatBytes, getDefaultFolderForType, getModelPageUrl, modelMatchesAnyEnabledWatchRule, parseRuleFilterTags, isDisplayablePreviewUrl, normalizePreviewDisplayUrl } from '../shared/utils'
import { isDeferredVisibleInAwaitingTab } from '../shared/deferred-visibility'
import type { DeferredDownload, DeferredSource } from '../shared/types'
import { canWaitForDeferredUnlock, earlyAccessReason, isEarlyAccessActive } from '../shared/early-access'
import {
  classifyDownloadFailure,
  humanizeDownloadError,
  isInterruptedDownload,
  isRetryableDownloadError,
  isAwaitingAccessFailureKind,
  isInvalidModelFileFailure,
  isDiskFullFailure,
  isRateLimitedDownload,
  MISSING_UNAVAILABLE_DOWNLOAD_REASON,
  shouldAutoRetryDeferred
} from '../shared/download-errors'
import { formatWaitDuration } from '../shared/utils'
import {
  normalizeHiddenTags,
  pickBestMatchingFolderTag,
  queueItemBlockedByPolicyTags,
  effectiveSkipTags,
  resolveModelOutputFolder,
  resolveModelRoutingTag
} from '../shared/tag-routing'
import { pickNextQueuedItem } from '../shared/download-queue-order'
import { formatEarlyAccessReason } from '../shared/early-access'
import { downloadReason, downloadReasonFields, type DownloadReasonSource } from '../shared/download-reasons'
import { activityMessage, activityPart, activityReason, type ActivityMessage, type ActivityText } from '../shared/activity-message'
import { DownloadService } from './download-service'
import type { NoticeQueueView, QueuePauseCause } from './desktop-notices'

/** Set or clear a queue item's reason together with its verified code (never a stale code). */
function setItemReason(item: DownloadQueueItem, source: DownloadReasonSource | string | undefined): void {
  const fields = downloadReasonFields(source)
  item.reason = fields.reason
  item.reasonCode = fields.reasonCode
  item.reasonParams = fields.reasonParams
}

/** The frozen early access texts start with "— "; log lines add their own separator. */
function logReason(reason: string): string {
  return reason.replace(/^\s*—\s*/, '')
}

/**
 * The Activity line of a download outcome, its English text kept as it is: the first reason that is
 * not null / undefined is used ('' stays ''), else the fallback (`??`, not a truthiness test).
 */
export function downloadOutcomeLine(
  code: 'keptForRetry' | 'skipItem' | 'skippedItem' | 'failedItem',
  item: string,
  ...reasons: Array<string | null | undefined>
): ActivityText {
  const text = reasons.find((reason): reason is string => reason != null)
  const reason = (fallback: ActivityMessage, trim: boolean): ActivityMessage =>
    text == null ? fallback : activityReason(trim ? logReason(text) : text)
  switch (code) {
    case 'keptForRetry': return activityMessage(code, { item, reason: reason(activityReason('Awaiting access'), true) })
    case 'skipItem': return activityMessage(code, { item, reason: reason(activityPart('reasonSkipped'), false) })
    case 'skippedItem': return activityMessage(code, { item, reason: reason(activityPart('reasonSkipped'), true) })
    case 'failedItem': return activityMessage(code, { item, reason: reason(activityPart('reasonUnknownError'), false) })
  }
}

/** Max auto-queued models in the download strip pipeline (manual queue is unlimited). */
export const AUTO_QUEUE_PIPELINE_CAP = 10

// Runs per card on a full Harvest refill (Resume: thousands of cards x queue rows); a plain loop, no array per call.
function countAutoPipelineItems(items: DownloadQueueItem[]): number {
  let n = 0
  for (const i of items) {
    if ((i.status === 'queued' || i.status === 'downloading') && i.manual !== true) n++
  }
  return n
}

interface UnlockedDeferredResult {
  promoted: number
  /** LoRA / manual rows refused for now (pipeline cap): "waiting for download pipeline slot". */
  waitingSlots: number
  /** Unlocked Harvest Checkpoints; only the user's Download queues them. */
  needsRetry: number
}

/** Scheduler log line for one Early access unlock pass. */
export function earlyAccessUnlockedLogMessage(unlocked: number, result: UnlockedDeferredResult, cap: number): ActivityText {
  if (result.waitingSlots === 0 && result.needsRetry === 0) {
    return activityMessage('eaUnlockedQueued', { unlocked, promoted: result.promoted })
  }
  return activityMessage('eaUnlocked', {
    unlocked,
    promoted: result.promoted,
    waiting: result.waitingSlots > 0 ? activityPart('eaUnlockedWaiting', { count: result.waitingSlots, cap }) : '',
    retry: result.needsRetry > 0 ? activityPart('eaUnlockedRetry', { count: result.needsRetry }) : ''
  })
}

/** Same rule as enqueue — Checkpoints are never auto-queued from Harvest. */
function isHarvestCheckpoint(modelType: string | undefined, manual: boolean | undefined): boolean {
  return manual !== true && (modelType ?? '').toUpperCase() === 'CHECKPOINT'
}

/** The Early access tab filter (watch rules + favourites), read once per loop. */
type AwaitingFilter = {
  rules: ReturnType<typeof getWatchRules>
  favorites: Parameters<typeof isDeferredVisibleInAwaitingTab>[2]
}

/** Same rule as enqueue — in Manual queue mode an awaiting-access row the user never picked waits for a click. */
function isManualModeUnpicked(failureKind: string | undefined, manual: boolean | undefined, manualQueueMode?: boolean): boolean {
  return manual !== true && isAwaitingAccessFailureKind(failureKind) &&
    (manualQueueMode ?? getSettings().manualQueueMode) === true
}
import * as inventory from './inventory'
import { QueuePersistTimer, queueStateForDisk } from './download-queue-persist'
import { clearMissingModel, disposeNotFoundFailure, reopenMissingModel } from './missing-models'
import { getSettings, getTagRules, getTagPolicyOptions, getWatchRules, shouldCrawlAutoDownload } from './settings-store'
import { sendToRenderer } from './window-notify'
import { announceAutoUpdateOff } from './auto-update-off'
import { repairBrokenInventoryPaths } from './library-sync'
import { checkConfiguredOutputFoldersReachable } from './output-paths'

interface EnqueueMeta {
  modelName?: string
  versionName?: string
  previewUrl?: string
  routingTag?: string
  modelType?: string
  baseModel?: string
  author?: string
  civitaiTags?: string[]
  fileSizeBytes?: number
  nsfw?: boolean
  nsfwLevel?: number
  manual?: boolean
  /** Start this manual row immediately, even when the queue is paused. */
  startNow?: boolean
}

/** A line is activityMessage(code, vars), never a bare string. */
type ActivityLogger = (
  level: ActivityEntry['level'],
  text: ActivityText,
  meta?: ActivityLogMeta
) => void

interface DownloadQueueOptions {
  log?: ActivityLogger
  onAllIdle?: () => void
  /** Fired after dismiss/cancel and similar — use to top up queue from browse crawl. */
  onQueueMutated?: () => void
  /** Fired after a version is fully saved to the library. */
  onDownloaded?: (info: {
    modelId: number
    versionId: number
    sourceDomain?: import('../shared/types').CivitaiDomain
  }) => void
  /** Clock of the access-attempt throttle (tests). Default Date.now. */
  now?: () => number
  /** A pause, a resume, a finished row or an idle check; the desktop notices read noticeView(). */
  onNoticeState?: () => void
}

/** At most one access attempt per version in this window (from the start of the attempt). */
const ACCESS_ATTEMPT_THROTTLE_MS = 30_000
/** Waiting access attempts at one time (no request storm against one account). */
const ACCESS_ATTEMPT_MAX_WAITING = 3
/** Queue-wide wait after a 429, by consecutive strike (1, 2, 3 and more). */
const RATE_LIMIT_WAITS_MS = [10 * 60_000, 20 * 60_000, 30 * 60_000] as const
/** A 429 this soon after the previous wait ended is the next strike; later it is strike 1 again. */
const RATE_LIMIT_STRIKE_WINDOW_MS = 30 * 60_000

type AccessTerminal = Omit<AccessOutcomeEvent, 'versionId' | 'itemId'>

export class DownloadQueue {
  private items: DownloadQueueItem[] = []
  private sessionDownloadedVersionIds = new Set<number>()
  private active = 0
  private paused = true
  /** Why the queue paused itself (memory only); null = not paused, or paused by the user / a setting. */
  private pauseCause: QueuePauseCause | null = null
  /**
   * Versions (or rows without one) of this session whose latest run ended in `failed`; a later download of the
   * version removes it (counted once, not per retry).
   */
  private sessionFailedKeys = new Set<string | number>()
  private onNoticeState?: () => void
  private downloadService: DownloadService
  private getWindow: () => BrowserWindow | null
  private log?: ActivityLogger
  private onAllIdle?: () => void
  private onQueueMutated?: () => void
  private onDownloaded?: DownloadQueueOptions['onDownloaded']
  private persistTimer = new QueuePersistTimer(() => inventory.saveDownloadQueueState(this.stateForDisk()))
  /** Nothing is saved before restoreFromDisk; a quit during Loading would otherwise delete every stored row. */
  private restored = false
  private skippedPersistLogged = false
  private quickRetryTimer: ReturnType<typeof setTimeout> | null = null
  private retryIntervalId: ReturnType<typeof setInterval> | null = null
  private runningIds = new Set<string>()
  private progressBroadcastTimer: ReturnType<typeof setTimeout> | null = null
  /** Rows with byte progress the renderer has not seen in a full state or delta yet. */
  private progressDirtyIds = new Set<string>()
  /** A transfer changed row metadata the delta does not carry; the next throttled send is a full state. */
  private progressNeedsFullState = false
  /** Runs for QUEUE_SEND_MIN_MS after each full state; a change in that time waits for it (queueSendPending). */
  private queueSendTimer: ReturnType<typeof setTimeout> | null = null
  private queueSendPending = false
  private static readonly QUEUE_SEND_MIN_MS = 1_000
  private lastQueueMaintainAt = 0
  private static readonly QUEUE_MAINTAIN_MIN_MS = 5_000
  /** Auto-queue cooldown after a version finishes/fails — stops same IDs cycling. */
  private autoQueueCooldownUntil = new Map<number, number>()
  private static readonly AUTO_QUEUE_COOLDOWN_MS = 30 * 60_000
  private storageBlockedLogged = false
  private diskFullLogged = false
  private now: () => number
  /** Start time of the last access attempt per version (not persisted). */
  private accessAttemptAt = new Map<number, number>()
  /** Items whose current run is in access mode. */
  private accessRunIds = new Set<string>()
  /** Versions the download route refused with 403 Early Access this session, until that deadline. */
  private accessRefusedUntil = new Map<number, number>()
  /** The subset refused with 401/403 other (key or account); a changed API key lifts these. */
  private keyRefusedVersionIds = new Set<number>()
  /**
   * Access attempts waiting for a free slot, by item id (memory only). `snapshot` is the item as it was
   * before the click (restored on disarm and written to disk instead); null when the click created it.
   */
  private accessArmed = new Map<string, { versionId: number; armedAt: number; snapshot: DownloadQueueItem | null }>()
  /** Access runs that have not sent their terminal `download:accessOutcome` yet (exactly one). */
  private accessRunOpen = new Set<string>()
  /** Nothing new starts before this time (memory only: the limit is the account's, not an item's). */
  private rateLimitUntil = 0
  private rateLimitWaitMs = 0
  private rateLimitStrikes = 0
  /** When the last wait ended or was cleared (strike window, strike reset). */
  private rateLimitEndedAt = 0
  private rateLimitTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    downloadService: DownloadService,
    getWindow: () => BrowserWindow | null,
    options: DownloadQueueOptions = {}
  ) {
    this.downloadService = downloadService
    this.getWindow = getWindow
    this.log = options.log
    this.onAllIdle = options.onAllIdle
    this.onQueueMutated = options.onQueueMutated
    this.onDownloaded = options.onDownloaded
    this.onNoticeState = options.onNoticeState
    this.now = options.now ?? (() => Date.now())
    // Failed-row retries only — early-access/deferred is handled by peek / early-access watcher.
    this.retryIntervalId = setInterval(() => this.tickAutoRetries(), 60_000)
  }

  getItems(): DownloadQueueItem[] {
    return [...this.items]
  }

  private deferredSourceForItem(item: DownloadQueueItem): DeferredSource {
    if (item.manual) return 'manual'
    return 'download'
  }

  private awaitingFilter(): AwaitingFilter {
    return { rules: getWatchRules(), favorites: getSettings().eaFavoriteModelIds ?? [] }
  }

  /** A loop passes `filter` read once (awaitingFilter) instead of two deep copies per row. */
  private shouldKeepAwaitingDeferred(
    entry: DeferredDownload,
    filter: AwaitingFilter = this.awaitingFilter()
  ): boolean {
    return isDeferredVisibleInAwaitingTab(entry, filter.rules, filter.favorites)
  }

  /** EA tab hides non-matching harvest rows in UI; keep DB rows for enrich/reconcile. */
  purgeStaleAwaitingDeferred(): number {
    return 0
  }

  /** Re-add EA models from Browse cache that match rules but are missing from deferred. */
  reconcileEarlyAccessFromBrowseCache(): number {
    const rules = getWatchRules()
    const settings = getSettings()
    const favorites = settings.eaFavoriteModelIds ?? []
    const tagRules = getTagRules()
    let added = 0
    const inQueue = new Set(
      this.items
        .filter((i) => i.status === 'queued' || i.status === 'downloading' || i.status === 'deferred')
        .map((i) => i.versionId)
    )
    for (const card of inventory.getBrowseCardCacheEarlyAccessCandidates()) {
      if ((!card.isEarlyAccess && !isEarlyAccessActive(card.earlyAccessEndsAt)) || card.versionId <= 0 || card.id <= 0) continue
      if (inventory.hasVersion(card.versionId)) continue
      if (inQueue.has(card.versionId)) continue
      const existing = inventory.getDeferredDownload(card.versionId)
      if (existing) {
        if (!isDisplayablePreviewUrl(existing.previewUrl)) {
          const raw =
            card.previewUrl ??
            card.previewUrls?.[0] ??
            card.videoPreviewUrl ??
            card.videoPreviewUrls?.[0]
          const previewUrl = raw ? normalizePreviewDisplayUrl(raw) : undefined
          if (isDisplayablePreviewUrl(previewUrl)) {
            inventory.upsertDeferredDownload({
              ...existing,
              previewUrl,
              bumpAttempt: false
            })
          }
        }
        continue
      }
      if (card.isBanned || inventory.isModelDownloadBlocked(card.id)) continue

      const stub: DeferredDownload = {
        modelId: card.id,
        versionId: card.versionId,
        modelName: card.name,
        versionName: card.versionName,
        modelType: card.type,
        baseModel: card.baseModel,
        civitaiTags: card.tags,
        routingTag: '',
        outputFolder: '',
        reason: '',
        failureKind: 'early_access',
        deferredAt: new Date().toISOString(),
        lastAttemptAt: new Date().toISOString(),
        attemptCount: 0,
        earlyAccessEndsAt: card.earlyAccessEndsAt,
        deferredSource: 'harvest'
      }
      if (!isDeferredVisibleInAwaitingTab(stub, rules, favorites)) {
        continue
      }

      const { routingTag } = resolveModelRoutingTag(
        card.tags ?? [],
        '',
        tagRules,
        card.baseModel
      )
      if (
        this.deferEarlyAccess({
          modelId: card.id,
          versionId: card.versionId,
          modelName: card.name,
          versionName: card.versionName,
          modelType: card.type,
          routingTag,
          previewUrl: normalizePreviewDisplayUrl(
            card.previewUrl ?? card.previewUrls?.[0] ?? card.videoPreviewUrl ?? card.videoPreviewUrls?.[0] ?? ''
          ) ?? card.previewUrl ?? card.previewUrls?.[0],
          reason: formatEarlyAccessReason(card.earlyAccessEndsAt),
          earlyAccessEndsAt: card.earlyAccessEndsAt,
          civitaiTags: card.tags,
          downloadCount: card.downloadCount,
          thumbsUpCount: card.thumbsUpCount,
          baseModel: card.baseModel
        })
      ) {
        added++
      }
    }
    return added
  }


  isPaused(): boolean {
    return this.paused
  }

  hasActiveItem(versionId: number): boolean {
    return this.items.some(
      (i) =>
        i.versionId === versionId &&
        (i.status === 'queued' ||
          i.status === 'downloading' ||
          i.status === 'deferred' ||
          i.status === 'failed')
    )
  }

  private noteAutoQueueCooldown(versionId: number): void {
    if (!versionId) return
    this.autoQueueCooldownUntil.set(versionId, Date.now() + DownloadQueue.AUTO_QUEUE_COOLDOWN_MS)
  }

  private isAutoQueueCoolingDown(versionId: number): boolean {
    const until = this.autoQueueCooldownUntil.get(versionId)
    if (!until) return false
    if (Date.now() >= until) {
      this.autoQueueCooldownUntil.delete(versionId)
      return false
    }
    return true
  }

  getState(): DownloadQueueState {
    const items = this.accessArmed.size
      ? this.items.map((item) => (this.accessArmed.has(item.id) ? { ...item, accessWaiting: true } : item))
      : this.getItems()
    const state: DownloadQueueState = { items, paused: this.paused, sessionDownloadCount: this.sessionDownloadedVersionIds.size }
    if (this.isRateLimited()) state.rateLimitedUntil = this.rateLimitUntil
    return state
  }

  /**
   * Both output folders are set, so an unreachable one is a drive or folder that went away (a desktop notice);
   * an empty folder is setup the user has not done yet (no notice), as `checkConfiguredOutputFoldersReachable` reads it.
   */
  private outputFoldersSet(): boolean {
    const settings = getSettings()
    return Boolean(settings.loraOutputFolder?.trim() && settings.checkpointOutputFolder?.trim())
  }

  /** What the desktop notices read (memory only; not sent to the renderer). */
  noticeView(): NoticeQueueView {
    return {
      paused: this.paused,
      pauseCause: this.paused ? this.pauseCause : null,
      busy: this.items.some((i) => i.status === 'queued' || i.status === 'downloading'),
      downloaded: this.sessionDownloadedVersionIds.size,
      failed: this.sessionFailedKeys.size
    }
  }

  /**
   * True while the queue-wide wait after a 429 runs. Expires lazily by the queue clock, and a
   * clock that jumps back never makes the wait longer than its own length.
   */
  private isRateLimited(): boolean {
    if (!this.rateLimitUntil) return false
    const now = this.now()
    if (now >= this.rateLimitUntil) {
      this.rateLimitEndedAt = this.rateLimitUntil
      this.rateLimitUntil = 0
      this.log?.('info', activityMessage('rateLimitOver'))
      return false
    }
    if (this.rateLimitUntil - now > this.rateLimitWaitMs) this.rateLimitUntil = now + this.rateLimitWaitMs
    return true
  }

  /** A 429 from any run makes the whole queue wait. Running transfers continue. */
  private noteRateLimited(): void {
    // A late 429 from a transfer that was already running neither extends the wait nor counts (no stacking).
    if (this.isRateLimited()) return
    const now = this.now()
    const consecutive = this.rateLimitStrikes > 0 && now - this.rateLimitEndedAt <= RATE_LIMIT_STRIKE_WINDOW_MS
    this.rateLimitStrikes = consecutive ? this.rateLimitStrikes + 1 : 1
    this.rateLimitWaitMs = RATE_LIMIT_WAITS_MS[Math.min(this.rateLimitStrikes, RATE_LIMIT_WAITS_MS.length) - 1]
    this.rateLimitUntil = now + this.rateLimitWaitMs
    this.armRateLimitTimer()
    // The limit is the account's: nothing waiting is sent after it.
    this.disarmAllAccess('limited')
    this.log?.('warn', activityMessage('rateLimitWait', { minutes: this.rateLimitWaitMs / 60_000 }))
    // The renderer learns of the wait before any `limited` outcome, also when the item already left.
    this.sendQueueStateNow()
  }

  private armRateLimitTimer(): void {
    if (this.rateLimitTimer) clearTimeout(this.rateLimitTimer)
    this.rateLimitTimer = setTimeout(() => {
      this.rateLimitTimer = null
      // A timer may fire early by the queue clock: wait for the rest.
      if (this.isRateLimited()) {
        this.armRateLimitTimer()
        return
      }
      this.broadcast()
      void this.pump()
    }, Math.max(1_000, this.rateLimitUntil - this.now()))
  }

  /**
   * Banner `Try now`: the user's one click ends the wait now. Strikes stay, so another 429 waits longer.
   */
  clearRateLimit(): DownloadQueueState {
    if (this.isRateLimited()) {
      this.rateLimitUntil = 0
      this.rateLimitEndedAt = this.now()
      if (this.rateLimitTimer) {
        clearTimeout(this.rateLimitTimer)
        this.rateLimitTimer = null
      }
      this.log?.('info', activityMessage('rateLimitTryNow'))
      this.broadcast()
      void this.pump()
    }
    return this.getState()
  }

  /** Restore queue from disk after restart; interrupted downloads go back to queued. */
  restoreFromDisk(): void {
    // Do NOT call repairBrokenInventoryPaths() here — it existsSync-walks every library
    // row and freezes the main process for tens of seconds (Windows “Not Responding”).
    // Path repair belongs to Settings → Sync library from disk.

    const saved = inventory.loadDownloadQueueState()
    this.restored = true
    this.accessArmed.clear()
    if (saved) {
      this.paused = saved.paused
      this.items = saved.items
    }
    this.active = 0
    const removedMissing = this.purgeUnavailableMissingRows()

    // Persist old invalid-file failures before the automatic session rows are purged.
    for (const item of [...this.items]) {
      if (item.status === 'failed' && isInvalidModelFileFailure(item.reason ?? '')) {
        this.moveInvalidFileToIncomplete(item, item.reason!)
      }
    }

    const purgedSession = this.purgeBrowseSessionOnStartup()
    if (purgedSession > 0) {
      this.log?.('info', activityMessage('clearedSession', { count: purgedSession }))
    }
    const purgedCkpt = this.purgeAutoQueuedCheckpoints()
    if (purgedCkpt > 0) {
      this.log?.('info', activityMessage('clearedCheckpoint', { count: purgedCkpt }))
    }

    let resumed = 0
    for (const item of this.items) {
      item.downloadReady = false
      item.downloadedFromNetwork = false
      item.accessGrantedAt = undefined
      if (item.status !== 'downloading') continue
      item.status = 'queued'
      item.accessChecked = false
      item.interruptedResume = true
      item.bytesReceived = 0
      item.totalBytes = 0
      item.phase = 'model'
      item.speedBps = 0
      item.startedAt = undefined
      item.connections = undefined
      item.transferMode = undefined
      item.completedAt = undefined
      resumed++
    }

    if (resumed > 0) {
      // Auto-download / night harvest must resume immediately. Manual Start only when
      // crawl auto-download is off (user intentionally paused the pump).
      if (!shouldCrawlAutoDownload()) {
        this.paused = true
      }
    }

    let normalizedInterrupted = 0
    for (const item of this.items) {
      if (item.versionId) {
        const d = inventory.getDeferredDownload(item.versionId)
        if (d?.failureKind === 'interrupted') {
          inventory.removeDeferredDownload(item.versionId)
        }
      }
      if (item.status === 'deferred' && item.failureKind === 'interrupted') {
        if (
          item.versionId &&
          item.manual !== true &&
          inventory.isVersionAutoDownloadBlocked(item.versionId)
        ) {
          continue
        }
        item.status = 'queued'
        item.accessChecked = false
        setItemReason(item, undefined)
        item.failureKind = undefined
        item.completedAt = undefined
        item.bytesReceived = 0
        item.totalBytes = 0
        item.phase = 'model'
        item.speedBps = 0
        normalizedInterrupted++
        continue
      }
      if (item.status === 'queued') {
        item.accessChecked = false
        item.failureKind = undefined
        if (item.reason && !item.manual) setItemReason(item, undefined)
      }
    }

    // Do not auto-requeue "already exists" failures — that caused instant
    // fail→refill thrash when adopt could not claim the on-disk file.

    this.reconcileOwnedInQueue()
    this.pruneFailedNowOwned()
    const reclassified = this.reclassifyStuckFailures()
    this.mergeDeferredIntoQueue()
    this.purgeExcludedVersionsFromQueue()

    const purged = this.purgeHiddenTags()
    if (purged > 0) {
      this.log?.('info', activityMessage('removedBlockedTags', { count: purged }))
    }

    const purgedRules = this.purgeNonMatchingWatchRules()
    if (purgedRules > 0) {
      this.log?.('info', activityMessage('removedNoRule', { count: purgedRules }))
    }

    if (resumed > 0) {
      if (this.paused) {
        this.log?.('info', activityMessage('restoredInterruptedStart', { count: resumed }))
      } else {
        this.log?.('info', activityMessage('restoredInterruptedAuto', { count: resumed }))
      }
      this.flushPersist()
    }
    if (normalizedInterrupted > 0) {
      this.log?.('info', activityMessage('requeuedStale', { count: normalizedInterrupted }))
      this.flushPersist()
    }
    if (reclassified > 0) {
      this.log?.('info', activityMessage('movedStuck', { count: reclassified }))
    }
    if (reclassified > 0 || removedMissing) this.flushPersist()

    if (saved || this.items.length > 0) {
      this.broadcast()
      if (!this.paused && this.items.some((i) => i.status === 'queued')) {
        void this.pump()
      }
    }
  }

  flushPersist(): void {
    if (this.persistAllowed()) this.persistTimer.flush()
  }

  private persistAllowed(): boolean {
    if (this.restored) return true
    if (!this.skippedPersistLogged && this.log) {
      this.skippedPersistLogged = true
      this.log('warn', activityMessage('queueNotSaved'))
    }
    return false
  }

  private stateForDisk(): DownloadQueueState {
    return queueStateForDisk(this.items, this.accessArmed, this.paused, this.sessionDownloadedVersionIds.size)
  }

  /** Drop queue rows for versions already in library (e.g. after inventory refresh). */
  syncWithInventory(options?: { repairPaths?: boolean }): void {
    // Full disk path repair is O(library) existsSync — only when caller opts in
    // (Settings → Sync library). Never on getQueue / reconcile / startup.
    if (options?.repairPaths === true) {
      repairBrokenInventoryPaths().catch((err: unknown) => {
        const text = activityMessage('pathRepairFailed', { error: err instanceof Error ? err.message : String(err) })
        if (this.log) this.log('warn', text)
        else console.warn(`[download-queue] ${text.message}`)
      })
    }
    let changed = this.reconcileOwnedInQueue()
    if (this.purgeUnavailableMissingRows()) changed = true
    if (this.pruneFailedNowOwned()) changed = true
    if (this.reclassifyStuckFailures() > 0) changed = true
    if (changed) {
      this.pruneQueue()
      this.schedulePersist()
      this.sendQueueState()
      this.checkIdle()
      if (!this.paused) void this.pump()
    }
  }

  start(): void {
    const reach = checkConfiguredOutputFoldersReachable()
    if (!reach.ok) {
      this.paused = true
      if (this.outputFoldersSet()) this.pauseCause = 'outputMissing'
      this.log?.('error', activityMessage('reason', { text: reach.message }))
      this.broadcast()
      this.onNoticeState?.()
      return
    }
    this.storageBlockedLogged = false
    const wasPaused = this.paused
    this.paused = false
    this.pauseCause = null
    const reclassified = this.reclassifyStuckFailures()
    if (reclassified > 0) {
      this.log?.('info', activityMessage('movedStuck', { count: reclassified }))
      this.schedulePersist()
    }
    if (wasPaused || reclassified > 0) this.broadcast()
    this.onNoticeState?.()
    void this.pump()
  }

  isBusy(): boolean {
    return this.items.some((i) => i.status === 'queued' || i.status === 'downloading')
  }

  /** Harvest rows (queued + downloading) have reached AUTO_QUEUE_PIPELINE_CAP; enqueue refuses more. */
  autoPipelineFull(): boolean {
    return countAutoPipelineItems(this.items) >= AUTO_QUEUE_PIPELINE_CAP
  }

  waitUntilIdle(pollMs = 500, maxMs = 24 * 60 * 60 * 1000, signal?: AbortSignal): Promise<void> {
    // Already idle — resolve immediately.
    if (!this.isBusy()) return Promise.resolve()
    // Already aborted — caller doesn't care; resolve so the awaiting code can hit its own stop flag.
    if (signal?.aborted) return Promise.resolve()
    return new Promise<void>((resolve, reject) => {
      const start = Date.now()
      let settled = false
      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        clearInterval(timer)
        signal?.removeEventListener('abort', onAbort)
        fn()
      }
      const timer = setInterval(() => {
        if (!this.isBusy()) {
          finish(() => resolve())
        } else if (Date.now() - start > maxMs) {
          finish(() => reject(new Error('Download queue idle timeout')))
        }
      }, pollMs)
      const onAbort = () => finish(() => resolve())
      // Fire between polls — without this we'd wait up to `pollMs` after abort before noticing.
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  /** Move deferred items back to queued (session queue + persisted list). */
  requeueDeferred(options: { manual?: boolean } = {}): number {
    const manual = options.manual === true
    const hasApiKey = Boolean(getSettings().apiKey?.trim())
    let count = 0
    const now = new Date().toISOString()

    const deferredByVersion = new Map(inventory.getAllDeferredDownloads().map(row => [row.versionId, row]))
    const canRetry = (item: DownloadQueueItem): boolean => {
      if (inventory.isForgotten(item.modelId, item.versionId)) return false
      if (manual) return true
      const d = deferredByVersion.get(item.versionId)
      if (!d) return !isAwaitingAccessFailureKind(item.failureKind)
      return shouldAutoRetryDeferred(d, hasApiKey)
    }

    const settings = getSettings()
    const pausedTags = settings.hiddenTags ?? []
    const bannedTags = settings.bannedTags ?? []
    const policyOpts = getTagPolicyOptions()
    const atAutoCap = () =>
      !manual && countAutoPipelineItems(this.items) >= AUTO_QUEUE_PIPELINE_CAP
    // The Early access filter is read once for both loops, when a row first needs it.
    let awaiting: AwaitingFilter | null = null
    const keepAwaiting = (row: DeferredDownload): boolean =>
      this.shouldKeepAwaitingDeferred(row, awaiting ??= this.awaitingFilter())
    const manualQueueMode = settings.manualQueueMode === true

    for (const item of this.items) {
      if (item.status !== 'deferred') continue
      if (atAutoCap()) break
      if (
        !item.manual &&
        !manual &&
        !inventory.isTagSkipAllowed(item.modelId) &&
        queueItemBlockedByPolicyTags(item, pausedTags, bannedTags, policyOpts)
      ) {
        // Awaiting-access stays on EA; do not delete for pause alone.
        if (isAwaitingAccessFailureKind(item.failureKind)) continue
        this.items = this.items.filter((i) => i.id !== item.id)
        inventory.removeDeferredDownload(item.versionId)
        continue
      }
      if (inventory.isModelDownloadBlocked(item.modelId)) {
        this.items = this.items.filter((i) => i.id !== item.id)
        inventory.removeDeferredDownload(item.versionId)
        continue
      }
      if (
        !manual &&
        item.versionId &&
        inventory.isVersionAutoDownloadBlocked(item.versionId)
      ) {
        this.items = this.items.filter((i) => i.id !== item.id)
        inventory.removeDeferredDownload(item.versionId)
        continue
      }
      if (inventory.isMissingUnavailable(item.modelId)) {
        continue
      }
      if (inventory.hasVersion(item.versionId)) {
        item.status = 'skipped'
        setItemReason(item, downloadReason('alreadyDownloaded'))
        item.completedAt = now
        inventory.removeDeferredDownload(item.versionId)
        continue
      }
      if (!canRetry(item)) continue
      const deferredRow = deferredByVersion.get(item.versionId)
      if (!manual && isHarvestCheckpoint(item.modelType, item.manual || deferredRow?.deferredSource === 'manual')) continue
      if (
        !manual &&
        isManualModeUnpicked(deferredRow?.failureKind ?? item.failureKind, item.manual || deferredRow?.deferredSource === 'manual',
          manualQueueMode)
      ) {
        continue
      }
      // Interrupted stalls stay on the download strip — not the EA awaiting tab filter.
      if (
        !manual &&
        deferredRow &&
        deferredRow.failureKind !== 'interrupted' &&
        !keepAwaiting(deferredRow)
      ) {
        continue
      }
      const previewUrl =
        inventory.backfillDeferredPreviewForVersion(item.versionId) ??
        deferredRow?.previewUrl ??
        item.previewUrl
      inventory.removeDeferredDownload(item.versionId)
      deferredByVersion.delete(item.versionId)
      item.status = 'queued'
      item.accessChecked = false
      item.downloadReady = false
      setItemReason(item, undefined)
      item.failureKind = undefined
      item.previewUrl = previewUrl
      item.bytesReceived = 0
      item.totalBytes = 0
      item.phase = 'model'
      item.completedAt = undefined
      count++
    }

    for (const d of deferredByVersion.values()) {
      if (inventory.isForgotten(d.modelId, d.versionId)) continue
      if (atAutoCap()) break
      if (
        !manual && d.deferredSource !== 'manual' &&
        !inventory.isTagSkipAllowed(d.modelId) &&
        queueItemBlockedByPolicyTags(
          { civitaiTags: d.civitaiTags ?? [], routingTag: d.routingTag },
          pausedTags,
          bannedTags,
          policyOpts
        )
      ) {
        if (isAwaitingAccessFailureKind(d.failureKind)) continue
        inventory.removeDeferredDownload(d.versionId)
        continue
      }
      if (inventory.isModelDownloadBlocked(d.modelId)) {
        inventory.removeDeferredDownload(d.versionId)
        continue
      }
      if (!manual && inventory.isVersionAutoDownloadBlocked(d.versionId)) {
        inventory.removeDeferredDownload(d.versionId)
        continue
      }
      if (inventory.isMissingUnavailable(d.modelId)) continue
      if (inventory.hasVersion(d.versionId)) {
        inventory.removeDeferredDownload(d.versionId)
        continue
      }
      if (!manual && !shouldAutoRetryDeferred(d, hasApiKey)) continue
      if (!manual && isHarvestCheckpoint(d.modelType, d.deferredSource === 'manual')) continue
      if (!manual && isManualModeUnpicked(d.failureKind, d.deferredSource === 'manual', manualQueueMode)) continue
      if (!manual && d.failureKind !== 'interrupted' && !keepAwaiting(d)) continue
      const active = this.items.find(
        (i) =>
          i.versionId === d.versionId &&
          (i.status === 'queued' || i.status === 'downloading' || i.status === 'deferred')
      )
      if (active) continue

      const previewUrl =
        inventory.backfillDeferredPreviewForVersion(d.versionId) ?? d.previewUrl
      inventory.removeDeferredDownload(d.versionId)
      const id = randomUUID()
      this.items.push({
        id,
        modelId: d.modelId,
        versionId: d.versionId,
        modelName: d.modelName,
        slug: '',
        previewUrl,
        routingTag: d.routingTag,
        modelType: d.modelType,
        manual: manual || d.deferredSource === 'manual',
        status: 'queued',
        accessChecked: false,
        bytesReceived: 0,
        totalBytes: 0,
        phase: 'model',
        speedBps: 0,
        queuedAt: new Date().toISOString(),
        outputFolder: d.outputFolder
      })
      count++
    }

    if (count) {
      this.broadcast()
      this.emitDeferred()
      if (!this.paused) void this.pump()
    }
    return count
  }

  /**
   * Promote one deferred row into the auto-queue pipeline.
   * Respects AUTO_QUEUE_PIPELINE_CAP unless `force` (manual Retry).
   */
  requeueDeferredVersion(versionId: number, options?: { force?: boolean }): boolean {
    if (inventory.isVersionForgotten(versionId)) return false
    const force = options?.force === true
    if (!force && inventory.isVersionAutoDownloadBlocked(versionId)) {
      inventory.removeDeferredDownload(versionId)
      this.items = this.items.filter(
        (i) =>
          i.versionId !== versionId ||
          (i.status !== 'queued' && i.status !== 'downloading' && i.status !== 'deferred')
      )
      return false
    }
    const stored = inventory.getDeferredDownload(versionId)
    if (stored && (inventory.isForgotten(stored.modelId, versionId) ||
      inventory.isMissingUnavailable(stored.modelId))) return false
    if (!force && isEarlyAccessActive(stored?.earlyAccessEndsAt)) return false
    if (!force && stored && isAwaitingAccessFailureKind(stored.failureKind) &&
      !shouldAutoRetryDeferred(stored, Boolean(getSettings().apiKey))) return false
    if (!force && countAutoPipelineItems(this.items) >= AUTO_QUEUE_PIPELINE_CAP) {
      return false
    }

    const item = this.items.find((i) => i.versionId === versionId && i.status === 'deferred')
    if (item) {
      if (inventory.isForgotten(item.modelId, versionId) || inventory.isMissingUnavailable(item.modelId)) return false
      if (!force && !stored && isAwaitingAccessFailureKind(item.failureKind)) return false
      if (!force && isHarvestCheckpoint(item.modelType, item.manual || stored?.deferredSource === 'manual')) return false
      if (
        !force &&
        isManualModeUnpicked(stored?.failureKind ?? item.failureKind, item.manual || stored?.deferredSource === 'manual')
      ) {
        return false
      }
      if (inventory.hasVersion(versionId)) {
        inventory.removeDeferredDownload(versionId)
        item.status = 'skipped'
        setItemReason(item, downloadReason('alreadyDownloaded'))
        item.completedAt = new Date().toISOString()
      } else {
        const previewUrl =
          inventory.backfillDeferredPreviewForVersion(versionId) ?? item.previewUrl
        inventory.removeDeferredDownload(versionId)
        item.status = 'queued'
        item.accessChecked = false
        item.downloadReady = false
        setItemReason(item, undefined)
        item.failureKind = undefined
        item.previewUrl = previewUrl
        item.bytesReceived = 0
        item.totalBytes = 0
        item.phase = 'model'
        item.completedAt = undefined
        item.queuedAt = new Date().toISOString()
        const idx = this.items.findIndex((i) => i.id === item.id)
        if (idx >= 0) {
          this.items.splice(idx, 1)
          this.items.push(item)
        }
      }
      this.broadcast()
      this.emitDeferred()
      if (item.status === 'queued' && !this.paused) void this.pump()
      return item.status === 'queued'
    }

    // A running or queued item (e.g. an access attempt) already owns this version and its row.
    if (this.items.some((i) => i.versionId === versionId && (i.status === 'queued' || i.status === 'downloading'))) {
      return false
    }
    const d = stored
    if (!d || inventory.hasVersion(versionId)) {
      if (d) inventory.removeDeferredDownload(versionId)
      return false
    }
    if (!force && isHarvestCheckpoint(d.modelType, d.deferredSource === 'manual')) return false
    if (!force && isManualModeUnpicked(d.failureKind, d.deferredSource === 'manual')) return false
    const previewUrl = inventory.backfillDeferredPreviewForVersion(versionId) ?? d.previewUrl
    inventory.removeDeferredDownload(versionId)
    const id = randomUUID()
    this.items.push({
      id,
      modelId: d.modelId,
      versionId: d.versionId,
      modelName: d.modelName,
      slug: '',
      previewUrl,
      routingTag: d.routingTag,
      modelType: d.modelType,
      manual: force || d.deferredSource === 'manual',
      status: 'queued',
      accessChecked: false,
      bytesReceived: 0,
      totalBytes: 0,
      phase: 'model',
      speedBps: 0,
      queuedAt: new Date().toISOString(),
      outputFolder: d.outputFolder
    })
    this.broadcast()
    this.emitDeferred()
    if (!this.paused) void this.pump()
    return true
  }

  /**
   * After an API-confirmed unlock: promote each row, or label why it still waits. An unlocked
   * Harvest Checkpoint never gets a pipeline slot, so it says "press Download"; LoRA and manual
   * rows keep "waiting for download pipeline slot". An unpicked row in Manual queue mode says "press Download".
   */
  settleUnlockedDeferred(versionIds: number[]): UnlockedDeferredResult {
    const result: UnlockedDeferredResult = { promoted: 0, waitingSlots: 0, needsRetry: 0 }
    for (const versionId of versionIds) {
      if (this.requeueDeferredVersion(versionId)) {
        result.promoted++
        continue
      }
      const stored = inventory.getDeferredDownload(versionId)
      if (!stored) {
        // requeueDeferredVersion returns false when the synchronous pump already started the item.
        if (this.items.some((i) => i.versionId === versionId && (i.status === 'queued' || i.status === 'downloading'))) {
          result.promoted++
        }
        continue
      }
      const item = this.items.find((i) => i.versionId === versionId && i.status === 'deferred')
      const manual = item?.manual === true || stored.deferredSource === 'manual'
      if (isHarvestCheckpoint(item?.modelType ?? stored.modelType, manual)) {
        inventory.markDeferredUnlockedNeedsRetry(versionId)
        result.needsRetry++
      } else if (isManualModeUnpicked(stored.failureKind, manual)) {
        // Manual queue mode — it waits for the user's Download, not for a pipeline slot.
        inventory.markDeferredUnlockedManualMode(versionId)
        continue
      } else {
        inventory.markDeferredReadyForPipeline(versionId)
        result.waitingSlots++
      }
    }
    return result
  }

  dismissDeferred(versionId: number): void {
    this.disarmAccessForVersion(versionId, 'removed')
    inventory.removeDeferredDownload(versionId)
    const item = this.items.find((i) => i.versionId === versionId && i.status === 'deferred')
    if (item) {
      item.status = 'failed'
      setItemReason(item, downloadReason('dismissedFromAwaiting'))
      item.completedAt = new Date().toISOString()
      this.broadcast()
    }
    this.emitDeferred()
  }

  /**
   * `cause` when the app pauses for an unreachable output folder; none = the user or a setting
   * (silent). A queue that is already paused keeps its cause (a drive lost after the user's Pause is not
   * a new pause); an empty folder is setup, not a cause.
   */
  pause(cause?: QueuePauseCause): void {
    if (cause === 'outputMissing' && !this.outputFoldersSet()) cause = undefined
    if (!this.paused) this.pauseCause = cause ?? null
    this.paused = true
    this.disarmAllAccess('paused')
    // Light update — full broadcast() walks the whole queue (reconcile/prune) and spiked CPU on Pause.
    this.schedulePersist()
    this.sendQueueStateNow()
    this.onNoticeState?.()
  }

  /** Remove all queue rows and cancel active downloads. */
  clearAll(): number {
    this.paused = true
    this.disarmAllAccess('removed')
    let removed = 0
    for (const item of [...this.items]) {
      if (item.status === 'downloading') {
        if (item.versionId) this.downloadService.cancel(item.versionId)
        else if (item.modelId > 0) this.downloadService.cancelByModelId(item.modelId)
        this.runningIds.delete(item.id)
      }
      removed++
    }
    this.items = []
    this.active = 0
    this.broadcast()
    this.checkIdle()
    this.flushPersist()
    return removed
  }

  /**
   * Stop automatic downloads: pause queue, cancel in-progress below threshold,
   * let nearly-complete files finish (default ≥95%).
   */
  stopAutoDownloadsGracefully(threshold = 0.95): { cancelled: number; finishing: number } {
    this.paused = true
    this.disarmAllAccess('paused')
    let cancelled = 0
    let finishing = 0

    for (const item of this.items) {
      if (item.status !== 'downloading') continue
      const ratio = item.totalBytes > 0 ? item.bytesReceived / item.totalBytes : 0
      if (ratio >= threshold) {
        finishing++
        continue
      }
      if (item.versionId) this.downloadService.cancel(item.versionId)
      this.downloadService.cancelByModelId(item.modelId)
      this.runningIds.delete(item.id)
      item.status = 'queued'
      item.accessChecked = false
      item.bytesReceived = 0
      item.totalBytes = 0
      item.speedBps = 0
      item.phase = 'model'
      item.startedAt = undefined
      item.connections = undefined
      item.transferMode = undefined
      cancelled++
    }

    this.active = this.items.filter((i) => i.status === 'downloading').length
    this.schedulePersist()
    this.sendQueueStateNow()
    this.checkIdle()
    return { cancelled, finishing }
  }

  enqueue(request: DownloadRequest, meta: EnqueueMeta = {}): string {
    if (request.modelId <= 0) return ''
    if (request.versionId != null && request.versionId <= 0) return ''
    if (inventory.isForgotten(request.modelId, request.versionId)) return ''
    if (inventory.isModelDownloadBlocked(request.modelId)) return ''
    if (meta.manual !== true && inventory.getIncompleteModel(request.modelId)) return ''
    if (request.versionId && inventory.isVersionBanned(request.versionId)) return ''
    if (request.versionId && inventory.hasVersion(request.versionId)) return ''
    // Missing owns this diagnosis until a direct recheck recovers the model; a user's Download asks Civitai again.
    if (inventory.isMissingUnavailable(request.modelId)) {
      if (meta.manual !== true) return ''
      reopenMissingModel(this.getWindow, request.modelId)
    }
    // Updates Skip is per version — never auto-queue until the user Unskips (manual still OK).
    if (
      meta.manual !== true &&
      request.versionId &&
      inventory.isVersionAutoDownloadBlocked(request.versionId)
    ) {
      return ''
    }
    const settings = getSettings()
    if (settings.manualQueueMode && meta.manual !== true) return ''
    if (meta.manual !== true && request.versionId && this.isAutoQueueCoolingDown(request.versionId)) {
      return ''
    }
    if (meta.manual !== true && countAutoPipelineItems(this.items) >= AUTO_QUEUE_PIPELINE_CAP) {
      return ''
    }
    // Checkpoints must be user-selected — never auto-queue from Harvest.
    const enqueueType = (meta.modelType ?? 'LORA').toUpperCase()
    if (meta.manual !== true && enqueueType === 'CHECKPOINT') {
      return ''
    }
    const pausedTags = settings.hiddenTags ?? []
    const bannedTags = settings.bannedTags ?? []
    if (
      meta.manual !== true &&
      !inventory.isTagSkipAllowed(request.modelId) &&
      queueItemBlockedByPolicyTags(
        { civitaiTags: meta.civitaiTags, routingTag: request.routingTag ?? meta.routingTag },
        pausedTags,
        bannedTags,
        getTagPolicyOptions()
      )
    ) {
      return ''
    }
    if (request.versionId && this.hasActiveItem(request.versionId)) {
      const existing = this.items.find(
        (i) =>
          i.versionId === request.versionId &&
          (i.status === 'queued' ||
            i.status === 'downloading' ||
            i.status === 'deferred' ||
            i.status === 'failed')
      )
      if (existing && meta.manual === true) {
        if (request.fileId && existing.status === 'downloading' && request.fileId !== existing.fileId) return ''
        if (request.fileId) existing.fileId = request.fileId
        existing.manual = true
        if (meta.startNow) existing.runImmediate = true
      }
      // Manual Allow / Fast-tag assign: keep the folder the user chose (do not leave Unsorted).
      const wantRouting = (request.routingTag ?? meta.routingTag)?.trim()
      if (existing && meta.manual === true && wantRouting) {
        this.updateRoutingForVersion(request.versionId, wantRouting)
      }
      // Manual Download on a failed row must re-queue — returning the id alone did nothing.
      if (existing && meta.manual === true && existing.status === 'failed') {
        this.retryFailed(existing.id)
        return existing.id
      }
      // Allow / manual retry on an Early-access deferred row: mark manual and promote when
      // the gate is no longer a waitable unlock (otherwise stay deferred, allowlisted by caller).
      if (existing && meta.manual === true && existing.status === 'deferred') {
        existing.manual = true
        const deferredRow = inventory.getDeferredDownload(request.versionId)
        if (deferredRow && canWaitForDeferredUnlock(deferredRow)) {
          // The DB row must match, or a rebuild without queue state forgets the user's choice.
          inventory.markDeferredDownloadManual(request.versionId)
          this.broadcast()
          this.emitDeferred()
          return existing.id
        }
        this.requeueDeferredVersion(request.versionId, { force: true })
        const after = this.items.find((i) => i.versionId === request.versionId)
        if (after) after.manual = true
        if (after && wantRouting) this.updateRoutingForVersion(request.versionId, wantRouting)
        this.broadcast()
        if (after?.status === 'queued' && !this.paused) void this.pump()
        return after?.id ?? existing.id
      }
      if (existing && meta.manual === true) this.broadcast()
      return existing?.id ?? ''
    }

    if (meta.manual === true && request.versionId) {
      this.autoQueueCooldownUntil.delete(request.versionId)
    }

    const tagRules = getTagRules()
    const modelType = meta.modelType ?? 'LORA'
    const routingTag = request.routingTag ?? meta.routingTag ?? ''
    const outputFolder = resolveModelOutputFolder({
      loraFolder: settings.loraOutputFolder,
      checkpointFolder: settings.checkpointOutputFolder,
      modelType,
      routingTag: routingTag || undefined,
      baseModel: meta.baseModel,
      tagRules
    })

    const deferred = request.versionId ? inventory.getDeferredDownload(request.versionId) : undefined
    const preferredPreview =
      request.versionId && request.versionId > 0 ? inventory.getPreferredPreviewUrl(request.versionId) : undefined
    const useAwaitingAccessDeferred = isAwaitingAccessFailureKind(deferred?.failureKind)
    // Manual retry may clear a stale gate; auto harvest must not wipe Buzz/EA deferred.
    if (deferred && !useAwaitingAccessDeferred && request.versionId) {
      inventory.removeDeferredDownload(request.versionId)
    }
    const id = randomUUID()
    const item: DownloadQueueItem = {
      id,
      modelId: request.modelId,
      versionId: request.versionId ?? 0,
      fileId: request.fileId,
      modelName: meta.modelName ?? deferred?.modelName ?? `Model ${request.modelId}`,
      versionName: meta.versionName ?? deferred?.versionName,
      slug: '',
      previewUrl: meta.previewUrl ?? deferred?.previewUrl ?? preferredPreview,
      routingTag: routingTag || deferred?.routingTag || '',
      modelType: meta.modelType ?? deferred?.modelType ?? modelType,
      baseModel: meta.baseModel,
      author: meta.author,
      civitaiTags: meta.civitaiTags ?? deferred?.civitaiTags,
      fileSizeBytes: meta.fileSizeBytes,
      nsfw: meta.nsfw,
      nsfwLevel: meta.nsfwLevel,
      manual: meta.manual === true,
      origin: inventory.isModelOwned(request.modelId) ? 'updates' : 'browse',
      runImmediate: meta.manual === true && meta.startNow === true,
      sourceDomain: request.sourceDomain,
      status: useAwaitingAccessDeferred ? 'deferred' : 'queued',
      accessChecked: false,
      downloadReady: false,
      bytesReceived: 0,
      totalBytes: 0,
      phase: 'model',
      speedBps: 0,
      queuedAt: new Date().toISOString(),
      outputFolder: deferred?.outputFolder || outputFolder,
      reason: useAwaitingAccessDeferred ? deferred?.reason : undefined,
      failureKind: useAwaitingAccessDeferred ? deferred?.failureKind : undefined
    }

    // A manual item kept deferred on its awaiting-access row stores the user's choice in the DB.
    if (item.status === 'deferred' && item.manual && request.versionId) {
      inventory.markDeferredDownloadManual(request.versionId)
    }
    this.items.push(item)
    this.broadcast()
    if (item.status === 'queued' && (item.runImmediate || !this.paused)) void this.pump()
    return id
  }

  /** Start one manual download immediately without unpausing the whole queue. */
  runNow(id: string): boolean {
    const item = this.items.find((i) => i.id === id)
    if (!item) return false
    if (inventory.isForgotten(item.modelId, item.versionId)) return false
    // A waiting access attempt already starts first when a slot frees, also while paused.
    if (item.status === 'downloading' || this.accessArmed.has(id)) return true

    item.manual = true
    item.runImmediate = true

    if (item.status === 'failed') {
      if (item.versionId) this.autoQueueCooldownUntil.delete(item.versionId)
      item.status = 'queued'
      item.accessChecked = false
      item.downloadReady = false
      item.bytesReceived = 0
      item.totalBytes = 0
      item.speedBps = 0
      item.phase = 'model'
      setItemReason(item, undefined)
      item.completedAt = undefined
      item.startedAt = undefined
      item.failureKind = undefined
    } else if (item.status === 'deferred') {
      if (inventory.hasVersion(item.versionId)) {
        inventory.removeDeferredDownload(item.versionId)
        item.status = 'skipped'
        setItemReason(item, downloadReason('alreadyDownloaded'))
        item.completedAt = new Date().toISOString()
        this.broadcast()
        this.emitDeferred()
        return false
      }
      inventory.removeDeferredDownload(item.versionId)
      item.status = 'queued'
      item.accessChecked = false
      item.downloadReady = false
      setItemReason(item, undefined)
      item.failureKind = undefined
      item.bytesReceived = 0
      item.totalBytes = 0
      item.phase = 'model'
      item.completedAt = undefined
      this.emitDeferred()
    } else if (item.status !== 'queued') {
      return false
    }

    item.queuedAt = this.frontQueuedAt(id)
    this.log?.('info', activityMessage('downloadNow', { name: item.modelName }))
    this.broadcast()
    void this.pump()
    return true
  }

  /** Metadata "public" must not confirm a version the download route just refused. */
  isAccessRefused(versionId: number): boolean {
    const until = this.accessRefusedUntil.get(versionId)
    if (until === undefined) return false
    if (until > this.now()) return true
    this.accessRefusedUntil.delete(versionId)
    return false
  }

  private noteAccessRefused(versionId: number, deadline?: string, byKey = false): void {
    if (!versionId) return
    const until = Date.parse(deadline ?? '')
    this.accessRefusedUntil.set(versionId, Number.isFinite(until) ? until : Number.POSITIVE_INFINITY)
    if (byKey) this.keyRefusedVersionIds.add(versionId)
    else this.keyRefusedVersionIds.delete(versionId)
  }

  /** A new API key may be accepted where the old one got 401/403; let enrich confirm those again. */
  clearKeyAccessRefusals(): void {
    for (const versionId of this.keyRefusedVersionIds) this.accessRefusedUntil.delete(versionId)
    this.keyRefusedVersionIds.clear()
  }

  /**
   * A single user click asks Civitai for this version past the metadata early-access gate.
   * Nothing is stored on the item, so pause, sync, persist or restore cannot re-arm the override.
   */
  attemptAccess(request: AccessAttemptRequest): AccessAttemptResult {
    const settings = getSettings()
    if (settings.legacyDownloadPath === true) return { status: 'rejected', reason: 'legacy_path' }
    if (!settings.apiKey?.trim()) return { status: 'rejected', reason: 'no_key' }
    const versionId = request.versionId
    const stored = inventory.getDeferredDownload(versionId)
    const modelType = request.modelType ?? stored?.modelType ?? 'LORA'
    if (!getDefaultFolderForType(settings.loraOutputFolder, settings.checkpointOutputFolder, modelType)) {
      return { status: 'rejected', reason: 'no_folder' }
    }
    if (inventory.hasVersion(versionId)) return { status: 'rejected', reason: 'in_library' }
    if (inventory.isForgotten(request.modelId, versionId)) return { status: 'rejected', reason: 'forgotten' }
    if (inventory.isModelDownloadBlocked(request.modelId) || inventory.isVersionBanned(versionId)) {
      return { status: 'rejected', reason: 'blocked' }
    }
    if (this.isRateLimited()) {
      return { status: 'throttled', retryAfterMs: this.rateLimitUntil - this.now(), reason: 'rate_limit' }
    }
    this.reapArmedAccess()
    const downloading = this.items.filter((i) => i.status === 'downloading')
    if (downloading.some((i) => i.versionId === versionId)) return { status: 'rejected', reason: 'busy' }
    const waiting = [...this.accessArmed].find(([, entry]) => entry.versionId === versionId)
    if (waiting) {
      void this.pump()
      return { status: 'queued', id: waiting[0] }
    }
    const now = this.now()
    const last = this.accessAttemptAt.get(versionId)
    if (last != null && now - last < ACCESS_ATTEMPT_THROTTLE_MS) {
      return { status: 'throttled', retryAfterMs: ACCESS_ATTEMPT_THROTTLE_MS - (now - last) }
    }
    const slotFree = downloading.length < Math.max(1, settings.downloadConcurrency)
    if (!slotFree && this.accessArmed.size >= ACCESS_ATTEMPT_MAX_WAITING) {
      return { status: 'rejected', reason: 'too_many_waiting' }
    }

    let snapshot: DownloadQueueItem | null = null
    let item = this.items.find(
      (i) => i.versionId === versionId && (i.status === 'queued' || i.status === 'deferred' || i.status === 'failed')
    )
    // A settled run whose transfer promise has not returned yet still owns this item.
    if (item && this.runningIds.has(item.id)) return { status: 'rejected', reason: 'busy' }
    if (!item) {
      const routingTag = request.routingTag ?? stored?.routingTag ?? ''
      item = {
        id: randomUUID(),
        modelId: request.modelId,
        versionId,
        modelName: request.modelName ?? stored?.modelName ?? `Model ${request.modelId}`,
        versionName: request.versionName ?? stored?.versionName,
        slug: '',
        previewUrl: request.previewUrl ?? stored?.previewUrl ?? inventory.getPreferredPreviewUrl(versionId),
        routingTag,
        modelType,
        baseModel: request.baseModel ?? stored?.baseModel,
        author: request.author,
        civitaiTags: request.civitaiTags ?? stored?.civitaiTags,
        fileSizeBytes: request.fileSizeBytes,
        nsfw: request.nsfw,
        nsfwLevel: request.nsfwLevel,
        manual: true,
        origin: inventory.isModelOwned(request.modelId) ? 'updates' : 'browse',
        sourceDomain: request.sourceDomain,
        status: 'queued',
        accessChecked: false,
        downloadReady: false,
        bytesReceived: 0,
        totalBytes: 0,
        phase: 'model',
        speedBps: 0,
        queuedAt: new Date(now).toISOString(),
        outputFolder: stored?.outputFolder || resolveModelOutputFolder({
          loraFolder: settings.loraOutputFolder,
          checkpointFolder: settings.checkpointOutputFolder,
          modelType,
          routingTag: routingTag || undefined,
          baseModel: request.baseModel ?? stored?.baseModel,
          tagRules: getTagRules()
        })
      }
      this.items.push(item)
    } else {
      snapshot = { ...item }
      item.status = 'queued'
      item.manual = true
      if (request.sourceDomain) item.sourceDomain = request.sourceDomain
      item.accessChecked = false
      item.downloadReady = false
      setItemReason(item, undefined)
      item.failureKind = undefined
      item.bytesReceived = 0
      item.totalBytes = 0
      item.speedBps = 0
      item.phase = 'model'
      item.completedAt = undefined
      item.startedAt = undefined
    }
    this.autoQueueCooldownUntil.delete(versionId)
    if (!slotFree) {
      // Nothing is asked yet: the 30 s throttle starts when the attempt starts (startArmedAccess).
      this.accessArmed.set(item.id, { versionId, armedAt: now, snapshot })
      this.log?.('info', activityMessage('accessWaitsSlot', { name: item.modelName }), { modelId: item.modelId, versionId })
      this.broadcast()
      return { status: 'queued', id: item.id }
    }
    this.accessAttemptAt.set(versionId, now)
    this.log?.('info', activityMessage('accessAttempt', { name: item.modelName }), { modelId: item.modelId, versionId })
    this.startAccessRun(item)
    return { status: 'started', id: item.id }
  }

  private startAccessRun(item: DownloadQueueItem): void {
    this.active++
    void this.runOne(item, { accessOverride: true }).finally(() => {
      this.active--
      this.onQueueMutated?.()
      void this.pump()
    })
  }

  private sendAccessOutcome(event: AccessOutcomeEvent): void {
    // The renderer reads an outcome against the queue state, so a waiting one goes first.
    this.flushQueueState()
    sendToRenderer(this.getWindow, 'download:accessOutcome', event)
  }

  /** Send the one terminal outcome of an access run; later calls for the same run do nothing. */
  private endAccessRun(item: DownloadQueueItem, terminal: AccessTerminal): void {
    if (!this.accessRunOpen.delete(item.id)) return
    this.sendAccessOutcome({ versionId: item.versionId, itemId: item.id, ...terminal })
  }

  /** Start waiting access attempts (oldest click first) while a slot is free — also while paused. */
  private startArmedAccess(): void {
    this.reapArmedAccess()
    if (!this.accessArmed.size) return
    const concurrency = Math.max(1, getSettings().downloadConcurrency)
    const order = [...this.accessArmed].sort((a, b) => a[1].armedAt - b[1].armedAt)
    for (const [id] of order) {
      if (this.items.filter((i) => i.status === 'downloading').length >= concurrency) return
      const entry = this.accessArmed.get(id)
      const item = this.items.find((i) => i.id === id)
      if (!entry || !item || item.status !== 'queued') continue
      // Keep the marker until the run can really begin, so the normal pick never takes it.
      if (this.runningIds.has(id)) continue
      const settings = getSettings()
      if (settings.legacyDownloadPath === true || !settings.apiKey?.trim()) {
        this.disarmAccess(id, 'unavailable')
        continue
      }
      this.accessArmed.delete(id)
      this.accessAttemptAt.set(item.versionId, this.now())
      this.log?.('info', activityMessage('accessAttempt', { name: item.modelName }), { modelId: item.modelId, versionId: item.versionId })
      this.startAccessRun(item)
    }
  }

  /** Drop armed entries whose item left the queue or changed status through any other path. */
  private reapArmedAccess(): void {
    for (const [id, entry] of [...this.accessArmed]) {
      const item = this.items.find((i) => i.id === id)
      if (item && item.status === 'queued') continue
      this.accessArmed.delete(id)
      this.sendAccessOutcome({ versionId: entry.versionId, itemId: id, outcome: 'stopped', reason: 'removed' })
    }
  }

  /** Undo a waiting attempt: the item returns to what it was before the click, or leaves. */
  private disarmAccess(id: string, reason: AccessStopReason): boolean {
    const entry = this.accessArmed.get(id)
    if (!entry) return false
    this.accessArmed.delete(id)
    const index = this.items.findIndex((i) => i.id === id)
    if (index >= 0) {
      if (entry.snapshot) this.items[index] = { ...entry.snapshot }
      else this.items.splice(index, 1)
    }
    this.sendAccessOutcome({ versionId: entry.versionId, itemId: id, outcome: 'stopped', reason })
    return true
  }

  private disarmAccessForVersion(versionId: number, reason: AccessStopReason): boolean {
    let changed = false
    for (const [id, entry] of [...this.accessArmed]) {
      if (entry.versionId === versionId && this.disarmAccess(id, reason)) changed = true
    }
    return changed
  }

  private disarmAllAccess(reason: AccessStopReason): boolean {
    let changed = false
    for (const id of [...this.accessArmed.keys()]) {
      if (this.disarmAccess(id, reason)) changed = true
    }
    if (changed) this.schedulePersist()
    return changed
  }

  private hasRunImmediateQueued(): boolean {
    return this.items.some((i) => i.status === 'queued' && i.runImmediate)
  }

  /** Drop queue/deferred rows whose Civitai or routing tags match pause/ban tag lists. */
  purgeHiddenTags(skipTags?: string[]): number {
    const settings = getSettings()
    const paused = settings.hiddenTags ?? []
    const banned = settings.bannedTags ?? []
    const policyOpts = getTagPolicyOptions()
    const explicit = skipTags != null ? normalizeHiddenTags(skipTags) : null
    if (explicit ? !explicit.length : !effectiveSkipTags(paused, banned).length) return 0

    const isBlocked = (item: { civitaiTags?: string[]; routingTag?: string; modelId?: number }) => {
      if (item.modelId && inventory.isTagSkipAllowed(item.modelId)) return false
      if (explicit) return queueItemBlockedByPolicyTags(item, explicit, [], policyOpts)
      return queueItemBlockedByPolicyTags(item, paused, banned, policyOpts)
    }

    let removed = 0
    for (const item of [...this.items]) {
      if (item.status === 'done' || item.status === 'skipped') continue
      if (item.manual) continue
      // Early-access / auth deferred items are polled by the watcher — keep them
      // across restarts so Browse does not re-discover and re-defer every launch.
      if (item.status === 'deferred' && isAwaitingAccessFailureKind(item.failureKind)) continue
      if (!isBlocked(item)) continue
      if (item.status === 'downloading') {
        if (item.versionId) this.downloadService.cancel(item.versionId)
        else this.downloadService.cancelByModelId(item.modelId)
      }
      if (item.versionId) inventory.removeDeferredDownload(item.versionId)
      this.items = this.items.filter((i) => i.id !== item.id)
      removed++
    }

    for (const d of inventory.getAllDeferredDownloads()) {
      if (d.deferredSource === 'manual') continue
      // Keep Early Access / Buzz / auth deferred — pause tags are indicators only
      // (EA + pause still lives on Early access → Session pause).
      if (isAwaitingAccessFailureKind(d.failureKind)) continue
      if (!isBlocked({ civitaiTags: d.civitaiTags ?? [], routingTag: d.routingTag, modelId: d.modelId })) {
        continue
      }
      inventory.removeDeferredDownload(d.versionId)
      removed++
    }

    if (removed) {
      this.broadcast()
      this.checkIdle()
      if (!this.paused) void this.pump()
    }
    return removed
  }

  /**
   * Drop browse/crawl pipeline rows on cold start — queue stays empty until Scan/Crawl in this session.
   * Manual queue actions are kept. Awaiting-access deferred (early access / Buzz 403 / auth gate)
   * are kept so Browse does not re-queue them every launch; unlock is still polled by the watcher.
   */
  private purgeBrowseSessionOnStartup(): number {
    let removed = 0
    for (const item of [...this.items]) {
      if (item.manual) continue
      if (
        item.status !== 'queued' &&
        item.status !== 'downloading' &&
        item.status !== 'failed' &&
        item.status !== 'deferred'
      ) {
        continue
      }
      if (item.status === 'deferred' && isAwaitingAccessFailureKind(item.failureKind)) {
        continue
      }
      if (item.status === 'downloading') {
        if (item.versionId) this.downloadService.cancel(item.versionId)
        else if (item.modelId > 0) this.downloadService.cancelByModelId(item.modelId)
      }
      if (item.versionId) inventory.removeDeferredDownload(item.versionId)
      this.items = this.items.filter((i) => i.id !== item.id)
      removed++
    }

    if (removed) {
      this.flushPersist()
    }
    return removed
  }

  /** Drop auto-queued rows when Browse search criteria change — not during normal crawl rounds. */
  purgeStaleAutoQueued(): number {
    let removed = 0
    for (const item of [...this.items]) {
      if (item.manual) continue
      if (item.status !== 'queued') continue
      if (item.interruptedResume) continue
      this.items = this.items.filter((i) => i.id !== item.id)
      removed++
    }

    if (removed) {
      this.broadcast()
      this.checkIdle()
    }
    return removed
  }

  /** Drop auto-queued Checkpoint items (manual selections stay). */
  purgeAutoQueuedCheckpoints(): number {
    let removed = 0
    for (const item of [...this.items]) {
      if (item.manual) continue
      if ((item.modelType || '').toUpperCase() !== 'CHECKPOINT') continue
      if (item.status === 'done' || item.status === 'skipped') continue
      if (item.status === 'downloading') {
        if (item.versionId) this.downloadService.cancel(item.versionId)
        else if (item.modelId > 0) this.downloadService.cancelByModelId(item.modelId)
      }
      this.items = this.items.filter((i) => i.id !== item.id)
      removed++
    }
    if (removed) {
      this.broadcast()
      this.checkIdle()
    }
    return removed
  }

  /** Drop auto-queued rows that do not fuzzy-match keywords on any enabled Browse rule. */
  purgeNonMatchingWatchRules(): number {
    const rules = getWatchRules()
    const withKeywords = rules.some(
      (r) => r.enabled && parseRuleFilterTags(r.query ?? '').length > 0
    )
    if (!withKeywords) return 0

    let removed = 0
    for (const item of [...this.items]) {
      if (item.manual) continue
      if (item.status === 'done' || item.status === 'skipped') continue
      // Keep early-access / auth / forbidden deferred items across restarts —
      // they may match rules again when the creator ends EA or API key is added.
      if (item.status === 'deferred' && isAwaitingAccessFailureKind(item.failureKind)) continue
      if (modelMatchesAnyEnabledWatchRule({ tags: item.civitaiTags ?? [] }, rules)) continue
      if (item.status === 'downloading') {
        if (item.versionId) this.downloadService.cancel(item.versionId)
        else this.downloadService.cancelByModelId(item.modelId)
      }
      if (item.versionId) inventory.removeDeferredDownload(item.versionId)
      this.items = this.items.filter((i) => i.id !== item.id)
      removed++
    }

    if (removed) {
      this.broadcast()
      this.checkIdle()
      if (!this.paused) void this.pump()
    }
    return removed
  }

  /** Update routing for queued / deferred items that carry a Civitai tag (before download completes). */
  reassignRoutingByCivitaiTag(civitaiTag: string, routingTag: string): number {
    const needle = civitaiTag.trim().toLowerCase()
    if (!needle) return 0
    const settings = getSettings()
    const tagRules = getTagRules()
    let updated = 0

    const applyFolder = (
      modelType: string,
      tags: string[] | undefined,
      baseModel?: string
    ): { winner: string; outputFolder: string } | null => {
      const winner =
        pickBestMatchingFolderTag(tags ?? [], tagRules) || routingTag.trim()
      if (!winner) return null
      return {
        winner,
        outputFolder: resolveModelOutputFolder({
          loraFolder: settings.loraOutputFolder,
          checkpointFolder: settings.checkpointOutputFolder,
          modelType,
          routingTag: winner,
          baseModel,
          tagRules
        })
      }
    }

    for (const item of this.items) {
      if (
        item.status !== 'queued' &&
        item.status !== 'downloading' &&
        item.status !== 'deferred'
      ) {
        continue
      }
      const tags =
        item.civitaiTags?.length
          ? item.civitaiTags
          : inventory.getDeferredDownload(item.versionId)?.civitaiTags
      if (!tags?.some((t) => t.toLowerCase() === needle)) continue
      if (!item.civitaiTags?.length) item.civitaiTags = tags
      const next = applyFolder(item.modelType, tags, item.baseModel)
      if (!next) continue
      item.routingTag = next.winner
      item.outputFolder = next.outputFolder
      updated++
    }

    for (const d of inventory.getAllDeferredDownloads()) {
      if (!d.civitaiTags?.some((t) => t.toLowerCase() === needle)) continue
      const next = applyFolder(d.modelType, d.civitaiTags)
      if (!next) continue
      if (d.routingTag === next.winner && d.outputFolder === next.outputFolder) continue
      inventory.upsertDeferredDownload({
        modelId: d.modelId,
        versionId: d.versionId,
        modelName: d.modelName,
        versionName: d.versionName,
        modelType: d.modelType,
        routingTag: next.winner,
        previewUrl: d.previewUrl,
        outputFolder: next.outputFolder,
        reason: d.reason,
        failureKind: d.failureKind,
        lastAttemptAt: d.lastAttemptAt,
        earlyAccessEndsAt: d.earlyAccessEndsAt,
        civitaiTags: d.civitaiTags,
        bumpAttempt: false
      })
      updated++
    }

    if (updated > 0) {
      this.broadcast()
      this.emitDeferred()
    }
    return updated
  }

  /**
   * Recompute deferred (+ queued/downloading) folder routes from current Tag Folders priorities.
   * Call after priority / rule edits so Early Access cards match live winners (not stale routingTag).
   */
  reassignAllRoutingByPriority(): number {
    const settings = getSettings()
    const tagRules = getTagRules()
    let updated = 0

    const apply = (
      modelType: string,
      tags: string[] | undefined,
      baseModel?: string
    ): { winner: string; outputFolder: string } | null => {
      const winner = pickBestMatchingFolderTag(tags ?? [], tagRules)
      if (!winner) return null
      return {
        winner,
        outputFolder: resolveModelOutputFolder({
          loraFolder: settings.loraOutputFolder,
          checkpointFolder: settings.checkpointOutputFolder,
          modelType,
          routingTag: winner,
          baseModel,
          tagRules
        })
      }
    }

    for (const item of this.items) {
      if (
        item.status !== 'queued' &&
        item.status !== 'downloading' &&
        item.status !== 'deferred'
      ) {
        continue
      }
      const tags =
        item.civitaiTags?.length
          ? item.civitaiTags
          : inventory.getDeferredDownload(item.versionId)?.civitaiTags
      if (!tags?.length) continue
      if (!item.civitaiTags?.length) item.civitaiTags = tags
      const next = apply(item.modelType, tags, item.baseModel)
      if (!next) continue
      if (item.routingTag === next.winner && item.outputFolder === next.outputFolder) continue
      item.routingTag = next.winner
      item.outputFolder = next.outputFolder
      updated++
    }

    for (const d of inventory.getAllDeferredDownloads()) {
      if (!d.civitaiTags?.length) continue
      const next = apply(d.modelType, d.civitaiTags)
      if (!next) continue
      if (d.routingTag === next.winner && d.outputFolder === next.outputFolder) continue
      inventory.upsertDeferredDownload({
        modelId: d.modelId,
        versionId: d.versionId,
        modelName: d.modelName,
        versionName: d.versionName,
        modelType: d.modelType,
        routingTag: next.winner,
        previewUrl: d.previewUrl,
        outputFolder: next.outputFolder,
        reason: d.reason,
        failureKind: d.failureKind,
        lastAttemptAt: d.lastAttemptAt,
        earlyAccessEndsAt: d.earlyAccessEndsAt,
        civitaiTags: d.civitaiTags,
        bumpAttempt: false
      })
      updated++
    }

    if (updated > 0) {
      this.broadcast()
      this.emitDeferred()
    }
    return updated
  }

  updateRoutingForVersion(versionId: number, routingTag: string): boolean {
    const settings = getSettings()
    const tagRules = getTagRules()
    let changed = false
    const item = this.items.find(
      (i) =>
        i.versionId === versionId &&
        (i.status === 'queued' || i.status === 'downloading' || i.status === 'deferred')
    )
    if (item) {
      item.routingTag = routingTag
      item.outputFolder = resolveModelOutputFolder({
        loraFolder: settings.loraOutputFolder,
        checkpointFolder: settings.checkpointOutputFolder,
        modelType: item.modelType,
        routingTag,
        baseModel: item.baseModel,
        tagRules
      })
      changed = true
    }

    const deferred = inventory.getDeferredDownload(versionId)
    if (deferred) {
      const outputFolder = resolveModelOutputFolder({
        loraFolder: settings.loraOutputFolder,
        checkpointFolder: settings.checkpointOutputFolder,
        modelType: deferred.modelType,
        routingTag,
        tagRules
      })
      inventory.upsertDeferredDownload({
        modelId: deferred.modelId,
        versionId: deferred.versionId,
        modelName: deferred.modelName,
        versionName: deferred.versionName,
        modelType: deferred.modelType,
        routingTag,
        previewUrl: deferred.previewUrl,
        outputFolder,
        reason: deferred.reason,
        failureKind: deferred.failureKind,
        lastAttemptAt: deferred.lastAttemptAt,
        earlyAccessEndsAt: deferred.earlyAccessEndsAt,
        civitaiTags: deferred.civitaiTags,
        bumpAttempt: false
      })
      changed = true
      this.emitDeferred()
    }

    if (changed) this.broadcast()
    return changed
  }

  cancel(versionId: number): void {
    if (this.disarmAccessForVersion(versionId, 'cancelled')) {
      this.broadcast()
      this.checkIdle()
      return
    }
    const downloading = this.items.find((i) => i.versionId === versionId && i.status === 'downloading')
    if (downloading) this.downloadService.cancel(versionId)
    // The user's Cancel ends a running access attempt as cancelled, not as removed.
    if (downloading) this.endAccessRun(downloading, { outcome: 'stopped', reason: 'cancelled' })

    const before = this.items.length
    this.items = this.items.filter(
      (i) =>
        !(
          i.versionId === versionId &&
          (i.status === 'queued' || i.status === 'downloading')
        )
    )
    if (this.items.length !== before) {
      this.broadcast()
      this.checkIdle()
      this.onQueueMutated?.()
      if (!this.paused) void this.pump()
    }
  }

  /**
   * Version Ban / Updates Skip|Forget only — also drop deferred/failed stubs.
   * `cancel` alone left interrupted rows that could flash back into the strip.
   * Does not change auto-queue / prune / retry policy.
   */
  purgeVersion(versionId: number): void {
    if (versionId <= 0) {
      this.cancel(versionId)
      return
    }
    const downloading = this.items.find((i) => i.versionId === versionId && i.status === 'downloading')
    if (downloading) this.downloadService.cancel(versionId)

    const before = this.items.length
    let touchedDeferred = false
    this.items = this.items.filter((i) => {
      if (i.versionId !== versionId) return true
      if (
        i.status === 'queued' ||
        i.status === 'downloading' ||
        i.status === 'deferred' ||
        i.status === 'failed'
      ) {
        if (i.status === 'deferred') touchedDeferred = true
        return false
      }
      return true
    })
    if (inventory.getDeferredDownload(versionId)) {
      inventory.removeDeferredDownload(versionId)
      touchedDeferred = true
    }
    if (this.items.length === before && !touchedDeferred) {
      this.purgeExcludedVersionsFromQueue()
      return
    }
    this.purgeExcludedVersionsFromQueue()
    this.broadcast()
    if (touchedDeferred) this.emitDeferred()
    this.checkIdle()
    this.onQueueMutated?.()
    if (!this.paused) void this.pump()
  }

  /** Forget removes even completed history; Ban/Skip use their own queue policies. */
  forgetSelection(modelId: number, versionId?: number): void {
    const matches = (item: DownloadQueueItem) => item.modelId === modelId && (versionId == null || item.versionId === versionId)
    for (const item of this.items.filter(matches)) {
      if (item.versionId) this.downloadService.cancel(item.versionId)
    }
    if (versionId == null) this.downloadService.cancelByModelId(modelId)
    this.items = this.items.filter(item => !matches(item))
    this.broadcast()
    this.checkIdle()
  }

  dismissQueueItem(id: string): void {
    if (this.disarmAccess(id, 'cancelled')) {
      this.broadcast()
      this.checkIdle()
      return
    }
    const item = this.items.find((i) => i.id === id)
    if (!item) return

    if (item.status === 'downloading') {
      if (item.versionId) this.downloadService.cancel(item.versionId)
      this.downloadService.cancelByModelId(item.modelId)
      this.runningIds.delete(item.id)
    }

    const before = this.items.length
    this.items = this.items.filter((i) => i.id !== id)
    if (this.items.length !== before) {
      if (!item.manual && item.modelId > 0) {
        void (async () => {
          try {
            const autoUpdateOff = inventory.banModelAndMarkSeen(item.modelId, item.modelName)
            inventory.clearBrowseCardCacheForModel(item.modelId)
            this.log?.('info', activityMessage('excludedAutoDownload', { name: item.modelName }))
            announceAutoUpdateOff(autoUpdateOff, 'banned', (text, modelId) => this.log?.('info', text, { modelId }), this.getWindow)
          } catch (err) {
            this.log?.(
          'error',
          activityMessage('excludeFailed', { name: item.modelName, error: err instanceof Error ? err.message : String(err) })
        )
          }
        })()
      }
      this.broadcast()
      this.checkIdle()
      this.onQueueMutated?.()
      if (!this.paused) void this.pump()
    }
  }

  retryFailed(id: string): void {
    const item = this.items.find((i) => i.id === id)
    if (!item || item.status !== 'failed') return
    if (inventory.isMissingUnavailable(item.modelId) || item.reason === MISSING_UNAVAILABLE_DOWNLOAD_REASON) {
      this.items = this.items.filter(row => row.id !== id)
      this.broadcast()
      return
    }
    if (item.versionId) this.autoQueueCooldownUntil.delete(item.versionId)
    item.status = 'queued'
    item.accessChecked = false
    item.downloadReady = false
    item.bytesReceived = 0
    item.totalBytes = 0
    item.speedBps = 0
    item.phase = 'model'
    setItemReason(item, undefined)
    item.completedAt = undefined
    item.startedAt = undefined
    item.failureKind = undefined
    item.manual = true
    item.queuedAt = new Date().toISOString()
    const idx = this.items.findIndex((i) => i.id === id)
    if (idx >= 0) {
      this.items.splice(idx, 1)
      this.items.push(item)
    }
    this.log?.('info', activityMessage('requeuedFailed', { name: item.modelName }))
    this.broadcast()
    if (!this.paused) void this.pump()
  }

  /** Move item to front of queued pipeline (after any active downloads). */
  prioritizeQueueItem(id: string): boolean {
    const item = this.items.find((i) => i.id === id)
    if (!item || item.status === 'downloading' || this.accessArmed.has(id)) return false

    const frontQueuedAt = this.frontQueuedAt(id)

    if (item.status === 'failed') {
      item.status = 'queued'
      item.accessChecked = false
      item.downloadReady = false
      item.bytesReceived = 0
      item.totalBytes = 0
      item.speedBps = 0
      item.phase = 'model'
      setItemReason(item, undefined)
      item.completedAt = undefined
      item.startedAt = undefined
      item.failureKind = undefined
      item.manual = true
    } else if (item.status === 'deferred') {
      if (inventory.hasVersion(item.versionId)) {
        inventory.removeDeferredDownload(item.versionId)
        item.status = 'skipped'
        setItemReason(item, downloadReason('alreadyDownloaded'))
        item.completedAt = new Date().toISOString()
        this.broadcast()
        this.emitDeferred()
        return false
      }
      inventory.removeDeferredDownload(item.versionId)
      item.status = 'queued'
      item.accessChecked = false
      item.downloadReady = false
      setItemReason(item, undefined)
      item.failureKind = undefined
      item.bytesReceived = 0
      item.totalBytes = 0
      item.phase = 'model'
      item.completedAt = undefined
      item.manual = true
      this.emitDeferred()
    } else if (item.status !== 'queued') {
      return false
    }

    item.queuedAt = frontQueuedAt
    this.log?.('info', activityMessage('priorityDownload', { name: item.modelName }))
    this.broadcast()
    this.onQueueMutated?.()
    if (!this.paused) void this.pump()
    return true
  }

  private frontQueuedAt(excludeId?: string): string {
    const queuedMs = this.items
      .filter((i) => i.status === 'queued' && i.id !== excludeId)
      .map((i) => Date.parse(i.queuedAt))
      .filter((ms) => !Number.isNaN(ms))
    const base = queuedMs.length > 0 ? Math.min(...queuedMs) : Date.now()
    return new Date(base - 1000).toISOString()
  }

  cancelByModelId(modelId: number): void {
    const hasItem = this.items.some((i) => i.modelId === modelId)
    if (!hasItem) {
      inventory.removeDeferredForModel(modelId)
      return
    }
    for (const item of this.items) {
      if (item.modelId !== modelId) continue
      if (item.status === 'downloading') {
        this.downloadService.cancelByModelId(modelId)
        if (item.versionId) this.downloadService.cancel(item.versionId)
      }
    }
    const before = this.items.length
    this.items = this.items.filter((i) => i.modelId !== modelId)
    inventory.removeDeferredForModel(modelId)
    if (this.items.length !== before) {
      this.broadcast()
      this.emitDeferred()
      this.checkIdle()
      this.onQueueMutated?.()
      if (!this.paused) void this.pump()
    }
  }

  /** Emit queue state to renderer without walking inventory/reconcile (cheap). */
  private emitQueueState(): void {
    this.schedulePersist()
    this.sendQueueState()
  }

  /**
   * Renderer update only. Byte progress is not persisted: restore resets it and
   * every attempt deletes its .tmp file, so a stored byte count has no use after restart.
   */
  private sendQueueState(): void {
    // The full state is ~2 MB at the live scale; background changes go out at most once per QUEUE_SEND_MIN_MS.
    if (this.queueSendTimer) {
      this.queueSendPending = true
      return
    }
    this.sendQueueStateNow()
  }

  /** User actions and the 429 path — the queue state goes out now, before anything sent after it. */
  private sendQueueStateNow(): void {
    this.queueSendPending = false
    // A full state carries the latest bytes and metadata of every row, so pending deltas are superseded.
    this.progressDirtyIds.clear()
    this.progressNeedsFullState = false
    sendToRenderer(this.getWindow, 'download:queue', this.getState())
    if (this.queueSendTimer) clearTimeout(this.queueSendTimer)
    this.queueSendTimer = setTimeout(() => {
      this.queueSendTimer = null
      if (this.queueSendPending) this.sendQueueStateNow()
    }, DownloadQueue.QUEUE_SEND_MIN_MS)
  }

  /** A user IPC action returned (queue-action.ts): a waiting queue state goes out now. */
  flushQueueState(): void {
    if (this.queueSendPending) this.sendQueueStateNow()
  }

  /**
   * Structural queue changes. Reconcile/prune is rate-limited so Pause / status
   * churn does not burn CPU walking the whole queue + inventory every event.
   */
  private broadcast(options?: { forceMaintain?: boolean }): void {
    const now = Date.now()
    const due =
      options?.forceMaintain === true ||
      now - this.lastQueueMaintainAt >= DownloadQueue.QUEUE_MAINTAIN_MIN_MS
    if (due) {
      this.lastQueueMaintainAt = now
      this.recoverStuckDownloads()
      this.reconcileOwnedInQueue()
      this.syncDeferredInQueue()
      this.purgeExcludedVersionsFromQueue()
      this.ensurePumpHealthy()
      this.pruneQueue()
    }
    this.emitQueueState()
  }

  /**
   * Throttled byte progress: a small `download:progress` delta for the rows that are still
   * downloading, never the whole queue. Not persisted.
   */
  private broadcastProgress(item: DownloadQueueItem, needsFullState = false): void {
    this.progressDirtyIds.add(item.id)
    if (needsFullState) this.progressNeedsFullState = true
    if (this.progressBroadcastTimer) return
    this.progressBroadcastTimer = setTimeout(() => {
      this.progressBroadcastTimer = null
      if (this.progressNeedsFullState) this.sendQueueState()
      else this.sendProgressDelta()
    }, 750)
  }

  private sendProgressDelta(): void {
    if (!this.progressDirtyIds.size) return
    const delta: DownloadQueueProgressDelta = { items: [] }
    for (const row of this.items) {
      if (row.status !== 'downloading' || !this.progressDirtyIds.has(row.id)) continue
      const { id, bytesReceived, totalBytes, speedBps, phase, connections, transferMode } = row
      delta.items.push({ id, bytesReceived, totalBytes, speedBps, phase, connections, transferMode })
    }
    this.progressDirtyIds.clear()
    if (delta.items.length) sendToRenderer(this.getWindow, 'download:progress', delta)
  }

  private schedulePersist(): void {
    if (this.persistAllowed()) this.persistTimer.schedule()
  }

  /** Keep planned downloads in queue — only block queued rows, never interrupt active downloads. */
  private syncDeferredInQueue(): void {
    // One settings read (a deep copy) for the loop, not one per queued row.
    const hasApiKey = Boolean(getSettings().apiKey)
    for (const item of this.items) {
      if (item.status !== 'queued') continue
      if (!item.versionId) continue
      // A waiting access attempt keeps its stored row and must not fall back to deferred.
      if (this.accessArmed.has(item.id)) continue
      const deferred = inventory.getDeferredDownload(item.versionId)
      if (!deferred) continue
      if (!isAwaitingAccessFailureKind(deferred.failureKind) ||
        shouldAutoRetryDeferred(deferred, hasApiKey)) {
        inventory.removeDeferredDownload(item.versionId)
        item.failureKind = undefined
        continue
      }
      item.status = 'deferred'
      setItemReason(item, deferred.reason)
      item.failureKind = deferred.failureKind
      item.speedBps = 0
      item.bytesReceived = 0
      item.totalBytes = 0
      item.phase = 'model'
      item.startedAt = undefined
      item.connections = undefined
      item.transferMode = undefined
    }
  }

  /** Drop auto pipeline rows for Browse-banned / skipped versions (manual queue still OK). */
  private purgeExcludedVersionsFromQueue(): boolean {
    let changed = false
    for (const item of this.items) {
      if (inventory.isForgotten(item.modelId, item.versionId)) {
        if (item.status === 'downloading') this.downloadService.cancel(item.versionId)
        inventory.removeDeferredDownload(item.versionId)
        continue
      }
      if (item.manual) continue
      if (!item.versionId || !inventory.isVersionAutoDownloadBlocked(item.versionId)) continue
      if (item.status === 'downloading') this.downloadService.cancel(item.versionId)
      inventory.removeDeferredDownload(item.versionId)
    }
    const before = this.items.length
    this.items = this.items.filter((i) => {
      if (inventory.isForgotten(i.modelId, i.versionId)) return false
      if (i.manual) return true
      if (i.versionId && inventory.isVersionAutoDownloadBlocked(i.versionId)) return false
      return true
    })
    if (this.items.length !== before) {
      changed = true
      this.schedulePersist()
    }
    return changed
  }

  /** Ensure deferred_downloads rows also appear in the download queue as planned items. */
  private mergeDeferredIntoQueue(): void {
    const settings = getSettings()
    const pausedTags = settings.hiddenTags ?? []
    const bannedTags = settings.bannedTags ?? []
    const policyOpts = getTagPolicyOptions()
    const unavailableModelIds = inventory.getUnavailableMissingModelIds()
    const queuedVersionIds = new Set(this.items.map(item => item.versionId))
    for (const d of inventory.getAllDeferredDownloads()) {
      if (inventory.hasVersion(d.versionId)) continue
      if (inventory.isModelDownloadBlocked(d.modelId)) continue
      if (inventory.isVersionAutoDownloadBlocked(d.versionId)) {
        inventory.removeDeferredDownload(d.versionId)
        continue
      }
      if (unavailableModelIds.has(d.modelId)) continue
      if (
        d.deferredSource !== 'manual' &&
        !inventory.isTagSkipAllowed(d.modelId) &&
        queueItemBlockedByPolicyTags(
          { civitaiTags: d.civitaiTags ?? [], routingTag: d.routingTag },
          pausedTags,
          bannedTags,
          policyOpts
        )
      ) {
        if (isAwaitingAccessFailureKind(d.failureKind)) {
          // Keep EA row; still merge into queue below.
        } else {
          inventory.removeDeferredDownload(d.versionId)
          continue
        }
      }
      if (queuedVersionIds.has(d.versionId)) continue
      // Automatic transfer retries belong to the previous session. Let the new
      // crawl rediscover eligible work before publishing queue entries.
      if (d.deferredSource !== 'manual' && !isAwaitingAccessFailureKind(d.failureKind)) {
        inventory.removeDeferredDownload(d.versionId)
        continue
      }

      if (d.failureKind === 'interrupted') {
        inventory.removeDeferredDownload(d.versionId)
        this.items.push({
          id: randomUUID(),
          modelId: d.modelId,
          versionId: d.versionId,
          modelName: d.modelName,
          slug: '',
          previewUrl: d.previewUrl,
          routingTag: d.routingTag,
          modelType: d.modelType,
          manual: d.deferredSource === 'manual',
          status: 'queued',
          accessChecked: false,
          bytesReceived: 0,
          totalBytes: 0,
          phase: 'model',
          speedBps: 0,
          queuedAt: d.deferredAt,
          outputFolder: d.outputFolder
        })
        continue
      }

      this.items.push({
        id: randomUUID(),
        modelId: d.modelId,
        versionId: d.versionId,
        modelName: d.modelName,
        slug: '',
        previewUrl: d.previewUrl,
        routingTag: d.routingTag,
        modelType: d.modelType,
        manual: d.deferredSource === 'manual',
        status: 'deferred',
        bytesReceived: 0,
        totalBytes: 0,
        phase: 'model',
        speedBps: 0,
        queuedAt: d.deferredAt,
        outputFolder: d.outputFolder,
        reason: d.reason,
        failureKind: d.failureKind
      })
    }
  }

  /** Resume pump when slots are free — do not reset the in-flight counter (causes overlap). */
  private ensurePumpHealthy(): void {
    const concurrency = Math.max(1, getSettings().downloadConcurrency)
    const hasQueued = this.items.some((i) => i.status === 'queued')
    if (!this.paused && hasQueued) {
      const busy = this.items.filter((i) => i.status === 'downloading').length
      const concurrency = Math.max(1, getSettings().downloadConcurrency)
      if (busy < concurrency) void this.pump()
    }
  }

  /** Mark long-stuck "downloading" rows as deferred so auto-retry can recover. */
  private recoverStuckDownloads(): void {
    const now = Date.now()
    for (const item of this.items) {
      if (item.status !== 'downloading') continue
      const started = item.startedAt ? Date.parse(item.startedAt) : 0
      // Align with zero-byte stall window (4 min) + buffer — avoid racing the interval watchdog.
      if (!started || now - started < 5 * 60 * 1000) continue
      if (item.bytesReceived > 0) continue
      if (item.versionId) this.downloadService.cancel(item.versionId)
      this.downloadService.cancelByModelId(item.modelId)
      this.markDeferredForRetry(item, 'Timed out waiting for download to start')
    }
  }

  /** Remove failed queue rows whose version is already in library (e.g. after path repair). */
  private pruneFailedNowOwned(): boolean {
    const before = this.items.length
    this.items = this.items.filter((i) => {
      if (i.status !== 'failed' || !i.versionId) return true
      return !inventory.hasVersion(i.versionId)
    })
    return this.items.length !== before
  }

  private purgeUnavailableMissingRows(): boolean {
    if (!this.items.length) return false
    const modelIds = inventory.getUnavailableMissingModelIds()
    const before = this.items.length
    this.items = this.items.filter(item => this.runningIds.has(item.id) ||
      (!modelIds.has(item.modelId) && item.reason !== MISSING_UNAVAILABLE_DOWNLOAD_REASON))
    return this.items.length !== before
  }

  private moveInvalidFileToIncomplete(item: DownloadQueueItem, reason: string): void {
    const card = inventory.getBrowseCardCache([item.versionId]).get(item.versionId)
    inventory.upsertIncompleteModel({
      modelId: item.modelId,
      modelName: item.modelName || card?.name || `Model #${item.modelId}`,
      modelType: item.modelType || card?.type || 'LORA',
      author: item.author || card?.creator || '',
      baseModel: item.baseModel || card?.baseModel || '',
      tags: item.civitaiTags ?? card?.tags ?? [],
      pageUrl: getModelPageUrl(item.sourceDomain ?? 'red', item.modelId, item.versionId),
      sourceDomain: item.sourceDomain ?? card?.sourceDomain ?? 'red',
      previewUrl: item.previewUrl || card?.previewUrl,
      resolvedVersionId: item.versionId,
      resolvedVersionName: item.versionName || card?.versionName,
      nsfw: item.nsfw ?? card?.nsfw,
      nsfwLevel: item.nsfwLevel ?? card?.nsfwLevel,
      lastError: reason,
      failureKind: 'invalid_file'
    })
    inventory.removeDeferredDownload(item.versionId)
    inventory.removePendingVersion(item.versionId)
    this.items = this.items.filter(row => row.id !== item.id)
    sendToRenderer(this.getWindow, 'incomplete:list', inventory.getAllIncompleteModels())
    this.emitDeferred()
    this.log?.('warn', activityMessage('movedToIncomplete', { name: item.modelName || `#${item.modelId}`, reason: activityReason(reason) }), {
      modelId: item.modelId, versionId: item.versionId
    })
  }

  /**
   * Convert strip-stuck `failed` rows that should have been deferred (login HTML,
   * version not found on Civitai, …) so they leave Active downloads and enter
   * awaiting-access / Missing like normal classified failures.
   */
  private reclassifyStuckFailures(): number {
    let count = 0
    const notFoundHints: Array<{
      item: DownloadQueueItem
      reason: string
      fromEarlyAccess: boolean
      priorDeferred: DeferredDownload | null
    }> = []
    for (const item of this.items) {
      if (item.status !== 'failed') continue
      const raw = item.reason ?? ''
      if (!raw) continue
      const classified = classifyDownloadFailure(raw)
      if (!classified.defer || !classified.kind) continue

      const priorDeferred =
        item.versionId > 0 ? inventory.getDeferredDownload(item.versionId) : null
      const fromEarlyAccess =
        classified.kind === 'early_access' ||
        item.failureKind === 'early_access' ||
        priorDeferred?.failureKind === 'early_access'

      item.status = 'deferred'
      setItemReason(item, classified)
      item.failureKind = classified.kind
      inventory.upsertDeferredDownload({
        modelId: item.modelId,
        versionId: item.versionId,
        modelName: item.modelName,
        modelType: item.modelType,
        routingTag: item.routingTag,
        previewUrl: item.previewUrl,
        outputFolder: item.outputFolder,
        reason: classified.reason,
        failureKind: classified.kind,
        lastAttemptAt: item.completedAt ?? new Date().toISOString(),
        civitaiTags: item.civitaiTags ?? priorDeferred?.civitaiTags,
        baseModel: item.baseModel ?? priorDeferred?.baseModel,
        deferredSource: item.manual
          ? 'manual'
          : priorDeferred?.deferredSource ?? this.deferredSourceForItem(item)
      })
      if (classified.kind === 'not_found') {
        notFoundHints.push({ item, reason: classified.reason, fromEarlyAccess, priorDeferred })
      }
      count++
    }
    if (notFoundHints.length) {
      void Promise.all(
        notFoundHints.map((h) =>
          this.applyNotFoundDisposition(h.item, {
            reason: h.reason,
            fromEarlyAccess: h.fromEarlyAccess,
            priorDeferred: h.priorDeferred
          })
        )
      ).then(() => this.emitDeferred())
    }
    if (count > 0) this.emitDeferred()
    return count
  }

  /** Confirm model is gone before Missing; otherwise keep retryable deferred. */
  private async applyNotFoundDisposition(
    item: DownloadQueueItem,
    opts: {
      reason: string
      fromEarlyAccess?: boolean
      priorDeferred?: DeferredDownload | null
      earlyAccessEndsAt?: string
    }
  ): Promise<void> {
    const disposition = await disposeNotFoundFailure(
      this.downloadService.getClientPool(),
      this.getWindow,
      {
        modelId: item.modelId,
        versionId: item.versionId,
        modelName: item.modelName,
        modelType: item.modelType,
        author: item.author,
        baseModel: item.baseModel,
        previewUrl: item.previewUrl,
        sourceDomain: item.sourceDomain,
        error: opts.reason,
        fromEarlyAccess: opts.fromEarlyAccess
      }
    )
    setItemReason(item, disposition.reason)
    item.failureKind = disposition.failureKind
    inventory.upsertDeferredDownload({
      modelId: item.modelId,
      versionId: item.versionId,
      modelName: item.modelName,
      modelType: item.modelType,
      routingTag: item.routingTag,
      previewUrl: item.previewUrl,
      outputFolder: item.outputFolder,
      reason: disposition.reason,
      failureKind: disposition.failureKind,
      lastAttemptAt: item.completedAt ?? new Date().toISOString(),
      earlyAccessEndsAt: opts.earlyAccessEndsAt,
      civitaiTags: item.civitaiTags ?? opts.priorDeferred?.civitaiTags,
      baseModel: item.baseModel ?? opts.priorDeferred?.baseModel,
      deferredSource: item.manual
        ? 'manual'
        : opts.priorDeferred?.deferredSource ?? this.deferredSourceForItem(item)
    })
  }

  /**
   * The Early access catch-up got a Civitai 404 for a deferred row. Same rule as a download
   * 404 (reclassifyStuckFailures): only a model gone on both domains goes to Missing (from early access) and its row
   * becomes `not_found` ('missing'). A model that still exists leaves the row untouched ('exists': the caller bumps
   * it); a throttled existence check learned nothing ('transient': the caller stops without a bump).
   */
  async disposeDeferredNotFound(row: DeferredDownload): Promise<'missing' | 'exists' | 'transient'> {
    const item = this.items.find((i) => i.versionId === row.versionId && i.status === 'deferred')
    const disposition = await disposeNotFoundFailure(this.downloadService.getClientPool(), this.getWindow, {
      modelId: row.modelId,
      versionId: row.versionId,
      modelName: row.modelName,
      modelType: row.modelType,
      author: item?.author,
      baseModel: row.baseModel || item?.baseModel,
      previewUrl: row.previewUrl ?? item?.previewUrl,
      sourceDomain: item?.sourceDomain,
      error: 'Not found on Civitai',
      fromEarlyAccess: true
    })
    if (!disposition.trackAsMissing) return disposition.transient ? 'transient' : 'exists'
    // The row may have changed while Civitai was asked (a download, Forget, Ban): only the checked row is replaced.
    const current = inventory.getDeferredDownload(row.versionId)
    if (!current || current.lastAttemptAt !== row.lastAttemptAt || current.failureKind !== 'early_access') return 'missing'
    inventory.upsertDeferredDownload({
      ...current,
      reason: disposition.reason,
      failureKind: 'not_found',
      lastAttemptAt: new Date().toISOString(),
      bumpAttempt: false,
      clearAccessConfirmation: true
    })
    if (item) {
      setItemReason(item, disposition.reason)
      item.failureKind = 'not_found'
    }
    this.emitDeferred()
    return 'missing'
  }

  /** Remove queue rows for versions already in library — avoids stuck "downloading" UI. */
  private reconcileOwnedInQueue(): boolean {
    const removeIds = new Set<string>()
    for (const item of this.items) {
      if (!item.versionId) continue
      if (item.status !== 'queued' && item.status !== 'downloading') continue
      if (!inventory.hasVersion(item.versionId)) continue
      if (item.status === 'downloading') {
        this.downloadService.cancel(item.versionId)
      }
      removeIds.add(item.id)
      inventory.removeDeferredDownload(item.versionId)
    }
    if (!removeIds.size) return false
    this.items = this.items.filter((i) => !removeIds.has(i.id))
    return true
  }

  /** Drop banned models and duplicate failed rows — never drop queued/downloading/deferred. */
  private pruneQueue(): void {
    const seenTerminal = new Set<number>()
    this.items = this.items.filter((i) => {
      if (inventory.isForgotten(i.modelId, i.versionId)) return false
      if (inventory.isModelDownloadBlocked(i.modelId)) return false
      if (i.status === 'skipped' || i.status === 'done') return false
      if (i.status === 'queued' || i.status === 'downloading' || i.status === 'deferred') return true
      if (i.status !== 'failed') return true
      if (!i.versionId) return true
      if (seenTerminal.has(i.versionId)) return false
      seenTerminal.add(i.versionId)
      return true
    })
  }

  /** Update preview on deferred / queued rows after async enrich (EA often has no images). */
  patchItemPreviewUrl(versionId: number, previewUrl: string): boolean {
    if (!versionId || !previewUrl.trim()) return false
    let changed = false
    for (const item of this.items) {
      if (item.versionId !== versionId) continue
      if (item.previewUrl === previewUrl) continue
      item.previewUrl = previewUrl
      changed = true
    }
    if (changed) {
      this.schedulePersist()
      this.broadcast()
    }
    return changed
  }

  /** Save early-access model — stays in queue as planned download until access is available. */
  deferEarlyAccess(params: {
    modelId: number
    versionId: number
    modelName: string
    versionName?: string
    modelType: string
    routingTag: string
    previewUrl?: string
    reason: string
    earlyAccessEndsAt?: string
    civitaiTags?: string[]
    downloadCount?: number
    thumbsUpCount?: number
    baseModel?: string
  }): boolean {
    if (inventory.isForgotten(params.modelId, params.versionId)) return false
    if (inventory.hasVersion(params.versionId)) return false
    if (this.hasActiveItem(params.versionId)) return false

    const settings = getSettings()
    const tagRules = getTagRules()
    const outputFolder = resolveModelOutputFolder({
      loraFolder: settings.loraOutputFolder,
      checkpointFolder: settings.checkpointOutputFolder,
      modelType: params.modelType,
      routingTag: params.routingTag || undefined,
      tagRules
    })

    const now = new Date().toISOString()
    inventory.upsertDeferredDownload({
      modelId: params.modelId,
      versionId: params.versionId,
      modelName: params.modelName,
      versionName: params.versionName,
      modelType: params.modelType,
      routingTag: params.routingTag,
      previewUrl: params.previewUrl,
      outputFolder,
      reason: params.reason,
      failureKind: 'early_access',
      lastAttemptAt: now,
      earlyAccessEndsAt: params.earlyAccessEndsAt,
      civitaiTags: params.civitaiTags,
      downloadCount: params.downloadCount,
      thumbsUpCount: params.thumbsUpCount,
      baseModel: params.baseModel,
      deferredSource: 'harvest'
    })

    const previewUrl =
      inventory.backfillDeferredPreviewForVersion(params.versionId) ?? params.previewUrl

    this.items.push({
      id: randomUUID(),
      modelId: params.modelId,
      versionId: params.versionId,
      modelName: params.modelName,
      slug: '',
      previewUrl,
      routingTag: params.routingTag,
      modelType: params.modelType,
      baseModel: params.baseModel,
      civitaiTags: params.civitaiTags,
      status: 'deferred',
      bytesReceived: 0,
      totalBytes: 0,
      phase: 'model',
      speedBps: 0,
      queuedAt: now,
      outputFolder,
      reason: params.reason,
      failureKind: 'early_access'
    })

    this.emitDeferred()
    this.broadcast()
    return true
  }

  private emitDeferred(): void {
    sendToRenderer(this.getWindow, 'deferred:versions', inventory.getAllDeferredDownloads())
  }

  private markDeferredForRetry(item: DownloadQueueItem, message: string): void {
    if (this.accessRunIds.has(item.id) && !item.accessGrantedAt) {
      item.completedAt = new Date().toISOString()
      this.settleAccessAttempt(item, inventory.getDeferredDownload(item.versionId), null, message)
      return
    }
    if (
      !item.manual &&
      item.versionId &&
      inventory.isVersionAutoDownloadBlocked(item.versionId)
    ) {
      this.items = this.items.filter((i) => i.id !== item.id)
      inventory.removeDeferredDownload(item.versionId)
      this.schedulePersist()
      return
    }
    const now = new Date().toISOString()
    item.status = 'deferred'
    setItemReason(item, message)
    item.failureKind = 'interrupted'
    item.completedAt = now
    item.speedBps = 0
    inventory.upsertDeferredDownload({
      modelId: item.modelId,
      versionId: item.versionId,
      modelName: item.modelName,
      modelType: item.modelType,
      routingTag: item.routingTag,
      previewUrl: item.previewUrl,
      outputFolder: item.outputFolder,
      reason: message,
      failureKind: 'interrupted',
      lastAttemptAt: now,
      civitaiTags: item.civitaiTags,
      baseModel: item.baseModel,
      deferredSource: this.deferredSourceForItem(item)
    })
    this.emitDeferred()
    this.log?.('warn', activityMessage('willRetryAuto', { name: item.modelName, reason: activityReason(message) }))
    this.scheduleQuickRetry()
  }

  /** Re-queue stalled/interrupted rows only (never gated by Early-access auto-retry setting). */
  private requeueInterruptedDownloads(): number {
    let count = 0
    for (const item of this.items) {
      if (item.status !== 'deferred' || item.failureKind !== 'interrupted') continue
      // Legacy rows: "not ready" was mis-tagged as interrupted and thrashed the strip every 12s.
      if (/not ready for download/i.test(item.reason ?? '')) {
        item.failureKind = 'rate_limit'
        if (item.versionId) {
          const d = inventory.getDeferredDownload(item.versionId)
          if (d) {
            inventory.upsertDeferredDownload({
              ...d,
              failureKind: 'rate_limit',
              reason: item.reason ?? d.reason,
              bumpAttempt: false
            })
          }
        }
        continue
      }
      if (inventory.isModelDownloadBlocked(item.modelId)) {
        this.items = this.items.filter((i) => i.id !== item.id)
        if (item.versionId) inventory.removeDeferredDownload(item.versionId)
        continue
      }
      // Model Details / Browse version Ban (forgotten) or Updates Skip — do not flash back into strip.
      if (item.versionId && inventory.isVersionAutoDownloadBlocked(item.versionId)) {
        this.items = this.items.filter((i) => i.id !== item.id)
        inventory.removeDeferredDownload(item.versionId)
        continue
      }
      if (item.versionId && inventory.hasVersion(item.versionId)) {
        this.items = this.items.filter((i) => i.id !== item.id)
        inventory.removeDeferredDownload(item.versionId)
        continue
      }
      if (item.versionId) inventory.removeDeferredDownload(item.versionId)
      item.status = 'queued'
      item.accessChecked = false
      item.downloadReady = false
      setItemReason(item, undefined)
      item.failureKind = undefined
      item.bytesReceived = 0
      item.totalBytes = 0
      item.phase = 'model'
      item.speedBps = 0
      item.completedAt = undefined
      item.startedAt = undefined
      count++
    }
    return count
  }

  private scheduleQuickRetry(): void {
    // Interrupted/stalled transfers must retry even when "auto-retry Early access" is off.
    if (this.quickRetryTimer) return
    this.quickRetryTimer = setTimeout(() => {
      this.quickRetryTimer = null
      const n = this.requeueInterruptedDownloads()
      const extra = this.requeueRetryableFailed()
      const total = n + extra
      if (total > 0) {
        this.log?.('info', activityMessage('retryingInterrupted', { total }))
        this.broadcast()
        if (!this.paused) void this.pump()
      }
    }, 12_000)
  }

  private tickAutoRetries(): void {
    // Recover misclassified failed rows (login HTML / not-found) without waiting for restart.
    const reclassified = this.reclassifyStuckFailures()
    if (reclassified > 0) {
      this.log?.('info', activityMessage('movedStuck', { count: reclassified }))
      this.schedulePersist()
      this.broadcast({ forceMaintain: true })
    }
    // Deferred/early-access is owned by peek loop + early-access watcher (peek interval).
    // This tick only recovers retryable failed rows so we do not double-scan deferred every few seconds.
    if (this.paused) return
    if (!this.items.some((i) => i.status === 'failed')) return
    const fromFailed = this.requeueRetryableFailed()
    if (fromFailed > 0) {
      this.log?.('info', activityMessage('autoRetryFailed', { count: fromFailed }))
      this.broadcast({ forceMaintain: true })
      void this.pump()
    }
  }

  /** Move failed rows with retryable errors back to the front of the queue. */
  private requeueRetryableFailed(): number {
    const hasApiKey = Boolean(getSettings().apiKey?.trim())
    let count = 0
    for (const item of [...this.items]) {
      if (item.status !== 'failed') continue
      const reason = item.reason ?? ''
      if (!isRetryableDownloadError(reason)) continue
      if (inventory.isModelDownloadBlocked(item.modelId)) {
        this.items = this.items.filter((i) => i.id !== item.id)
        if (item.versionId) inventory.removeDeferredDownload(item.versionId)
        continue
      }
      if (item.versionId && inventory.isVersionAutoDownloadBlocked(item.versionId)) {
        this.items = this.items.filter((i) => i.id !== item.id)
        inventory.removeDeferredDownload(item.versionId)
        continue
      }
      if (item.versionId) {
        const d = inventory.getDeferredDownload(item.versionId)
        if (d && !shouldAutoRetryDeferred(d, hasApiKey)) continue
        inventory.removeDeferredDownload(item.versionId)
      }
      item.status = 'queued'
      item.accessChecked = false
      item.downloadReady = false
      setItemReason(item, undefined)
      item.failureKind = undefined
      item.bytesReceived = 0
      item.totalBytes = 0
      item.phase = 'model'
      item.speedBps = 0
      item.completedAt = undefined
      item.startedAt = undefined
      const idx = this.items.findIndex((i) => i.id === item.id)
      if (idx >= 0) {
        this.items.splice(idx, 1)
        this.items.push(item)
      }
      count++
    }
    return count
  }

  /** A full disk pauses the queue; the row stays queued so Resume retries it. */
  private pauseForFullDisk(item: DownloadQueueItem, reason: string): void {
    item.status = 'queued'
    setItemReason(item, reason)
    item.failureKind = undefined
    item.accessChecked = false
    item.downloadReady = false
    item.bytesReceived = 0
    item.totalBytes = 0
    item.speedBps = 0
    item.phase = 'model'
    item.startedAt = undefined
    item.completedAt = undefined
    this.paused = true
    this.pauseCause = 'diskFull'
    this.disarmAllAccess('disk_full')
    if (!this.diskFullLogged) {
      this.diskFullLogged = true
      this.log?.('error', activityMessage('downloadsPausedReason', { reason: activityReason(reason) }))
    }
    this.schedulePersist()
  }

  private checkIdle(): void {
    const busy = this.items.some((i) => i.status === 'queued' || i.status === 'downloading')
    if (!busy) {
      this.onAllIdle?.()
      sendToRenderer(this.getWindow, 'app:status', 'idle')
    }
    this.onNoticeState?.()
  }

  private async pump(): Promise<void> {
    // After a 429 nothing new starts — normal picks, Download now and waiting access attempts alike.
    if (this.isRateLimited()) return
    if (this.accessArmed.size) {
      if (checkConfiguredOutputFoldersReachable().ok) this.startArmedAccess()
      else if (this.disarmAllAccess('unavailable')) this.broadcast()
    }
    const pausedImmediateOnly = this.paused && this.hasRunImmediateQueued()
    if (this.paused && !pausedImmediateOnly) return
    const reach = checkConfiguredOutputFoldersReachable()
    if (!reach.ok) {
      this.paused = true
      if (!pausedImmediateOnly && this.outputFoldersSet()) this.pauseCause = 'outputMissing'
      if (!this.storageBlockedLogged) {
        this.storageBlockedLogged = true
        this.log?.('error', activityMessage('reason', { text: reach.message }))
      }
      this.broadcast()
      this.onNoticeState?.()
      return
    }
    const concurrency = Math.max(1, getSettings().downloadConcurrency)
    while (!this.paused || pausedImmediateOnly) {
      const busy = this.items.filter((i) => i.status === 'downloading').length
      if (busy >= concurrency) break
      const pool = this.paused
        ? this.items.filter((i) => i.runImmediate && i.status === 'queued' && !this.accessArmed.has(i.id))
        : this.accessArmed.size
          ? this.items.filter((i) => !this.accessArmed.has(i.id))
          : this.items
      const next = pickNextQueuedItem(
        pool,
        (id) => inventory.isModelDownloadBlocked(id),
        (vid) => inventory.isVersionAutoDownloadBlocked(vid)
      )
      if (!next || this.runningIds.has(next.id)) break
      this.active++
      void this.runOne(next).finally(() => {
        this.active--
        if (next.runImmediate) next.runImmediate = false
        // A settled download frees a slot — let Harvest refill now, not only when the queue is empty.
        this.onQueueMutated?.()
        void this.pump()
      })
      if (this.paused && !this.hasRunImmediateQueued()) break
    }
  }

  private async runOne(item: DownloadQueueItem, options: { accessOverride?: boolean } = {}): Promise<void> {
    if (this.runningIds.has(item.id)) return
    this.runningIds.add(item.id)
    // Access mode: the user's click, or a grant Civitai gave this item earlier in this session.
    const accessRun = options.accessOverride === true || Boolean(item.accessGrantedAt)
    if (accessRun) this.accessRunOpen.add(item.id)
    // Terminal outcome for exits that do not pass settleAccessAttempt.
    let accessEnd: AccessTerminal | null = null
    const runStartedAt = this.now()

    const stillInQueue = () => this.items.some((i) => i.id === item.id)

    const itemMeta = (): ActivityLogMeta => ({
      modelId: item.modelId,
      versionId: item.versionId > 0 ? item.versionId : undefined
    })
    const logItem = (level: ActivityEntry['level'], text: ActivityText) => {
      this.log?.(level, text, itemMeta())
    }
    const itemLabel = () => {
      const rec = item.versionId > 0 ? inventory.getVersion(item.versionId) : null
      const parts = [item.modelName]
      if (rec?.baseModel?.trim()) parts.push(rec.baseModel.trim())
      parts.push(`#${item.modelId}`)
      return parts.join(' · ')
    }

    let stallCheck: ReturnType<typeof setInterval> | undefined

    try {
      if (inventory.isForgotten(item.modelId, item.versionId) || inventory.isMissingUnavailable(item.modelId)) {
        this.items = this.items.filter(row => row.id !== item.id)
        this.broadcast()
        this.checkIdle()
        return
      }
      if (
        !item.manual &&
        item.versionId &&
        inventory.isVersionAutoDownloadBlocked(item.versionId)
      ) {
        inventory.removeDeferredDownload(item.versionId)
        this.items = this.items.filter((i) => i.id !== item.id)
        this.broadcast()
        this.checkIdle()
        return
      }

      if (item.versionId && inventory.hasVersion(item.versionId)) {
        accessEnd = { outcome: 'stopped', reason: 'owned' }
        inventory.removeDeferredDownload(item.versionId)
        logItem('info', activityMessage('skipInLibrary', { item: itemLabel() }))
        this.noteAutoQueueCooldown(item.versionId)
        this.items = this.items.filter((i) => i.id !== item.id)
        this.broadcast()
        this.checkIdle()
        return
      }

      const stored = item.versionId ? inventory.getDeferredDownload(item.versionId) : null
      if (!accessRun && stored && isAwaitingAccessFailureKind(stored.failureKind) &&
        !shouldAutoRetryDeferred(stored, Boolean(getSettings().apiKey))) {
        // A stale queued snapshot must not turn a known access gate into an HTTP attempt.
        this.syncDeferredInQueue()
        this.broadcast()
        this.emitDeferred()
        this.checkIdle()
        return
      }
      // An access attempt keeps the row until Civitai gives a definitive answer.
      if (item.versionId && !accessRun) inventory.removeDeferredDownload(item.versionId)

      if (item.status !== 'queued') {
        return
      }
      if (accessRun) this.accessRunIds.add(item.id)
      let confirmed = false
      const onGranted = () => {
        const first = !item.accessGrantedAt
        item.accessGrantedAt = new Date().toISOString()
        this.accessRefusedUntil.delete(item.versionId)
        if (first) this.sendAccessOutcome({ versionId: item.versionId, itemId: item.id, outcome: 'granted' })
        if (confirmed || !stored) return
        confirmed = inventory.confirmDeferredAccessUnlocked(item.versionId, stored)
        if (confirmed) this.emitDeferred()
      }

      item.status = 'downloading'
      item.origin ??= inventory.isModelOwned(item.modelId) ? 'updates' : 'browse'
      item.downloadReady ??= false
      item.downloadedFromNetwork = false
      item.accessChecked = false
      item.bytesReceived = 0
      item.totalBytes = 0
      item.phase = 'model'
      item.speedBps = 0
      item.startedAt = new Date().toISOString()
      this.log?.('info', activityMessage('downloading', { item: itemLabel() }), itemMeta())
      this.broadcast()
      if (accessRun) this.sendAccessOutcome({ versionId: item.versionId, itemId: item.id, outcome: 'started' })

      let lastBytes = 0
      let lastTime = Date.now()
      let lastProgressAt = Date.now()

      let loggedMode = false

      // Zero-byte window must cover API resolve + CDN redirect under crawl load (was 90s —
      // false "stalled" while still fetching metadata). After bytes flow, 10 min idle = hung.
      stallCheck = setInterval(() => {
        if (item.status !== 'downloading') return
        const idleMs = Date.now() - lastProgressAt
        const limitMs =
          item.bytesReceived === 0 && (item.phase === 'model' || !item.phase)
            ? 4 * 60 * 1000
            : 10 * 60 * 1000
        if (idleMs < limitMs) return
        logItem('warn', activityMessage('noProgressRetry', { item: itemLabel() }))
        if (item.versionId) this.downloadService.cancel(item.versionId)
        this.downloadService.cancelByModelId(item.modelId)
        this.markDeferredForRetry(
          item,
          item.bytesReceived === 0
            ? 'Download stalled (no progress)'
            : 'Download stalled (no progress for 10 minutes)'
        )
        this.broadcast()
        this.checkIdle()
        // The stalled transfer promise may never return; a waiting access attempt still gets the slot.
        if (this.accessArmed.size) void this.pump()
      }, 60_000)

      try {
        const onProgress = (p: DownloadProgress) => {
          // Pause / cancel may have re-queued this item — ignore late transfer ticks.
          if (item.status !== 'downloading') return
          lastProgressAt = Date.now()
          const now = Date.now()
          if (p.phase === 'model') {
            const dt = (now - lastTime) / 1000
            if (dt > 0.5 && p.bytesReceived >= lastBytes) {
              const speed = (p.bytesReceived - lastBytes) / dt
              if (speed > 0) {
                item.speedBps = item.speedBps > 0 ? item.speedBps * 0.65 + speed * 0.35 : speed
              }
              lastBytes = p.bytesReceived
              lastTime = now
            }
          }

          if (!loggedMode && p.connections && p.transferMode) {
            loggedMode = true
            item.connections = p.connections
            item.transferMode = p.transferMode
            const modeLabel =
              p.transferMode === 'multipart'
                ? activityPart('transferMultipart', { connections: p.connections ?? 0 })
                : activityPart('transferSingle')
            logItem('info', activityMessage('transferMode', { item: itemLabel(), mode: modeLabel }))
          }

          const metadataBefore = `${item.modelId}|${item.versionId}|${item.modelName}|${item.slug}|${item.routingTag}`
          item.modelId = p.modelId
          item.versionId = p.versionId
          item.modelName = p.modelName || item.modelName
          item.slug = p.slug
          const previewChanged = Boolean(p.previewUrl && p.previewUrl !== item.previewUrl)
          item.previewUrl = p.previewUrl || item.previewUrl
          item.routingTag = p.routingTag || item.routingTag
          const metadataChanged = metadataBefore !== `${item.modelId}|${item.versionId}|${item.modelName}|${item.slug}|${item.routingTag}`
          const wasReady = item.downloadReady === true
          const hadAccess = item.accessChecked === true
          if (p.downloadReady || (p.phase === 'model' && p.bytesReceived > 0)) item.downloadReady = true
          if (p.phase === 'model' && p.bytesReceived > 0) item.accessChecked = true
          if (p.bytesReceived >= item.bytesReceived) {
            item.bytesReceived = p.bytesReceived
          }
          if (p.totalBytes > 0) item.totalBytes = p.totalBytes
          item.phase = p.phase
          // Readiness changes badge membership immediately; byte ticks go out as throttled
          // `download:progress` deltas. Metadata the delta does not carry (ids, name, slug,
          // folder tag) makes that throttled send a full state, not persisted.
          if (previewChanged || (!wasReady && item.downloadReady) || (!hadAccess && item.accessChecked)) this.emitQueueState()
          else this.broadcastProgress(item, metadataChanged)
        }

      const result = await this.downloadService.downloadModel(
        {
          modelId: item.modelId,
          versionId: item.versionId || undefined,
          fileId: item.fileId,
          routingTag: item.routingTag || undefined,
          modelName: item.modelName,
          modelType: item.modelType,
          author: item.author,
          sourceDomain: item.sourceDomain,
          previewUrl: item.previewUrl,
          allowTagSkip: item.manual === true,
          force: false,
          ...(accessRun ? { accessOverride: true } : {})
        },
        onProgress,
        item.id,
        accessRun ? { onGranted } : undefined
      )

      // Before the early returns: a 429 for a cancelled or removed item still limits the account.
      if (isRateLimitedDownload(result)) this.noteRateLimited()
      if (!stillInQueue()) return
      if (item.status !== 'downloading') return

      if (accessRun) {
        accessEnd = result.status === 'downloaded'
          ? { outcome: 'downloaded' }
          : result.status === 'skipped'
            ? { outcome: 'stopped', reason: 'skipped' }
            : isDiskFullFailure(result.reason ?? '')
              ? { outcome: 'stopped', reason: 'disk_full' }
              : { outcome: 'stopped' }
      }
      item.completedAt = new Date().toISOString()
      item.versionId = result.versionId || item.versionId
      if (result.slug) item.slug = result.slug
      // The last answer of the Civitai link request decides: a later refusal revokes the grant.
      if (accessRun && result.accessOutcome) item.accessGrantedAt = undefined
      // A 401/403 from the download route is a refusal too; metadata "public" must not clear it.
      if (result.accessOutcome && isAwaitingAccessFailureKind(result.accessOutcome.kind)) {
        this.noteAccessRefused(item.versionId, result.accessOutcome.deadline, result.accessOutcome.kind !== 'early_access')
      }

      if (accessRun && !item.accessGrantedAt && result.status !== 'downloaded' && result.status !== 'skipped' &&
        !isDiskFullFailure(result.reason ?? '')) {
        this.settleAccessAttempt(item, stored, result)
      } else if (result.status === 'downloaded') {
        // One "Downloads paused — not enough free space" line per full-disk episode, not per auto-resume.
        if (result.downloadedFromNetwork) this.diskFullLogged = false
        // Only a run that began after the last wait proves the limit is gone, not one from before it.
        if (result.downloadedFromNetwork && runStartedAt >= this.rateLimitEndedAt && !this.isRateLimited()) {
          this.rateLimitStrikes = 0
        }
        item.status = 'done'
        item.phase = 'done'
        item.downloadedFromNetwork = result.downloadedFromNetwork === true
        if (item.downloadedFromNetwork && item.versionId > 0) this.sessionDownloadedVersionIds.add(item.versionId)
        this.sessionFailedKeys.delete(item.versionId > 0 ? item.versionId : item.id)
        if (item.versionId) this.noteAutoQueueCooldown(item.versionId)
        const deferredEntry = inventory.getDeferredDownload(item.versionId)
        inventory.removeDeferredDownload(item.versionId)
        this.emitDeferred()
        clearMissingModel(this.getWindow, item.modelId)
        if (deferredEntry?.failureKind === 'early_access' && deferredEntry.deferredAt && item.completedAt) {
          const wait = formatWaitDuration(deferredEntry.deferredAt, item.completedAt)
          logItem(
            'success',
            activityMessage('downloadedAfterWait', {
              item: itemLabel(),
              wait,
              seen: new Date(deferredEntry.deferredAt).toLocaleString()
            })
          )
        } else if (result.reason?.includes('Linked existing')) {
          logItem('success', activityMessage('itemReason', { item: itemLabel(), reason: activityReason(result.reason) }))
        } else if (result.reason) {
          logItem('warn', activityMessage('itemReason', { item: itemLabel(), reason: activityReason(result.reason) }))
        } else {
          logItem('success', activityMessage('downloaded', { item: itemLabel() }))
        }

        // Offer pack siblings / other versions on Updates before pruning the strip row.
        if (item.modelId > 0) {
          this.onDownloaded?.({
            modelId: item.modelId,
            versionId: item.versionId,
            sourceDomain: item.sourceDomain
          })
        }

        // Emit done before prune so Session downloads can observe the completion (at once, not coalesced — the
        // renderer refreshes the library on `done`; a row that left from `queued` within one window would be missed).
        this.schedulePersist()
        this.sendQueueStateNow()
        if (item.downloadedFromNetwork && item.versionId > 0) {
          sendToRenderer(this.getWindow, 'download:sessionComplete', {
            versionIds: [item.versionId], sessionDownloadCount: this.sessionDownloadedVersionIds.size
          })
        }
        this.items = this.items.filter((i) => i.id !== item.id)
        this.broadcast()
      } else if (result.status === 'deferred') {
        const priorDeferred =
          item.versionId > 0 ? inventory.getDeferredDownload(item.versionId) : null
        const fromEarlyAccess =
          result.failureKind === 'early_access' ||
          item.failureKind === 'early_access' ||
          priorDeferred?.failureKind === 'early_access'
        item.status = 'deferred'
        setItemReason(item, result)
        item.failureKind = result.failureKind
        inventory.upsertDeferredDownload({
          modelId: item.modelId,
          versionId: item.versionId,
          modelName: item.modelName,
          modelType: item.modelType,
          routingTag: item.routingTag,
          previewUrl: item.previewUrl,
          outputFolder: item.outputFolder,
          reason: result.reason ?? 'Awaiting access',
          failureKind: result.failureKind ?? 'auth',
          lastAttemptAt: item.completedAt,
          earlyAccessEndsAt: result.earlyAccessEndsAt,
          civitaiTags: item.civitaiTags ?? priorDeferred?.civitaiTags,
          baseModel: item.baseModel ?? priorDeferred?.baseModel,
          deferredSource: item.manual
            ? 'manual'
            : priorDeferred?.deferredSource ?? this.deferredSourceForItem(item)
        })
        this.emitDeferred()
        if (result.failureKind === 'not_found') {
          await this.applyNotFoundDisposition(item, {
            reason: result.reason ?? 'Not found on Civitai',
            fromEarlyAccess,
            priorDeferred,
            earlyAccessEndsAt: result.earlyAccessEndsAt
          })
          this.emitDeferred()
        }
        logItem('warn', downloadOutcomeLine('keptForRetry', itemLabel(), item.reason))
        if (item.failureKind === 'interrupted') this.scheduleQuickRetry()
      } else if (result.status === 'skipped') {
        const reason = result.reason ?? 'Skipped'
        if (result.civitaiTags?.length) item.civitaiTags = result.civitaiTags
        const quiet = result.failureKind === 'not_found' ||
          /already in inventory|already exists|excluded from downloads|Blocked by (paused|banned) tag/i.test(
            reason
          )
        if (quiet) {
          if (item.versionId) this.noteAutoQueueCooldown(item.versionId)
          logItem('info', downloadOutcomeLine('skipItem', itemLabel(), result.reason))
          this.items = this.items.filter((i) => i.id !== item.id)
        } else {
          item.status = 'failed'
          this.sessionFailedKeys.add(item.versionId > 0 ? item.versionId : item.id)
          setItemReason(item, reason)
          item.completedAt = new Date().toISOString()
          if (item.versionId) this.noteAutoQueueCooldown(item.versionId)
          logItem('warn', downloadOutcomeLine('skippedItem', itemLabel(), item.reason, result.reason))
        }
      } else {
        const rawReason = result.reason ?? ''
        const classified = classifyDownloadFailure(rawReason)
        if (isDiskFullFailure(rawReason)) {
          this.pauseForFullDisk(item, rawReason)
        } else if (isInvalidModelFileFailure(rawReason)) {
          this.moveInvalidFileToIncomplete(item, rawReason)
        } else if (classified.defer && classified.kind) {
          const priorDeferred =
            item.versionId > 0 ? inventory.getDeferredDownload(item.versionId) : null
          const refined = await this.downloadService.refineDeferredFailure(
            item.versionId,
            classified
          )
          const fromEarlyAccess =
            refined.kind === 'early_access' ||
            classified.kind === 'early_access' ||
            item.failureKind === 'early_access' ||
            priorDeferred?.failureKind === 'early_access'
          item.status = 'deferred'
          setItemReason(item, refined)
          item.failureKind = refined.kind!
          inventory.upsertDeferredDownload({
            modelId: item.modelId,
            versionId: item.versionId,
            modelName: item.modelName,
            modelType: item.modelType,
            routingTag: item.routingTag,
            previewUrl: item.previewUrl,
            outputFolder: item.outputFolder,
            reason: refined.reason,
            failureKind: refined.kind!,
            lastAttemptAt: item.completedAt ?? new Date().toISOString(),
            earlyAccessEndsAt: refined.earlyAccessEndsAt,
            civitaiTags: item.civitaiTags ?? priorDeferred?.civitaiTags,
            baseModel: item.baseModel ?? priorDeferred?.baseModel,
            deferredSource: item.manual
              ? 'manual'
              : priorDeferred?.deferredSource ?? this.deferredSourceForItem(item)
          })
          this.emitDeferred()
          if (refined.kind === 'not_found' || classified.kind === 'not_found') {
            await this.applyNotFoundDisposition(item, {
              reason: refined.reason,
              fromEarlyAccess,
              priorDeferred,
              earlyAccessEndsAt: refined.earlyAccessEndsAt
            })
            this.emitDeferred()
          }
          logItem('warn', downloadOutcomeLine('keptForRetry', itemLabel(), item.reason, refined.reason))
          this.scheduleQuickRetry()
        } else if (isRetryableDownloadError(rawReason)) {
          this.markDeferredForRetry(item, humanizeDownloadError(rawReason))
        } else {
          item.status = 'failed'
          this.sessionFailedKeys.add(item.versionId > 0 ? item.versionId : item.id)
          setItemReason(item, result)
          if (item.versionId) this.noteAutoQueueCooldown(item.versionId)
          logItem('error', downloadOutcomeLine('failedItem', itemLabel(), result.reason))
        }
      }

      this.broadcast()
      this.checkIdle()
    } catch (err) {
      const aborted =
        (err instanceof Error && err.name === 'AbortError') ||
        (err instanceof DOMException && err.name === 'AbortError')
      const rawMessage = aborted
        ? 'Banned'
        : err instanceof Error
          ? err.message
          : String(err)
      if (!aborted && isRateLimitedDownload({ status: 'failed', reason: rawMessage })) this.noteRateLimited()
      if (!stillInQueue()) return
      if (item.status !== 'downloading') return

      const message = humanizeDownloadError(rawMessage, aborted)
      item.completedAt = new Date().toISOString()
      if (accessRun) {
        accessEnd = !aborted && isDiskFullFailure(rawMessage)
          ? { outcome: 'stopped', reason: 'disk_full' }
          : aborted ? { outcome: 'stopped', reason: 'cancelled' } : { outcome: 'stopped' }
      }

      if (!aborted && isDiskFullFailure(rawMessage)) {
        this.pauseForFullDisk(item, message)
      } else if (accessRun && !item.accessGrantedAt) {
        this.settleAccessAttempt(item, stored, null, message)
      } else if (!aborted && isInterruptedDownload(rawMessage)) {
        item.status = 'deferred'
        setItemReason(item, message)
        item.failureKind = 'interrupted'
        inventory.upsertDeferredDownload({
          modelId: item.modelId,
          versionId: item.versionId,
          modelName: item.modelName,
          modelType: item.modelType,
          routingTag: item.routingTag,
          previewUrl: item.previewUrl,
          outputFolder: item.outputFolder,
          reason: message,
          failureKind: 'interrupted',
          lastAttemptAt: item.completedAt,
          civitaiTags: item.civitaiTags
        })
        this.emitDeferred()
        logItem('warn', activityMessage('keptForRetry', { item: itemLabel(), reason: activityReason(message) }))
        this.scheduleQuickRetry()
      } else if (!aborted) {
        const classified = classifyDownloadFailure(rawMessage)
        if (isInvalidModelFileFailure(rawMessage)) {
          this.moveInvalidFileToIncomplete(item, rawMessage)
        } else if (classified.defer && classified.kind) {
          const priorDeferred =
            item.versionId > 0 ? inventory.getDeferredDownload(item.versionId) : null
          const refined = await this.downloadService.refineDeferredFailure(
            item.versionId,
            classified
          )
          const fromEarlyAccess =
            refined.kind === 'early_access' ||
            classified.kind === 'early_access' ||
            item.failureKind === 'early_access' ||
            priorDeferred?.failureKind === 'early_access'
          item.status = 'deferred'
          setItemReason(item, refined)
          item.failureKind = refined.kind!
          inventory.upsertDeferredDownload({
            modelId: item.modelId,
            versionId: item.versionId,
            modelName: item.modelName,
            modelType: item.modelType,
            routingTag: item.routingTag,
            previewUrl: item.previewUrl,
            outputFolder: item.outputFolder,
            reason: refined.reason,
            failureKind: refined.kind!,
            lastAttemptAt: item.completedAt,
            earlyAccessEndsAt: refined.earlyAccessEndsAt,
            civitaiTags: item.civitaiTags ?? priorDeferred?.civitaiTags,
            baseModel: item.baseModel ?? priorDeferred?.baseModel,
            deferredSource: item.manual
              ? 'manual'
              : priorDeferred?.deferredSource ?? this.deferredSourceForItem(item)
          })
          this.emitDeferred()
          if (refined.kind === 'not_found' || classified.kind === 'not_found') {
            await this.applyNotFoundDisposition(item, {
              reason: refined.reason,
              fromEarlyAccess,
              priorDeferred,
              earlyAccessEndsAt: refined.earlyAccessEndsAt
            })
            this.emitDeferred()
          }
          logItem('warn', downloadOutcomeLine('keptForRetry', itemLabel(), item.reason, refined.reason))
          this.scheduleQuickRetry()
        } else if (isRetryableDownloadError(rawMessage)) {
          this.markDeferredForRetry(item, message)
        } else {
          item.status = 'failed'
          this.sessionFailedKeys.add(item.versionId > 0 ? item.versionId : item.id)
          setItemReason(item, message)
          if (item.versionId) this.noteAutoQueueCooldown(item.versionId)
          logItem('error', activityMessage('failedItem', { item: itemLabel(), reason: activityReason(message) }))
        }
      }

      this.broadcast()
      this.checkIdle()
      } finally {
        if (stallCheck) clearInterval(stallCheck)
      }
    } finally {
      this.runningIds.delete(item.id)
      this.accessRunIds.delete(item.id)
      if (accessRun) {
        this.endAccessRun(item, accessEnd ?? { outcome: 'stopped', reason: stillInQueue() ? 'cancelled' : 'removed' })
      }
    }
  }

  /**
   * End an access attempt that Civitai did not grant. The stored row changes only on a
   * definitive answer (403 Early Access, 401, 403 other); 429, network, server errors, cancel and stalls
   * leave it as it was. No automatic retry: the next attempt is the user's.
   */
  private settleAccessAttempt(
    item: DownloadQueueItem,
    stored: DeferredDownload | null,
    result: DownloadResult | null,
    message?: string
  ): void {
    const kind = result?.accessOutcome?.kind
    const now = item.completedAt ?? new Date().toISOString()
    const writeRow = (fields: Pick<DeferredDownload, 'reason' | 'failureKind' | 'earlyAccessEndsAt'>) => {
      inventory.upsertDeferredDownload({
        modelId: item.modelId,
        versionId: item.versionId,
        modelName: item.modelName,
        versionName: item.versionName,
        modelType: item.modelType,
        routingTag: item.routingTag,
        previewUrl: item.previewUrl,
        outputFolder: item.outputFolder,
        civitaiTags: item.civitaiTags,
        baseModel: item.baseModel,
        ...stored,
        // An attempt is the user's click, so a harvest row becomes manual too.
        deferredSource: 'manual',
        ...fields,
        lastAttemptAt: now,
        attemptCount: (stored?.attemptCount ?? 0) + 1,
        bumpAttempt: true,
        clearAccessConfirmation: true
      })
    }
    if (kind === 'early_access') {
      const endsAt = result?.accessOutcome?.deadline ?? stored?.earlyAccessEndsAt ?? result?.earlyAccessEndsAt
      const reason = earlyAccessReason(endsAt)
      writeRow({ reason: reason.reason, failureKind: 'early_access', earlyAccessEndsAt: endsAt })
      setItemReason(item, reason)
      item.failureKind = 'early_access'
    } else if (kind === 'auth' || kind === 'forbidden') {
      const failureKind = stored?.failureKind ?? kind
      writeRow({ reason: stored?.reason ?? result?.reason ?? '', failureKind, earlyAccessEndsAt: stored?.earlyAccessEndsAt })
      setItemReason(item, result ?? undefined)
      item.failureKind = failureKind
    } else {
      setItemReason(item, result ?? message)
      const fallback = result?.failureKind === 'interrupted' ? undefined : result?.failureKind
      item.failureKind = stored?.failureKind ?? fallback
    }
    item.status = 'deferred'
    item.speedBps = 0
    item.completedAt = now
    this.emitDeferred()
    this.log?.('warn', activityMessage('accessAttemptReason', {
      name: item.modelName,
      reason: item.reason != null ? activityReason(logReason(item.reason)) : activityPart('reasonNoAnswer')
    }), {
      modelId: item.modelId,
      versionId: item.versionId
    })
    // UI codes come from the answer, never from failureKind (a 401 keeps a stored early_access kind).
    let terminal: AccessTerminal
    if (kind === 'early_access') {
      const deadline = result?.accessOutcome?.deadline ?? stored?.earlyAccessEndsAt ?? result?.earlyAccessEndsAt
      terminal = deadline ? { outcome: 'not_unlocked', deadline } : { outcome: 'not_unlocked' }
    } else if (kind === 'auth' || kind === 'forbidden') terminal = { outcome: 'key' }
    else if (kind === 'rate_limited') terminal = { outcome: 'limited' }
    else if (result?.failureKind === 'not_found') terminal = { outcome: 'gone' }
    else if (result?.reasonCode === 'cancelled') terminal = { outcome: 'stopped', reason: 'cancelled' }
    else terminal = { outcome: 'no_answer' }
    this.endAccessRun(item, terminal)
    // A 429 limits the whole account: nothing waiting is sent after it.
    if (terminal.outcome === 'limited' && this.disarmAllAccess('limited')) this.broadcast()
  }

  /**
   * Stop all timers owned by this queue. Called once on app shutdown to avoid leaks across
   * reload sessions and to defuse the auto-retry interval that would otherwise fire forever.
   * Idempotent.
   */
  dispose(): void {
    if (this.retryIntervalId) {
      clearInterval(this.retryIntervalId)
      this.retryIntervalId = null
    }
    if (this.quickRetryTimer) {
      clearTimeout(this.quickRetryTimer)
      this.quickRetryTimer = null
    }
    if (this.rateLimitTimer) {
      clearTimeout(this.rateLimitTimer)
      this.rateLimitTimer = null
    }
    if (this.progressBroadcastTimer) {
      clearTimeout(this.progressBroadcastTimer)
      this.progressBroadcastTimer = null
    }
    if (this.queueSendTimer) {
      clearTimeout(this.queueSendTimer)
      this.queueSendTimer = null
    }
    this.persistTimer.cancel()
  }
}
