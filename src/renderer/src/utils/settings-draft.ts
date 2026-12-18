// The Settings draft. `draft = { ...server, ...dirty }`; a save sends only dirty keys
// that differ from the server, one save is in flight and later edits wait for the next one; a key leaves `dirty`
// only when the value sent is still its draft value. Edits are debounced (sliders, selects), immediate (toggles) or
// held until blur / Enter (folder fields, the key). The reducers are pure; the queue only adds a timer and the save
// call, both injectable.
import type { AppSettingsPublic, AppSettingsSave } from '../../../shared/types'
import { reduceServerSettings } from './server-settings'

export const SETTINGS_SAVE_DEBOUNCE_MS = 450

/** `debounce`: save 450 ms after the last edit; `now`: save at once; `hold`: save on commit (blur or Enter). */
export type SettingsEditMode = 'debounce' | 'now' | 'hold'

interface SettingsDraftState {
  readonly server: AppSettingsPublic
  readonly dirty: Readonly<AppSettingsSave>
  /** Dirty keys that wait for a commit (blur or Enter); no save sends them before that. */
  readonly held: ReadonlySet<string>
}

const hasOwn = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key)

/** Structural equality for setting values (numbers, strings, booleans, lists, flag objects). */
export function settingValueEquals(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, index) => settingValueEquals(item, b[index]))
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const left = a as Record<string, unknown>
    const right = b as Record<string, unknown>
    const keys = Object.keys(left)
    if (keys.length !== Object.keys(right).length) return false
    return keys.every((key) => hasOwn(right, key) && settingValueEquals(left[key], right[key]))
  }
  return false
}

export function createDraftState(server: AppSettingsPublic): SettingsDraftState {
  return { server, dirty: {}, held: new Set() }
}

/** What Settings shows: the server settings with the dirty values on top. The key is never part of it. */
export function draftView(state: SettingsDraftState): AppSettingsPublic {
  const keys = Object.keys(state.dirty)
  if (keys.length === 0) return state.server
  const { apiKey: _key, ...values } = state.dirty
  return { ...state.server, ...values }
}

export function isDraftDirty(state: SettingsDraftState): boolean {
  return Object.keys(state.dirty).length > 0
}

export function editDraft(
  state: SettingsDraftState,
  patch: AppSettingsSave,
  mode: SettingsEditMode
): SettingsDraftState {
  const keys = Object.keys(patch)
  if (keys.length === 0) return state
  const held = new Set(state.held)
  for (const key of keys) {
    if (mode === 'hold') held.add(key)
    else held.delete(key)
  }
  return { ...state, dirty: { ...state.dirty, ...patch }, held }
}

/** Commit held keys (all when `keys` is omitted) so the next save sends them. */
export function releaseHeld(state: SettingsDraftState, keys?: readonly string[]): SettingsDraftState {
  if (state.held.size === 0) return state
  if (!keys) return { ...state, held: new Set() }
  const held = new Set(state.held)
  let changed = false
  for (const key of keys) changed = held.delete(key) || changed
  return changed ? { ...state, held } : state
}

/**
 * The next save: dirty keys that are not held and differ from the server. Keys equal to the server leave `dirty`
 * (an edit undone before its save); an empty key field leaves it too. Call only when no save is in flight.
 */
export function takeSavePatch(state: SettingsDraftState): { state: SettingsDraftState; patch: AppSettingsSave | null } {
  const dirty: Record<string, unknown> = { ...state.dirty }
  const patch: Record<string, unknown> = {}
  const server = state.server as unknown as Record<string, unknown>
  let pruned = false
  for (const key of Object.keys(state.dirty)) {
    if (state.held.has(key)) continue
    const value = dirty[key]
    if (key === 'apiKey') {
      const trimmed = typeof value === 'string' ? value.trim() : ''
      if (!trimmed) { delete dirty[key]; pruned = true; continue }
      if (trimmed !== value) { dirty[key] = trimmed; pruned = true }
      patch[key] = trimmed
      continue
    }
    if (settingValueEquals(value, server[key])) { delete dirty[key]; pruned = true; continue }
    patch[key] = value
  }
  const next = pruned ? { ...state, dirty: dirty as AppSettingsSave } : state
  return { state: next, patch: Object.keys(patch).length > 0 ? (patch as AppSettingsSave) : null }
}

/**
 * A save resolved: apply the settings main returned (when newer) and drop each sent key whose draft value is still
 * the value sent. A key edited during the flight keeps its new value and goes in the next save.
 */
