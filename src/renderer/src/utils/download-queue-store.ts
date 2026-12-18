import type { DeferredDownload, DownloadQueueProgressDelta, DownloadQueueState } from '../../../shared/types'
import { visibleDownloadItems } from '../../../shared/download-pipeline'
import { isQueueTransferConfirmed } from '../../../shared/browse-access'

export type DownloadQueueSnapshot = DownloadQueueState

type Listener = () => void

let snapshot: DownloadQueueSnapshot = { items: [], paused: true }
let structureKey = ''
const queueListeners = new Set<Listener>()
const structureListeners = new Set<Listener>()

export function queueStructureKey(q: DownloadQueueSnapshot): string {
  return `${q.paused ? 1 : 0}:${q.sessionDownloadCount ?? 0}:${q.rateLimitedUntil ?? 0}:${q.items
    .map((i) => `${i.id}:${i.status}:${i.versionId}:${i.manual ? 1 : 0}:${i.failureKind ?? ''}:${i.accessChecked ?? ''}:${i.downloadReady ?? ''}:${i.origin ?? ''}:${i.downloadedFromNetwork ?? ''}:${isQueueTransferConfirmed(i) ? 1 : 0}:${i.status === 'downloading' || i.status === 'queued' ? i.previewUrl ?? '' : ''}`)
    .join('|')}`
}

export function getDownloadQueueSnapshot(): DownloadQueueSnapshot {
  return snapshot
}

/** End of the queue-wide wait after a 429 (epoch ms), or 0 when nothing waits. */
export function getQueueRateLimitedUntil(): number {
  return snapshot.rateLimitedUntil ?? 0
}

export function getQueueStructureKey(): string {
  return structureKey
}

export function subscribeDownloadQueue(listener: Listener): () => void {
  queueListeners.add(listener)
  return () => queueListeners.delete(listener)
}

export function subscribeQueueStructure(listener: Listener): () => void {
  structureListeners.add(listener)
  return () => structureListeners.delete(listener)
}

/** Update queue; progress-only ticks notify strip subscribers, not structure subscribers. */
export function applyDownloadQueueSnapshot(next: DownloadQueueSnapshot): {
  structureChanged: boolean
} {
  const nextKey = queueStructureKey(next)
  const structureChanged = nextKey !== structureKey
  snapshot = next
  structureKey = nextKey
  for (const l of Array.from(queueListeners)) l()
  if (structureChanged) {
    for (const l of Array.from(structureListeners)) l()
  }
  return { structureChanged }
}

/**
 * Patch byte progress of downloading rows from a `download:progress` delta. The key is rebuilt
 * only when the first bytes confirm a transfer (`isQueueTransferConfirmed` is in the key). A row whose
 * bytes would go back is skipped: main never lowers bytes within a run, so that delta is older than a
 * full state applied meanwhile (for example one returned by an IPC call).
 */
export function applyDownloadQueueProgress(delta: DownloadQueueProgressDelta): void {
  if (!delta.items.length) return
  const rows = new Map(delta.items.map((row) => [row.id, row]))
  let items: DownloadQueueSnapshot['items'] | null = null
  let confirmChanged = false
  for (let index = 0; index < snapshot.items.length; index++) {
    const item = snapshot.items[index]
    const row = rows.get(item.id)
    if (!row || item.status !== 'downloading' || row.bytesReceived < item.bytesReceived) continue
    items ??= snapshot.items.slice()
    const next = { ...item, ...row }
    if (isQueueTransferConfirmed(next) !== isQueueTransferConfirmed(item)) confirmChanged = true
    items[index] = next
  }
  if (!items) return
  snapshot = { ...snapshot, items }
  if (confirmChanged) structureKey = queueStructureKey(snapshot)
  for (const l of Array.from(queueListeners)) l()
  if (confirmChanged) {
    for (const l of Array.from(structureListeners)) l()
  }
}

export function peekActivePipeline(deferred?: DeferredDownload[]): boolean {
  return visibleDownloadItems(snapshot.items, { queuePaused: snapshot.paused, deferred }).length > 0
}
