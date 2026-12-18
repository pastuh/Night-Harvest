// React side of the unsaved-changes guard. App takes `tab` and the guarded `setTab` from `useGuardedTab`; the
// raw setters are called only in its commit. Tag Folders and
// Browse rules register with `useUnsavedEditor`; Settings registers its save-queue flush for the quit handshake.
// The Settings import asks through `useGuardedImport` (same machine and prompt as a tab switch).
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { AppLocale } from '../../../shared/locale'
import { ConfirmModal } from '../components/ConfirmModal'
import { translate, useT, type MessageKey } from '../i18n/context'
import {
  IDLE_TAB_GUARD,
  answerQuitRequest,
  createUnsavedGuardRegistry,
  lostEditors,
  reduceTabGuard,
  type AppTab,
  type NavigationContext,
  type TabGuardAction,
  type TabGuardState,
  type UnsavedEditorId,
  type UnsavedGuardRegistry
} from '../utils/unsaved-guard'

export const UnsavedGuardContext = createContext<UnsavedGuardRegistry | null>(null)

/** Registers a mounted editor; unmounting unregisters it (the banner clears). No provider -> no-op. */
export function useUnsavedEditor(
  id: UnsavedEditorId,
  options: { labelKey: MessageKey; dirty: boolean; save: () => Promise<boolean>; discard: () => void }
): void {
  const registry = useContext(UnsavedGuardContext)
  const latest = useRef(options)
  latest.current = options
  const { labelKey, dirty } = options
  useEffect(() => {
    if (!registry) return
    return registry.register({
      id,
      labelKey,
      isDirty: () => latest.current.dirty,
      save: () => latest.current.save(),
      discard: () => latest.current.discard()
    })
  }, [registry, id, labelKey])
  useEffect(() => {
    registry?.notify()
  }, [registry, dirty])
}

/** Settings: the quit handshake waits for this flush before it reports dirty editors. */
export function useSettingsQuitFlush(flush: () => Promise<void>): void {
  const registry = useContext(UnsavedGuardContext)
  const latest = useRef(flush)
  latest.current = flush
  useEffect(() => {
    if (!registry) return
    return registry.registerFlush(() => latest.current())
  }, [registry])
}

interface TabNavigation<X> {
  /** The Tag Folders return target after the navigation; omitted = unchanged. */
  returnTo?: X | null
  /** State changes that belong to the navigation; they run only when it is committed. */
  before?: () => void
}

interface TabRequest<X> {
  tab: AppTab
  nav?: TabNavigation<X>
}

interface UnsavedPrompt {
  labelKeys: MessageKey[]
  saving: boolean
  onSave: () => void
  onDiscard: () => void
  onStay: () => void
  /** The Settings import words the prompt as "Save and continue"; default = leaving the tab. */
  kind?: 'leave' | 'import'
}

/** The guard machine shared by tab switches and in-place actions: `request` commits, or asks first. */
function useGuardMachine<R>(
  registry: UnsavedGuardRegistry,
  commit: (request: R) => void,
  kind: 'leave' | 'import'
): { request: (request: R, lost: UnsavedEditorId[]) => void; prompt: UnsavedPrompt | null } {
  const [view, setView] = useState<TabGuardState<R>>(IDLE_TAB_GUARD)
  const stateRef = useRef<TabGuardState<R>>(IDLE_TAB_GUARD)
  const commitRef = useRef(commit)
  commitRef.current = commit

  const dispatchRef = useRef<(action: TabGuardAction<R>) => void>(() => {})
  dispatchRef.current = (action) => {
    const { state, effect } = reduceTabGuard(stateRef.current, action)
    if (state !== stateRef.current) {
      stateRef.current = state
      setView(state)
    }
    if (effect.type === 'commit') commitRef.current(effect.request)
    else if (effect.type === 'discardThenCommit') {
      registry.discardAll(effect.editorIds)
      commitRef.current(effect.request)
    } else if (effect.type === 'save') {
      void registry.saveAll(effect.editorIds).then(
        (ok) => dispatchRef.current({ type: 'saved', ok }),
        () => dispatchRef.current({ type: 'saved', ok: false })
      )
    }
  }

  const request = useCallback((req: R, lost: UnsavedEditorId[]) => {
    dispatchRef.current({ type: 'request', request: req, lost })
  }, [])

  const prompt = useMemo<UnsavedPrompt | null>(() => {
    if (!view.pending) return null
    const labelKeys = view.pending.editorIds
      .map((id) => registry.labelKeyOf(id))
      .filter((key): key is string => Boolean(key)) as MessageKey[]
    return {
      labelKeys,
      saving: view.saving,
      kind,
      onSave: () => dispatchRef.current({ type: 'save' }),
      onDiscard: () => dispatchRef.current({ type: 'discard' }),
      onStay: () => dispatchRef.current({ type: 'stay' })
    }
  }, [view, registry, kind])

  return { request, prompt }
}

