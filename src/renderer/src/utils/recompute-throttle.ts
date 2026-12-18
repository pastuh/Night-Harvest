/**
 * Lets background inputs (queue membership, crawl pages) reach an expensive list at most once per `intervalMs`.
 * The first change after a quiet interval passes at once; a burst lands once, with its latest inputs, when the
 * interval has passed. `urgent(windowMs)` marks a user action: changes inside that window pass at once, and a change
 * already waiting asks for a render now (`onUrgent` listeners).
 */
export interface RecomputeThrottle {
  /** The inputs the list should use now, and how long until a waiting change is due (0 when nothing waits). */
  offer<T extends readonly unknown[]>(inputs: T): { values: T; waitMs: number }
  /** How long until a new change would pass (0 = now). */
  dueInMs(): number
  /** A change waits outside `offer` (gateSubscription), so the next `urgent` asks for a render. */
  hold(): void
  urgent(windowMs: number): void
  onUrgent(listener: () => void): () => void
}

function sameItems(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false
  return true
}

export function createRecomputeThrottle(opts: { intervalMs: number; now?: () => number }): RecomputeThrottle {
  const now = opts.now ?? (() => performance.now())
  let shown: readonly unknown[] | null = null
  let pending = false
  let lastAt = Number.NEGATIVE_INFINITY
  let urgentUntil = Number.NEGATIVE_INFINITY
  const listeners = new Set<() => void>()
  const dueInMs = (t: number): number => (!shown || t < urgentUntil ? 0 : Math.max(0, lastAt + opts.intervalMs - t))
  return {
    offer<T extends readonly unknown[]>(inputs: T) {
      if (shown && sameItems(shown, inputs)) {
        pending = false
        return { values: shown as T, waitMs: 0 }
      }
      const t = now()
      if (dueInMs(t) <= 0) {
        shown = inputs
        lastAt = t
        pending = false
        return { values: inputs, waitMs: 0 }
      }
      pending = true
      return { values: shown as T, waitMs: Math.max(1, dueInMs(t)) }
    },
    dueInMs() {
      return dueInMs(now())
    },
    hold() {
      pending = true
    },
    urgent(windowMs) {
      urgentUntil = Math.max(urgentUntil, now() + windowMs)
      if (pending) for (const listener of [...listeners]) listener()
    },
    onUrgent(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
}

/**
 * A store subscription (for useSyncExternalStore) that wakes its reader only when `gate` would take the change:
 * at once after a quiet interval or inside a user action window, else once when it is due (a burst wakes it once);
 * a user action while a change waits wakes it now. Renders for other reasons still read the store as it is.
 */
export function gateSubscription(
  subscribe: (listener: () => void) => () => void,
  gate: RecomputeThrottle
): (notify: () => void) => () => void {
  return (notify) => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const wake = (): void => {
      if (timer != null) clearTimeout(timer)
      timer = null
      notify()
    }
    const arm = (ms: number): void => {
      timer = setTimeout(() => {
        timer = null
        // A timer may fire a little before the gate's clock reaches the due time.
        const left = gate.dueInMs()
        if (left > 0) arm(left)
        else notify()
      }, ms)
    }
    const offStore = subscribe(() => {
      const left = gate.dueInMs()
      if (left <= 0) return wake()
      gate.hold()
      if (timer == null) arm(left)
    })
    const offUrgent = gate.onUrgent(() => {
      if (timer != null) wake()
    })
    return () => {
      offStore()
      offUrgent()
      if (timer != null) clearTimeout(timer)
      timer = null
    }
  }
}
