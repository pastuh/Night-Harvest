// Early access rows whose unlock date passed
// are checked with Civitai and unlock without a user action. One pass at a time for the whole app (scheduler timer,
// startup, harvest idle point and the Early access page share it); deps are injected so the runner has no Electron,
// SQLite or network of its own.
import {
  catchUpErrorKind,
  EA_CATCH_UP_BATCH,
  EA_CATCH_UP_PORTION,
  EA_ROTATION_BATCH,
  earlyAccessCatchUpSlot,
  enrichDeferredDownloads,
  isEarlyAccessRotationDue,
  selectEarlyAccessCatchUp,
  selectEarlyAccessRotation
} from '../shared/early-access'
import type { CivitaiClient } from '../shared/civitai-client'
import type { DeferredDownload } from '../shared/types'

export interface EarlyAccessCatchUpSettled {
  promoted: number
  waitingSlots: number
  needsRetry: number
}

export interface EarlyAccessCatchUpDeps {
  client: Pick<CivitaiClient, 'getVersionMini' | 'getModelVersion'>
  now?: () => number
  getRows: () => DeferredDownload[]
  /** First start of a build with the catch-up epoch (inventory_migrations). */
  epochMs: () => number
  /** Banned / blocked rows: their upsert is a no-op, so they would stay due forever. */
  isBlocked: (row: DeferredDownload) => boolean
  /**
   * Store a checked row (reason, bumped check time, date: a dropped date clears the stored one) only while the stored
   * row is still `checked` (compare-and-set, never an insert).
   */
  persist: (item: DeferredDownload, checked: DeferredDownload) => void
  confirmUnlocked: (versionId: number, checked: DeferredDownload) => boolean
  /** Compare-and-set bump of the check time; false when the row changed meanwhile. */
  touch: (versionId: number, expectedLastAttemptAt: string, at: string) => boolean
  isAccessRefused: (versionId: number) => boolean
  /** UI follow-up of a confirmed unlock (Browse card flag, preview). */
  onConfirmed?: (versionId: number, checked: DeferredDownload) => void
  /**
   * Civitai answered 404: `missing` = the row left Early access (Missing); `exists` = the model still exists (the row
   * moves to its next slot); `transient` = the follow-up was throttled (the pass stops, no check spent).
   */
  disposeNotFound: (row: DeferredDownload) => Promise<'missing' | 'exists' | 'transient'>
  settle: (versionIds: number[]) => EarlyAccessCatchUpSettled
  requeue: () => number
  /** After each portion (start downloads, refresh Browse). */
  afterPortion?: (portion: { unlocked: number[]; requeued: number }) => void
  batch?: number
  portion?: number
  /** Rotation rows (no usable date, or slots spent) added after the dated batch. */
  rotation?: number
}

export interface EarlyAccessCatchUpResult {
  /** Rows due when the pass started (all of them, not only this pass's batch). */
  due: number
  /** Rows due for the slow rotation when the pass started (all of them). */
  rotationDue: number
  checked: number
  unlocked: number[]
  settled: EarlyAccessCatchUpSettled
  requeued: number
  /** Rows that left Early access for Missing (404 and the model is gone). */
  notFound: number
  /** A network / 429 / server error ended the pass early; the rest waits for the next one. */
  stopped: boolean
  error?: string
}

let inFlight: Promise<EarlyAccessCatchUpResult> | null = null

export function isEarlyAccessCatchUpRunning(): boolean {
  return inFlight !== null
}

/**
 * Run one catch-up pass, or join the one already running (so the tab and the timer never run their
 * own unbounded enrich at the same time). `onStarted` is called only for the caller that started this pass.
 */
export function runEarlyAccessCatchUp(
  deps: EarlyAccessCatchUpDeps,
  onStarted?: (result: EarlyAccessCatchUpResult) => void
): Promise<EarlyAccessCatchUpResult> {
  if (inFlight) return inFlight
  const run = runPass(deps)
    .then((result) => {
      onStarted?.(result)
      return result
    })
    .finally(() => {
      if (inFlight === run) inFlight = null
    })
  inFlight = run
  return run
}

