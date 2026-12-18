import type {
  AccessAttemptRejection,
  AccessAttemptRequest,
  AccessOutcomeEvent,
  AccessStopReason,
  DownloadQueueItem
} from '../../../shared/types'
import { getDownloadQueueSnapshot } from './download-queue-store'

/**
 * Per-version Buzz access state for this session (kept here, not in cards, so it survives
 * scrolling and remounts). Main sends codes only (`download:accessOutcome`); the text lives in i18n `buzz.*`.
 */
type BuzzPhase =
  | 'sent'
  | 'waiting'
  | 'asking'
  | 'unlocked'
  | 'not_unlocked'
  | 'key'
  | 'limited'
  | 'no_answer'
  | 'gone'

export type BuzzNote =
  | { kind: 'rejected'; reason: AccessAttemptRejection }
  | { kind: 'throttled'; until: number }
  | { kind: 'stopped'; reason: AccessStopReason }
  | { kind: 'error' }

interface BuzzEntry {
  phase?: BuzzPhase
  /**
   * Phase before the current attempt; a stopped attempt returns to it (`sent` → no phase, the locked line). A final
   * answer clears it.
   */
  prior?: BuzzPhase
  itemId?: string
  /** Real start of the last attempt (the main 30 s throttle counts from here). */
  startedAt?: number
  deadline?: string
  note?: BuzzNote
}

/**
 * `Try again` after the main throttle window. A 429 waits for the queue-wide wait instead
 * (`DownloadQueueState.rateLimitedUntil`, for every version).
 */
export const BUZZ_RETRY_AFTER_REFUSAL_MS = 30_000

const RESULT_PHASES = new Set<BuzzPhase>(['sent', 'not_unlocked', 'key', 'limited', 'no_answer', 'gone'])

let entries = new Map<number, BuzzEntry>()
let version = 0
const listeners = new Set<() => void>()
let unsubscribeEvents: (() => void) | null = null
let now = () => Date.now()

function emit(): void {
  version++
  for (const listener of Array.from(listeners)) listener()
}

function patch(versionId: number, next: BuzzEntry): void {
  entries = new Map(entries)
  entries.set(versionId, next)
  emit()
}

