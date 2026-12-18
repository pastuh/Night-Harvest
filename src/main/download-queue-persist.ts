import type { DownloadQueueItem, DownloadQueueState } from '../shared/types'

const QUEUE_PERSIST_DELAY_MS = 750

/**
 * An access grant and a waiting attempt live in memory only — after a restart the user clicks
 * again. A waiting attempt is written as the item it was before the click, or not at all.
 */
export function queueStateForDisk(
  liveItems: readonly DownloadQueueItem[],
  accessArmed: ReadonlyMap<string, { snapshot: DownloadQueueItem | null }>,
  paused: boolean,
  sessionDownloadCount: number
): DownloadQueueState {
  const items: DownloadQueueItem[] = []
  for (const live of liveItems) {
    const armed = accessArmed.get(live.id)
    const item = armed ? armed.snapshot : live
    if (!item) continue
    items.push(item.accessGrantedAt ? { ...item, accessGrantedAt: undefined } : item)
  }
  return { items, paused, sessionDownloadCount }
}

/** One pending queue write at most; `flush` writes now and drops the pending one. */
export class QueuePersistTimer {
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly write: () => void) {}

  schedule(): void {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.write()
    }, QUEUE_PERSIST_DELAY_MS)
  }

  flush(): void {
    this.cancel()
    this.write()
  }

  cancel(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}
