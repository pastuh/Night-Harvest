import type { DeferredDownload, DownloadQueueItem } from './types'
import { isAwaitingAccessFailureKind, MISSING_UNAVAILABLE_DOWNLOAD_REASON } from './download-errors'
import { isEarlyAccessActive } from './early-access'

interface DownloadPipelineContext {
  queuePaused?: boolean
  deferred?: readonly DeferredDownload[]
}

/** Waiting for access is not active download traffic, even when the unlock day is today. */
export function visibleDownloadItems(
  items: readonly DownloadQueueItem[],
  context: DownloadPipelineContext = {}
): DownloadQueueItem[] {
  const deferredByVersion = new Map((context.deferred ?? []).map(row => [row.versionId, row]))
  return items.filter(item => {
    if (item.status === 'done' || item.status === 'skipped') return false
    const row = deferredByVersion.get(item.versionId)
    // A delayed Deferred IPC cannot hide a transfer that has already received real data.
    const transferring = item.status === 'downloading' &&
      (item.accessChecked === true || item.bytesReceived > 0)
    if (!transferring && (item.reason === MISSING_UNAVAILABLE_DOWNLOAD_REASON ||
      item.failureKind === 'not_found' || row?.failureKind === 'not_found')) return false
    if (!transferring && (isAwaitingAccessFailureKind(item.failureKind) ||
      (row && (isAwaitingAccessFailureKind(row.failureKind) || isEarlyAccessActive(row.earlyAccessEndsAt))))) return false
    if (item.status === 'deferred') return item.failureKind === 'interrupted'
    if (item.status === 'failed' || transferring) return true
    // An access attempt waiting for a slot is shown on its Early access card, not here.
    if (item.accessWaiting) return false
    // Explicit manual picks can still be reviewed before the user starts a paused queue.
    if (item.status === 'queued' && item.manual && context.queuePaused) return true
    // Every waiting or starting row is shown, Harvest and manual, so the strip stays while the queue
    // has work. Main sets accessChecked on every row it holds; a legacy snapshot without it must not flash at boot.
    return item.accessChecked !== undefined
  })
}
