import type {
  MaintenanceJobKind,
  MaintenanceJobsSnapshot,
  MaintenanceLastResult,
  MaintenanceProgress,
  MaintenanceRunReply,
  MaintenanceRunning
} from '../shared/maintenance'

export interface MaintenanceJobContext {
  /** Aborted by Cancel; each job checks it before the next file. */
  signal: AbortSignal
  progress(progress: MaintenanceProgress): void
}

interface MaintenanceJobs {
  /** Starts the job unless another one runs (`{ started: false, busy }`); resolves when it ends. */
  run<R>(kind: MaintenanceJobKind, task: (ctx: MaintenanceJobContext) => Promise<R>): Promise<MaintenanceRunReply<R>>
  /** Aborts the running job; false when nothing runs. */
  cancel(): boolean
  runningKind(): MaintenanceJobKind | null
  snapshot(): MaintenanceJobsSnapshot
}

interface Options {
  /** Called with every change (start, progress at most every `progressIntervalMs`, cancel, end). */
  emit?: (snapshot: MaintenanceJobsSnapshot) => void
  now?: () => number
  progressIntervalMs?: number
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * Bulk maintenance actions run one at a time with an AbortSignal; progress and the last
 * result per job live here (main, this session), so Settings shows them after it is closed and reopened.
 */
export function createMaintenanceJobs(options: Options = {}): MaintenanceJobs {
  const now = options.now ?? (() => Date.now())
  const interval = options.progressIntervalMs ?? 250
  let running: (MaintenanceRunning & { controller: AbortController }) | null = null
  const last: MaintenanceJobsSnapshot['last'] = {}
  let lastProgressEmit = 0

  const snapshot = (): MaintenanceJobsSnapshot => ({
    running: running
      ? { kind: running.kind, startedAt: running.startedAt, progress: running.progress ? { ...running.progress } : null, cancelling: running.cancelling }
      : null,
    last: Object.fromEntries(Object.entries(last).map(([kind, value]) => [kind, { ...value }]))
  })
  const emit = (): void => {
    try {
      options.emit?.(snapshot())
    } catch {
      /* a closed window must not break the job */
    }
  }

  return {
    async run<R>(kind: MaintenanceJobKind, task: (ctx: MaintenanceJobContext) => Promise<R>): Promise<MaintenanceRunReply<R>> {
      if (running) return { started: false, busy: running.kind }
      const controller = new AbortController()
      const job = { kind, startedAt: now(), progress: null as MaintenanceProgress | null, cancelling: false, controller }
      running = job
      emit()
      const ctx: MaintenanceJobContext = {
        signal: controller.signal,
        progress: (progress) => {
          if (running !== job) return
          job.progress = { phase: progress.phase, current: progress.current, total: progress.total, modelName: progress.modelName }
          const t = now()
          if (t - lastProgressEmit < interval) return
          lastProgressEmit = t
          emit()
        }
      }
      let outcome: MaintenanceLastResult<R>
      try {
        const result = await task(ctx)
        const cancelled = controller.signal.aborted
        outcome = { kind, status: cancelled ? 'cancelled' : 'done', startedAt: job.startedAt, finishedAt: now(),
          stoppedAt: cancelled ? job.progress : null, result }
      } catch (error) {
        const cancelled = controller.signal.aborted
        outcome = { kind, status: cancelled ? 'cancelled' : 'failed', startedAt: job.startedAt, finishedAt: now(),
          stoppedAt: cancelled ? job.progress : null, error: errorText(error) }
      }
      last[kind] = outcome as MaintenanceLastResult
      running = null
      emit()
      return { started: true, last: outcome }
    },
    cancel(): boolean {
      if (!running || running.controller.signal.aborted) return false
      running.cancelling = true
      running.controller.abort()
      emit()
      return true
    },
    runningKind: () => running?.kind ?? null,
    snapshot
  }
}