export function settleSave(
  state: SettingsDraftState,
  sent: AppSettingsSave,
  serverAfter?: AppSettingsPublic | null
): SettingsDraftState {
  const server = serverAfter ? reduceServerSettings(state.server, serverAfter) : state.server
  const dirty: Record<string, unknown> = { ...state.dirty }
  const sentValues = sent as Record<string, unknown>
  for (const key of Object.keys(sentValues)) {
    if (hasOwn(dirty, key) && settingValueEquals(dirty[key], sentValues[key])) delete dirty[key]
  }
  return { ...state, server, dirty: dirty as AppSettingsSave }
}

/** Settings from main (echo, broadcast, load): non-dirty keys follow, dirty keys keep the user's value. */
export function applyServerToDraft(state: SettingsDraftState, next: AppSettingsPublic): SettingsDraftState {
  const server = reduceServerSettings(state.server, next)
  return server === state.server ? state : { ...state, server }
}

export interface SettingsSaveSnapshot {
  readonly state: SettingsDraftState
  readonly draft: AppSettingsPublic
  readonly saving: boolean
  /** Message of the last failed save; cleared by the next edit or a successful save. */
  readonly error: string | null
  /** The last save succeeded and nothing is dirty. */
  readonly saved: boolean
}

/** Resolves with the settings main returned (or nothing); rejects when the change was not stored. */
export type SettingsSaveFn = (patch: AppSettingsSave) => Promise<AppSettingsPublic | void | undefined>

interface SettingsSaveQueueOptions {
  server: AppSettingsPublic
  save: SettingsSaveFn
  debounceMs?: number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (id: unknown) => void
}

export interface SettingsSaveQueue {
  getSnapshot(): SettingsSaveSnapshot
  subscribe(listener: (snapshot: SettingsSaveSnapshot) => void): () => void
  setServer(next: AppSettingsPublic): void
  setSave(save: SettingsSaveFn): void
  edit(patch: AppSettingsSave, mode: SettingsEditMode): void
  /** Blur / Enter: commit held keys (all when omitted) and save now. */
  commit(keys?: readonly string[]): void
  /** Commit everything, cancel the debounce, save now and wait until nothing is left to send. Rejects on a failed save. */
  flush(): Promise<void>
}

export function createSettingsSaveQueue(options: SettingsSaveQueueOptions): SettingsSaveQueue {
  const debounceMs = options.debounceMs ?? SETTINGS_SAVE_DEBOUNCE_MS
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const clearTimer = options.clearTimer ?? ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>))
  let save = options.save
  let state = createDraftState(options.server)
  let flight: Promise<void> | null = null
  let again = false
  let timer: unknown = null
  let error: string | null = null
  let lastFailure: unknown = null
  let saved = false
  const listeners = new Set<(snapshot: SettingsSaveSnapshot) => void>()
  const build = (): SettingsSaveSnapshot => ({
    state,
    draft: draftView(state),
    saving: flight !== null,
    error,
    saved: saved && !isDraftDirty(state)
  })
  let snapshot = build()

  const emit = () => {
    snapshot = build()
    for (const listener of [...listeners]) listener(snapshot)
  }
  const stopTimer = () => {
    if (timer === null) return
    clearTimer(timer)
    timer = null
  }

  const start = (): void => {
    if (flight) {
      again = true
      return
    }
    const taken = takeSavePatch(state)
    const prunedChanged = taken.state !== state
    state = taken.state
    const patch = taken.patch
    if (!patch) {
      if (prunedChanged) emit()
      return
    }
    flight = Promise.resolve()
      .then(() => save(patch))
      .then(
        (after) => {
          state = settleSave(state, patch, after || null)
          error = null
          lastFailure = null
          saved = true
        },
        (failure: unknown) => {
          lastFailure = failure ?? new Error('Settings were not saved')
          error = failure instanceof Error ? failure.message : String(failure)
          saved = false
        }
      )
      .then(() => {
        flight = null
        if (again) {
          again = false
          start()
        }
        emit()
      })
    emit()
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    setServer(next) {
      const updated = applyServerToDraft(state, next)
      if (updated === state) return
      state = updated
      emit()
    },
    setSave(next) {
      save = next
    },
    edit(patch, mode) {
      state = editDraft(state, patch, mode)
      saved = false
      error = null
      if (mode === 'now') {
        stopTimer()
        start()
      } else if (mode === 'debounce') {
        stopTimer()
        timer = setTimer(() => {
          timer = null
          start()
        }, debounceMs)
      }
      emit()
    },
    commit(keys) {
      state = releaseHeld(state, keys)
      stopTimer()
      start()
      emit()
    },
    async flush() {
      state = releaseHeld(state)
      stopTimer()
      lastFailure = null
      for (let round = 0; round < 50; round++) {
        if (flight) {
          await flight
          continue
        }
        if (lastFailure) break
        const taken = takeSavePatch(state)
        if (!taken.patch) {
          if (taken.state !== state) {
            state = taken.state
            emit()
          }
          return
        }
        start()
      }
      if (lastFailure) throw lastFailure
    }
  }
}
