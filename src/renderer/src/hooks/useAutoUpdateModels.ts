import { useSyncExternalStore } from 'react'

/** One renderer copy of the `auto_update_models` table (the Updates page and Library). */
export interface AutoUpdateModel {
  modelId: number
  modelName: string
  enabledAt: string
}

export interface AutoUpdateModelsState {
  /** False until the first read answered (or failed). */
  loaded: boolean
  /** Newest turned on first (the table's order). */
  models: readonly AutoUpdateModel[]
  ids: ReadonlySet<number>
}

let state: AutoUpdateModelsState = { loaded: false, models: [], ids: new Set() }
const listeners = new Set<() => void>()
/** Bumped by every local change: a read that started before it is dropped (and read again). */
let localGeneration = 0
let inFlight: Promise<void> | null = null
let readAgain = false

function publish(models: readonly AutoUpdateModel[]): void {
  state = { loaded: true, models, ids: new Set(models.map((row) => row.modelId)) }
  for (const listener of listeners) listener()
}

function sameModels(a: readonly AutoUpdateModel[], b: readonly AutoUpdateModel[]): boolean {
  if (a.length !== b.length) return false
  return a.every(
    (row, i) => row.modelId === b[i].modelId && row.modelName === b[i].modelName && row.enabledAt === b[i].enabledAt
  )
}

export function getAutoUpdateModelsState(): AutoUpdateModelsState {
  return state
}

async function readOnce(): Promise<void> {
  const generation = localGeneration
  try {
    const rows = await window.api.getAutoUpdateModels()
    if (generation !== localGeneration) {
      readAgain = true
      return
    }
    const models = rows.filter((row) => row.modelId > 0)
    // Read on every Updates list change: an unchanged table keeps the same state (no render).
    if (state.loaded && sameModels(state.models, models)) return
    publish(models)
  } catch {
    if (generation === localGeneration && !state.loaded) publish(state.models)
  }
}

/**
 * Re-read the table. Calls while a read is in flight are coalesced into one more read after it (a burst of Updates
 * list changes costs at most two IPC reads, and never keeps the first answer from landing).
 */
export function refreshAutoUpdateModels(): Promise<void> {
  if (inFlight) {
    readAgain = true
    return inFlight
  }
  const run = async (): Promise<void> => {
    try {
      do {
        readAgain = false
        await readOnce()
      } while (readAgain)
    } finally {
      inFlight = null
    }
  }
  inFlight = run()
  return inFlight
}

// Main turned Always update off by itself (a ban, from any page or the queue): re-read the table. Once per
// renderer, at module load (App imports this module), so the copy is fresh whichever page shows it next.
if (typeof window !== 'undefined' && typeof window.api?.onAutoUpdateModelsChanged === 'function') {
  window.api.onAutoUpdateModelsChanged(() => {
    void refreshAutoUpdateModels()
  })
}

/** Optimistic local change after the IPC call (turn on / off); a read in flight is ignored. */
export function setAutoUpdateModelLocal(modelId: number, enabled: boolean, modelName = ''): void {
  if (modelId <= 0) return
  localGeneration++
  const rest = state.models.filter((row) => row.modelId !== modelId)
  if (!enabled) {
    if (rest.length === state.models.length && state.loaded) return
    publish(rest)
    return
  }
  const previous = state.models.find((row) => row.modelId === modelId)
  publish([previous ?? { modelId, modelName, enabledAt: new Date().toISOString() }, ...rest])
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useAutoUpdateModels(): AutoUpdateModelsState {
  return useSyncExternalStore(subscribe, getAutoUpdateModelsState, getAutoUpdateModelsState)
}
