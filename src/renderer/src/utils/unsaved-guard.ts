// Unsaved Tag Folders and Browse rules drafts are never lost silently.
// Pure decisions:
// - `editorSurvivesTab` says whether an editor stays mounted after a navigation. App renders the editors through
//   it, so the guard asks exactly when a draft would be lost.
// - `reduceTabGuard` is the guarded setTab: commit at once, or ask Save and leave / Discard / Stay.
// - The registry holds the mounted editors and the Settings flush used by the quit handshake.
import type { QuitDialogText, QuitRendererReply } from '../../../shared/quit-handshake'

export type AppTab =
  | 'gallery'
  | 'watch'
  | 'tags'
  | 'pending'
  | 'awaiting'
  | 'incomplete'
  | 'missing'
  | 'activity'
  | 'help'
  | 'settings'

export type UnsavedEditorId = 'tagFolders' | 'browseRules'

export interface NavigationContext {
  /** The Tag Folders return target after the navigation (only what decides mounting). */
  tagFoldersReturnTo: { kind: string; targetKind?: string } | null
}

/** True when the editor stays mounted on `tab` with `ctx`; its draft survives the navigation. */
export function editorSurvivesTab(editor: UnsavedEditorId, tab: AppTab, ctx: NavigationContext): boolean {
  if (editor === 'tagFolders') return tab === 'tags'
  // Browse stays mounted on Settings and Library and under Tag Folders opened from a Browse model detail.
  const ret = ctx.tagFoldersReturnTo
  return (
    tab === 'watch' ||
    tab === 'settings' ||
    tab === 'gallery' ||
    (ret?.kind === 'modelDetail' && ret.targetKind === 'browse')
  )
}

/** Dirty editors that the navigation to `tab` would unmount. */
export function lostEditors(
  editors: ReadonlyArray<{ id: UnsavedEditorId; dirty: boolean }>,
  tab: AppTab,
  ctx: NavigationContext
): UnsavedEditorId[] {
  return editors.filter((e) => e.dirty && !editorSurvivesTab(e.id, tab, ctx)).map((e) => e.id)
}

export interface TabGuardState<R> {
  pending: { request: R; editorIds: UnsavedEditorId[] } | null
  saving: boolean
}

export const IDLE_TAB_GUARD: TabGuardState<never> = Object.freeze({ pending: null, saving: false }) as TabGuardState<never>

export type TabGuardAction<R> =
  | { type: 'request'; request: R; lost: UnsavedEditorId[] }
  | { type: 'stay' }
  | { type: 'discard' }
  | { type: 'save' }
  | { type: 'saved'; ok: boolean }

type TabGuardEffect<R> =
  | { type: 'none' }
  | { type: 'commit'; request: R }
  | { type: 'discardThenCommit'; editorIds: UnsavedEditorId[]; request: R }
  | { type: 'save'; editorIds: UnsavedEditorId[] }

const NONE = { type: 'none' } as const

export function reduceTabGuard<R>(
  state: TabGuardState<R>,
  action: TabGuardAction<R>
): { state: TabGuardState<R>; effect: TabGuardEffect<R> } {
  const idle = IDLE_TAB_GUARD as TabGuardState<R>
  switch (action.type) {
    case 'request':
      // While a prompt is open the first navigation is still being asked; later ones are dropped.
      if (state.pending) return { state, effect: NONE }
      if (!action.lost.length) return { state, effect: { type: 'commit', request: action.request } }
      return { state: { pending: { request: action.request, editorIds: [...action.lost] }, saving: false }, effect: NONE }
    case 'stay':
      if (!state.pending || state.saving) return { state, effect: NONE }
      return { state: idle, effect: NONE }
    case 'discard':
      if (!state.pending || state.saving) return { state, effect: NONE }
      return {
        state: idle,
        effect: { type: 'discardThenCommit', editorIds: state.pending.editorIds, request: state.pending.request }
      }
    case 'save':
      if (!state.pending || state.saving) return { state, effect: NONE }
      return { state: { ...state, saving: true }, effect: { type: 'save', editorIds: state.pending.editorIds } }
    case 'saved':
      if (!state.pending || !state.saving) return { state, effect: NONE }
      // A failed save, or one the editor cancelled, stays on the tab with the draft.
      return { state: idle, effect: action.ok ? { type: 'commit', request: state.pending.request } : NONE }
  }
}