export function subscribeBuzzAccess(listener: () => void): () => void {
  ensureBuzzAccessEvents()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getBuzzEntry(versionId: number): BuzzEntry | undefined {
  return entries.get(versionId)
}

/** One subscription per renderer, made on first use. */
function ensureBuzzAccessEvents(): void {
  if (unsubscribeEvents || typeof window === 'undefined') return
  const subscribe = window.api?.onDownloadAccessOutcome
  if (typeof subscribe !== 'function') return
  unsubscribeEvents = subscribe((event) => applyAccessOutcome(event)) ?? null
}

/** Tests: reset the session state and the clock. */
export function resetBuzzAccessForTests(clock?: () => number): void {
  entries = new Map()
  now = clock ?? (() => Date.now())
  emit()
}

export function markSentToBrowser(versionId: number): void {
  const entry = entries.get(versionId) ?? {}
  patch(versionId, { ...entry, phase: 'sent', note: undefined })
}

function applyAccessOutcome(event: AccessOutcomeEvent): void {
  const entry = entries.get(event.versionId) ?? {}
  const at = now()
  switch (event.outcome) {
    case 'started':
      patch(event.versionId, { ...entry, phase: 'asking', itemId: event.itemId, startedAt: at, note: undefined })
      return
    case 'granted':
    case 'downloaded':
      patch(event.versionId, { ...entry, phase: 'unlocked', prior: undefined, itemId: event.itemId, note: undefined })
      return
    case 'not_unlocked':
      patch(event.versionId, { ...entry, phase: 'not_unlocked', prior: undefined, deadline: event.deadline ?? entry.deadline, note: undefined })
      return
    case 'limited':
    case 'key':
    case 'no_answer':
    case 'gone':
      patch(event.versionId, { ...entry, phase: event.outcome, prior: undefined, note: undefined })
      return
    case 'stopped': {
      // A transfer that Civitai already unlocked keeps its tag; the queue shows what happened next.
      if (entry.phase === 'unlocked') return
      const note: BuzzNote | undefined =
        event.reason && event.reason !== 'cancelled' && event.reason !== 'owned' ? { kind: 'stopped', reason: event.reason } : undefined
      // A stopped attempt never brings back `sent` (the browser hand-off is over); it returns to no phase (the
      // locked line).
      const phase = entry.prior === 'sent' ? undefined : entry.prior
      patch(event.versionId, { ...entry, phase, prior: undefined, itemId: undefined, note })
      return
    }
  }
}

/** The single-item click. Never called in a loop: there is no bulk access action. */
export async function requestBuzzAccess(request: AccessAttemptRequest): Promise<void> {
  const versionId = request.versionId
  const before = entries.get(versionId) ?? {}
  const prior = before.phase && RESULT_PHASES.has(before.phase) ? before.phase : before.prior
  try {
    const result = await window.api.downloadWithAccess(request)
    const entry = entries.get(versionId) ?? {}
    if (result.status === 'started') {
      // The `started` event (and even the answer) may arrive before this reply; never step back.
      if (entry.itemId === result.id && entry.phase !== 'asking') return
      patch(versionId, { ...entry, phase: 'asking', prior, itemId: result.id, startedAt: entry.startedAt ?? now(), note: undefined })
    } else if (result.status === 'queued') {
      if (entry.phase === 'asking' && entry.itemId === result.id) return
      patch(versionId, { ...entry, phase: 'waiting', prior, itemId: result.id, note: undefined })
    } else if (result.status === 'throttled') {
      // The queue-wide wait gates every version from the queue state, so `Try now` ungates this one too.
      if (result.reason === 'rate_limit') return
      patch(versionId, { ...entry, note: { kind: 'throttled', until: now() + result.retryAfterMs } })
    } else {
      patch(versionId, { ...entry, note: { kind: 'rejected', reason: result.reason } })
    }
  } catch {
    patch(versionId, { ...(entries.get(versionId) ?? {}), note: { kind: 'error' } })
  }
}

type BuzzView =
  | { state: 'locked' }
  | { state: 'sent' }
  | { state: 'waiting'; item: DownloadQueueItem }
  | { state: 'asking'; item?: DownloadQueueItem }
  | { state: 'not_unlocked' }
  | { state: 'key' }
  | { state: 'limited' }
  | { state: 'no_answer' }
  | { state: 'gone' }
  | { state: 'unlocked'; item?: DownloadQueueItem }
  /** Another queue item owns this version (normal download); the host's queue UI applies. */
  | { state: 'queue'; item: DownloadQueueItem }

const isActive = (item: DownloadQueueItem) => item.status === 'queued' || item.status === 'downloading'

/** One table from the store phase and the queue items of this version. */
export function deriveBuzzView(entry: BuzzEntry | undefined, items: readonly DownloadQueueItem[]): BuzzView {
  const mine = entry?.itemId ? items.find((item) => item.id === entry.itemId) : undefined
  const other = items.find((item) => isActive(item) && item.id !== mine?.id)
  if (other) return other.accessWaiting ? { state: 'waiting', item: other } : { state: 'queue', item: other }
  switch (entry?.phase) {
    case 'waiting':
      if (mine?.status === 'queued') return { state: 'waiting', item: mine }
      if (mine?.status === 'downloading') return { state: 'asking', item: mine }
      return { state: 'locked' }
    case 'asking':
      return mine && isActive(mine) ? { state: 'asking', item: mine } : { state: 'locked' }
    case 'unlocked':
      return { state: 'unlocked', item: mine }
    case 'sent':
    case 'not_unlocked':
    case 'key':
    case 'limited':
    case 'no_answer':
    case 'gone':
      return { state: entry.phase }
    default:
      return { state: 'locked' }
  }
}

// --- one queue item per version, without re-rendering on unrelated byte ticks ---

let indexedItems: readonly DownloadQueueItem[] | null = null
let byVersion = new Map<number, DownloadQueueItem[]>()

export function queueItemsForVersion(versionId: number): DownloadQueueItem[] {
  const items = getDownloadQueueSnapshot().items
  if (items !== indexedItems) {
    indexedItems = items
    byVersion = new Map()
    for (const item of items) {
      const list = byVersion.get(item.versionId)
      if (list) list.push(item)
      else byVersion.set(item.versionId, [item])
    }
  }
  return byVersion.get(versionId) ?? []
}

export function queueItemsKey(versionId: number): string {
  return queueItemsForVersion(versionId)
    .map((item) => {
      const percent = item.status === 'downloading' && item.totalBytes > 0
        ? Math.floor((item.bytesReceived / item.totalBytes) * 100)
        : ''
      return `${item.id}:${item.status}:${item.accessWaiting ? 1 : 0}:${percent}:${item.reasonCode ?? ''}`
    })
    .join('|')
}
