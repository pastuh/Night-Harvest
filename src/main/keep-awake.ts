// Keep Windows from sleeping while a download or a harvest scan runs. The power
// request is released a short time after the last activity ends, so the gap between two queue
// items (or a crawl page between downloads) does not let an idle PC fall asleep at once.

export type KeepAwakeSource = 'downloads' | 'harvest'

interface PowerSaveBlockerApi {
  start: (type: 'prevent-app-suspension') => number
  stop: (id: number) => void
}

interface KeepAwakeOptions {
  blocker: PowerSaveBlockerApi
  isEnabled: () => boolean
  graceMs?: number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (timer: unknown) => void
  log?: (message: string) => void
}

export interface KeepAwake {
  setActive: (source: KeepAwakeSource, active: boolean) => void
  /** Re-read the setting (call after Settings are saved). */
  refresh: () => void
  isBlocking: () => boolean
  dispose: () => void
}

const KEEP_AWAKE_GRACE_MS = 2 * 60_000

export function createKeepAwake(options: KeepAwakeOptions): KeepAwake {
  const graceMs = options.graceMs ?? KEEP_AWAKE_GRACE_MS
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => {
    const timer = setTimeout(fn, ms)
    timer.unref?.()
    return timer
  })
  const clearTimer = options.clearTimer ?? ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>))
  const log = options.log ?? ((message: string) => console.log(message))
  const active = new Set<KeepAwakeSource>()
  let blockerId: number | null = null
  let releaseTimer: unknown = null
  let disposed = false

  const cancelRelease = (): void => {
    if (releaseTimer === null) return
    clearTimer(releaseTimer)
    releaseTimer = null
  }

  const release = (): void => {
    cancelRelease()
    if (blockerId === null) return
    const id = blockerId
    blockerId = null
    try {
      options.blocker.stop(id)
      log('[power] Windows may sleep again (no downloads or harvest running)')
    } catch (err) {
      log(`[power] Could not release the sleep blocker: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const enabled = (): boolean => {
    try {
      return options.isEnabled()
    } catch {
      return false
    }
  }

  const update = (): void => {
    if (disposed) return
    if (!enabled()) {
      release()
      return
    }
    if (active.size > 0) {
      cancelRelease()
      if (blockerId !== null) return
      try {
        blockerId = options.blocker.start('prevent-app-suspension')
        log('[power] Keeping Windows awake while downloads or a harvest run')
      } catch (err) {
        blockerId = null
        log(`[power] Could not keep Windows awake: ${err instanceof Error ? err.message : String(err)}`)
      }
      return
    }
    if (blockerId !== null && releaseTimer === null) {
      releaseTimer = setTimer(() => {
        releaseTimer = null
        if (active.size === 0) release()
      }, graceMs)
    }
  }

  return {
    setActive(source, isActive) {
      if (isActive) active.add(source)
      else active.delete(source)
      update()
    },
    refresh: update,
    isBlocking: () => blockerId !== null,
    dispose() {
      release()
      active.clear()
      disposed = true
    }
  }
}
