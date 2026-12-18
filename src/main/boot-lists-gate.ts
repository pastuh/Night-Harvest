// Harvest (the crawl that fills Browse) and the startup scan wait until the renderer's important
// startup lists (Library, Updates) are loaded, so they do not run in parallel with those reads ("Not responding" at
// startup). The renderer signals it (IPC app:bootListsLoaded); if that never comes (renderer crash / hang) the gate
// opens BOOT_LISTS_FALLBACK_MS after the session started, so Harvest still runs unattended. The lab measured the
// lists loaded well under 1 s after the session started at live scale; 60 s leaves room for a slow disk without leaving a
// failed renderer without Harvest for long.

export const BOOT_LISTS_FALLBACK_MS = 60_000

export type BootListsOpenReason = 'renderer' | 'timeout'

interface GateTimers {
  set: (fn: () => void, ms: number) => unknown
  clear: (handle: unknown) => void
}

const realTimers: GateTimers = {
  set: (fn, ms) => {
    const t = setTimeout(fn, ms)
    t.unref?.()
    return t
  },
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>)
}

export interface BootListsGate {
  /** Session started: from now on Harvest waits (until the signal or the fallback). No-op once open. */
  arm(): void
  /** Opens the gate once and runs the waiting work. */
  open(reason: BootListsOpenReason): void
  /** True while armed and not yet open (before the session starts nothing is held). */
  blocking(): boolean
  /** Runs `fn` now when not blocking, else once the gate opens. */
  whenOpen(fn: () => void): void
  /**
   * Scheduler stop: clears the fallback timer and drops the queued work; later signals and new work are ignored until
   * the gate is armed again (a late app:bootListsLoaded must not start Harvest on a stopped scheduler).
   */
  dispose(): void
}

export function createBootListsGate(options: {
  fallbackMs?: number
  timers?: GateTimers
  onOpen?: (reason: BootListsOpenReason) => void
} = {}): BootListsGate {
  const timers = options.timers ?? realTimers
  const fallbackMs = options.fallbackMs ?? BOOT_LISTS_FALLBACK_MS
  let state: 'idle' | 'waiting' | 'open' | 'disposed' = 'idle'
  let timer: unknown = null
  const waiting: (() => void)[] = []

  const clearTimer = (): void => {
    if (timer !== null) timers.clear(timer)
    timer = null
  }

  const gate: BootListsGate = {
    arm() {
      if (state === 'open') return
      state = 'waiting'
      if (timer === null) timer = timers.set(() => {
        timer = null
        gate.open('timeout')
      }, fallbackMs)
    },
    open(reason) {
      if (state === 'open' || state === 'disposed') return
      state = 'open'
      clearTimer()
      options.onOpen?.(reason)
      for (const fn of waiting.splice(0)) fn()
    },
    blocking: () => state === 'waiting',
    whenOpen(fn) {
      if (state === 'waiting') waiting.push(fn)
      else if (state !== 'disposed') fn()
    },
    dispose() {
      clearTimer()
      waiting.length = 0
      state = 'disposed'
    }
  }
  return gate
}