export function useGuardedTab<X>(options: {
  registry: UnsavedGuardRegistry
  initialTab: AppTab
  initialReturnTo: X | null
  toContext: (returnTo: X | null) => NavigationContext
}): {
  tab: AppTab
  setTab: (next: AppTab, nav?: TabNavigation<X>) => void
  returnTo: X | null
  prompt: UnsavedPrompt | null
} {
  const { registry } = options
  const [tab, setTabRaw] = useState<AppTab>(options.initialTab)
  const [returnTo, setReturnToRaw] = useState<X | null>(options.initialReturnTo)
  const returnToRef = useRef(returnTo)
  returnToRef.current = returnTo
  const toContextRef = useRef(options.toContext)
  toContextRef.current = options.toContext

  const commit = useCallback((request: TabRequest<X>) => {
    request.nav?.before?.()
    const nextReturnTo = request.nav && 'returnTo' in request.nav ? (request.nav.returnTo ?? null) : returnToRef.current
    returnToRef.current = nextReturnTo
    setReturnToRaw(nextReturnTo)
    setTabRaw(request.tab)
  }, [])

  const { request, prompt } = useGuardMachine<TabRequest<X>>(registry, commit, 'leave')

  const setTab = useCallback(
    (next: AppTab, nav?: TabNavigation<X>) => {
      const nextReturnTo = nav && 'returnTo' in nav ? (nav.returnTo ?? null) : returnToRef.current
      const lost = lostEditors(registry.states(), next, toContextRef.current(nextReturnTo))
      request({ tab: next, nav }, lost)
    },
    [registry, request]
  )

  return { tab, setTab, returnTo, prompt }
}

/**
 * Guards the Settings import, which replaces the drafts of editors that stay mounted (Browse rules stay
 * mounted under Settings). Every dirty registered editor is asked about: Save and continue / Discard / Stay; Stay
 * drops the import. No provider -> the import runs at once.
 */
export function useGuardedImport(): { run: (action: () => void) => void; prompt: UnsavedPrompt | null } {
  const registry = useContext(UnsavedGuardContext)
  const fallback = useMemo(() => createUnsavedGuardRegistry(), [])
  const active = registry ?? fallback
  const commit = useCallback((action: () => void) => action(), [])
  const { request, prompt } = useGuardMachine<() => void>(active, commit, 'import')
  const run = useCallback(
    (action: () => void) => request(action, active.dirtyEditors().map((e) => e.id)),
    [active, request]
  )
  return { run, prompt }
}

/** Save and leave (Save and continue for the import) / Discard / Stay (Escape and a click outside = Stay). */
export function UnsavedChangesPrompt({ prompt }: { prompt: UnsavedPrompt | null }) {
  const t = useT()
  if (!prompt) return null
  const names = prompt.labelKeys.map((key) => t(key)).join(', ')
  const forImport = prompt.kind === 'import'
  return (
    <ConfirmModal
      title={t('unsavedGuard.promptTitle')}
      message={forImport ? t('unsavedGuard.importMessage', { names }) : t('unsavedGuard.promptMessage', { names })}
      confirmLabel={
        prompt.saving ? t('unsavedGuard.saving') : forImport ? t('unsavedGuard.saveAndContinue') : t('unsavedGuard.saveAndLeave')
      }
      secondaryConfirmLabel={t('unsavedGuard.discard')}
      onSecondaryConfirm={prompt.onDiscard}
      cancelLabel={t('unsavedGuard.stay')}
      onConfirm={prompt.onSave}
      onCancel={prompt.onStay}
    />
  )
}

/** Header banner while a registered editor holds unsaved changes. */
export function UnsavedChangesBanner({ registry, locale }: { registry: UnsavedGuardRegistry; locale: AppLocale }) {
  const key = useSyncExternalStore(registry.subscribe, registry.getDirtyKey)
  if (!key) return null
  const names = key
    .split(',')
    .map((id) => registry.labelKeyOf(id as UnsavedEditorId))
    .filter((labelKey): labelKey is string => Boolean(labelKey))
    .map((labelKey) => translate(locale, labelKey as MessageKey))
    .join(', ')
  return (
    <span className="header-watch-rules-unsaved unsaved-changes-banner" role="status">
      {translate(locale, 'unsavedGuard.banner', { names })}
    </span>
  )
}

/** Answers main's quit request: flush Settings, then report dirty editors with dialog text in `locale`. */
export function useQuitRequestAnswer(registry: UnsavedGuardRegistry, locale: AppLocale): void {
  const localeRef = useRef(locale)
  localeRef.current = locale
  useEffect(() => {
    const off = window.api.onQuitRequest?.((requestId) => {
      void answerQuitRequest(registry, (key, vars) => translate(localeRef.current, key as MessageKey, vars)).then(
        (reply) => window.api.sendQuitReply?.(requestId, reply),
        () => window.api.sendQuitReply?.(requestId, { dirty: [] })
      )
    })
    return () => {
      off?.()
    }
  }, [registry])
}
