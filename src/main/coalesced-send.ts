// A renderer push that rebuilds a whole list (MBs) must not run on every change. The first change is sent at
// once; further changes within the window are sent once at its end (same rule as the Missing list).

type Timers = {
  set: (fn: () => void, ms: number) => unknown
  clear: (timer: unknown) => void
}

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>)
}

export type CoalescedSender = (() => void) & {
  /** Send a waiting change now (e.g. before a reply that the renderer reads right after). */
  flush: () => void
  /** Drop a waiting change and stop the timer. */
  cancel: () => void
}

export function createCoalescedSender(send: () => void, windowMs: number, timers: Timers = realTimers): CoalescedSender {
  let timer: unknown = null
  let dirty = false
  const settle = (): void => {
    timer = null
    if (!dirty) return
    dirty = false
    send()
    timer = timers.set(settle, windowMs)
  }
  const sender = (() => {
    if (timer !== null) {
      dirty = true
      return
    }
    send()
    timer = timers.set(settle, windowMs)
  }) as CoalescedSender
  sender.flush = () => {
    if (!dirty) return
    dirty = false
    send()
  }
  sender.cancel = () => {
    dirty = false
    if (timer !== null) timers.clear(timer)
    timer = null
  }
  return sender
}
