import type { InventoryGetResult, SlugFormat } from './types'

/** Files per hash verify click; each file costs one Civitai request on the user's account. */
export const HASH_VERIFY_BATCH = 80
/** Rename samples shown in the confirm modal. */
export const RENAME_PLAN_SAMPLES = 10

export type MaintenanceJobKind = 'sync' | 'rename' | 'hashVerify' | 'videoSync'

export interface MaintenanceProgress {
  phase: string
  current: number
  total: number
  modelName: string
}

export type MaintenanceJobStatus = 'done' | 'cancelled' | 'failed'

export interface MaintenanceLastResult<R = unknown> {
  kind: MaintenanceJobKind
  status: MaintenanceJobStatus
  startedAt: number
  finishedAt: number
  /** The last progress before a cancel: the job stopped after this file. */
  stoppedAt: MaintenanceProgress | null
  error?: string
  result?: R
}

export interface MaintenanceRunning {
  kind: MaintenanceJobKind
  startedAt: number
  progress: MaintenanceProgress | null
  cancelling: boolean
}

export interface MaintenanceJobsSnapshot {
  running: MaintenanceRunning | null
  last: Partial<Record<MaintenanceJobKind, MaintenanceLastResult>>
}

export type MaintenanceRunReply<R = unknown> =
  | { started: false; busy: MaintenanceJobKind }
  | { started: true; last: MaintenanceLastResult<R> }

export interface HashVerifyCursorView {
  /** Eligible files at or before the cursor ("N of M checked"). */
  checked: number
  total: number
  updatedAt: string | null
}

export interface HashVerifyMismatch {
  modelName: string
  versionId: number
  expected: string
  actual: string
  modelPath: string
}

/** What `maintenance:getState` and `maintenance:state` carry: jobs, the saved cursor and this session's mismatches. */
export interface MaintenanceSnapshot extends MaintenanceJobsSnapshot {
  hashCursor: HashVerifyCursorView
  mismatches: HashVerifyMismatch[]
}

/** Top-level `maintenanceState` in the settings file (not a setting, not exported). */
export interface MaintenanceState {
  hashVerify?: { afterVersionId: number; checked: number; total: number; updatedAt: string }
}

export interface SlugRenamePlan {
  format: SlugFormat
  total: number
  toRename: number
  matched: number
  /** The free name resolves back to the current one (the target is held by another file). */
  skipped: number
  /** Would fail: the target file exists or the model file is missing. */
  blocked: number
  samples: Array<{ name: string; from: string; to: string }>
}

export interface SlugSyncResult {
  format: SlugFormat
  renamed: number
  matched: number
  skipped: number
  failed: number
  repaired: number
  errors: string[]
  samples: Array<{ name: string; from: string; to: string }>
  cancelled: boolean
  stoppedAt?: { current: number; total: number; modelName: string }
}

export interface LibrarySyncPreview {
  folders: number
  files: number
  queuePaused: boolean
}

export type LibrarySyncJobResult = Omit<InventoryGetResult, 'items' | 'suspiciousFiles'> & { cancelled?: boolean }

export type MismatchRequeueOutcome =
  | { status: 'queued' }
  /** The queue refused it; the file and the library row were put back. */
  | { status: 'notQueued' }
  /** The queue refused it and the file could not be moved back: it stays at `copyPath`. */
  | { status: 'notQueuedKept'; copyPath: string; message: string }
  /** Another maintenance action runs. */
  | { status: 'busy' }
  | { status: 'gone' }
  | { status: 'blocked' }
  | { status: 'moveFailed'; message: string }