async function runPass(deps: EarlyAccessCatchUpDeps): Promise<EarlyAccessCatchUpResult> {
  const now = deps.now ?? Date.now
  const epoch = deps.epochMs()
  const rows = deps.getRows()
  const due = rows.filter((row) => earlyAccessCatchUpSlot(row, epoch, now()) !== null && !deps.isBlocked(row))
  // The slow rotation goes after the dated batch, in portions of its own (enrich orders a portion by check
  // time, which would put a week-old rotation row ahead of a passed date).
  const rotationDue = rows.filter((row) => isEarlyAccessRotationDue(row, epoch, now()) && !deps.isBlocked(row))
  const portionSize = Math.max(1, deps.portion ?? EA_CATCH_UP_PORTION)
  const portions = [
    selectEarlyAccessCatchUp(due, epoch, now(), deps.batch ?? EA_CATCH_UP_BATCH),
    selectEarlyAccessRotation(rotationDue, epoch, now(), deps.rotation ?? EA_ROTATION_BATCH)
  ].flatMap((list) => Array.from({ length: Math.ceil(list.length / portionSize) },
    (_, i) => list.slice(i * portionSize, (i + 1) * portionSize)))
  const result: EarlyAccessCatchUpResult = {
    due: due.length,
    rotationDue: rotationDue.length,
    checked: 0,
    unlocked: [],
    settled: { promoted: 0, waitingSlots: 0, needsRetry: 0 },
    requeued: 0,
    notFound: 0,
    stopped: false
  }
  const bump = (row: DeferredDownload): void => {
    deps.touch(row.versionId, row.lastAttemptAt, new Date(now()).toISOString())
  }

  for (const portion of portions) {
    if (result.stopped) break
    const checkedRows = new Map(portion.map((row) => [row.versionId, row]))
    const unlocked: number[] = []
    await enrichDeferredDownloads(
      deps.client as CivitaiClient,
      portion,
      (item) => {
        result.checked++
        const checked = checkedRows.get(item.versionId)
        if (checked) deps.persist(item, checked)
      },
      portion.length,
      (versionId, checked) => {
        result.checked++
        // Metadata "public" must not confirm a version the download route just refused; a newer download
        // result (changed row) wins too. Either way the row moves on to its next slot instead of staying due.
        if (deps.isAccessRefused(versionId) || !deps.confirmUnlocked(versionId, checked)) {
          bump(checked)
          return false
        }
        unlocked.push(versionId)
        deps.onConfirmed?.(versionId, checked)
        return true
      },
      {
        allowUnlock: true,
        maxFullVersionProbes: portion.length,
        backfillTags: false,
        stopOnError: true,
        // A throttle / no answer stops the pass and spends nothing; a broken version (5xx, other 4xx)
        // moves to its next slot, so it cannot stall every pass from the head of the queue.
        onError: (item, err) => {
          const kind = catchUpErrorKind(err)
          if (kind === 'throttled') return 'stop'
          result.checked++
          bump(item)
          return kind === 'server' ? 'stop' : 'continue'
        },
        onStop: (err) => {
          result.stopped = true
          result.error = err instanceof Error ? err.message : String(err)
        },
        onNotFound: async (item) => {
          const outcome = await deps.disposeNotFound(item)
          if (outcome === 'transient') throw new Error('Civitai API 429: the not-found check was throttled')
          result.checked++
          if (outcome === 'missing') result.notFound++
          else bump(item)
        }
      }
    )
    // Settle + requeue each portion, so the first unlocked models download while the rest is still being asked.
    const settled = deps.settle(unlocked)
    result.settled.promoted += settled.promoted
    result.settled.waitingSlots += settled.waitingSlots
    result.settled.needsRetry += settled.needsRetry
    const requeued = deps.requeue()
    result.requeued += requeued
    result.unlocked.push(...unlocked)
    deps.afterPortion?.({ unlocked, requeued })
  }
  return result
}