export interface UnsavedEditor {
  id: UnsavedEditorId
  /** i18n key of the editor's name in the banner, the prompt and the quit dialog. */
  labelKey: string
  isDirty(): boolean
  /** Resolves true when the draft was stored; false (or a throw) keeps the user on the tab. */
  save(): Promise<boolean>
  discard(): void
}

export interface UnsavedGuardRegistry {
  register(editor: UnsavedEditor): () => void
  /** Settings registers its save-queue flush; the quit handshake runs it before reporting dirty editors. */
  registerFlush(flush: () => Promise<void>): () => void
  /** An editor's dirty state changed. */
  notify(): void
  subscribe(listener: () => void): () => void
  /** Dirty editor ids joined by ','; stable between notifications (useSyncExternalStore snapshot). */
  getDirtyKey(): string
  states(): Array<{ id: UnsavedEditorId; dirty: boolean }>
  dirtyEditors(): UnsavedEditor[]
  labelKeyOf(id: UnsavedEditorId): string | null
  saveAll(ids: readonly UnsavedEditorId[]): Promise<boolean>
  discardAll(ids: readonly UnsavedEditorId[]): void
  flushAll(): Promise<void>
}

export function createUnsavedGuardRegistry(): UnsavedGuardRegistry {
  const editors = new Map<UnsavedEditorId, UnsavedEditor>()
  const flushes = new Set<() => Promise<void>>()
  const listeners = new Set<() => void>()
  let dirtyKey = ''
  const computeKey = () =>
    [...editors.values()]
      .filter((e) => e.isDirty())
      .map((e) => e.id)
      .join(',')
  const notify = () => {
    const next = computeKey()
    if (next === dirtyKey) return
    dirtyKey = next
    for (const listener of [...listeners]) listener()
  }
  return {
    register(editor) {
      editors.set(editor.id, editor)
      notify()
      return () => {
        // StrictMode mounts twice: an older cleanup must not remove the newer registration.
        if (editors.get(editor.id) !== editor) return
        editors.delete(editor.id)
        notify()
      }
    },
    registerFlush(flush) {
      flushes.add(flush)
      return () => {
        flushes.delete(flush)
      }
    },
    notify,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getDirtyKey: () => dirtyKey,
    states: () => [...editors.values()].map((e) => ({ id: e.id, dirty: e.isDirty() })),
    dirtyEditors: () => [...editors.values()].filter((e) => e.isDirty()),
    labelKeyOf: (id) => editors.get(id)?.labelKey ?? null,
    async saveAll(ids) {
      for (const id of ids) {
        const editor = editors.get(id)
        // Unmounted meanwhile: nothing left to save or lose.
        if (!editor) continue
        let ok = false
        try {
          ok = (await editor.save()) === true
        } catch {
          ok = false
        }
        if (!ok) return false
      }
      return true
    },
    discardAll(ids) {
      for (const id of ids) editors.get(id)?.discard()
      notify()
    },
    async flushAll() {
      // Best effort: a refused write (read-only session) must not block the quit.
      await Promise.allSettled([...flushes].map((flush) => Promise.resolve().then(flush)))
    }
  }
}

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** The renderer half of the quit handshake: flush Settings, then report the dirty editors and the dialog text. */
export async function answerQuitRequest(registry: UnsavedGuardRegistry, translate: Translate): Promise<QuitRendererReply> {
  await registry.flushAll()
  const dirty = registry.dirtyEditors().map((e) => ({ id: e.id, label: translate(e.labelKey) }))
  const names = dirty.map((e) => e.label).join(', ')
  const dialog: QuitDialogText = {
    title: translate('unsavedGuard.quitTitle'),
    message: translate('unsavedGuard.quitMessage', { names }),
    detail: translate('unsavedGuard.quitDetail'),
    goBack: translate('unsavedGuard.quitGoBack'),
    quitWithoutSaving: translate('unsavedGuard.quitWithoutSaving')
  }
  return { dirty, dialog }
}
