import {
  ADDITIVE_VIEW_PREF_DEFAULTS,
  DEFAULT_AWAITING_VIEW_PREFS,
  DEFAULT_BROWSE_VIEW_PREFS,
  DEFAULT_INCOMPLETE_VIEW_PREFS,
  DEFAULT_LIBRARY_VIEW_PREFS,
  DEFAULT_MISSING_VIEW_PREFS,
  DEFAULT_PENDING_VIEW_PREFS,
  viewPrefKeyDefaults,
  viewPrefValueFits,
  type PersistedViewPrefs
} from '../view-prefs'

/**
 * Page view state of the list pages, a module store like download-queue-store.ts. App reads and
 * writes the four stored pages through it (`usePageView`); with Preserve filters on an entry lives for the App
 * instance (App resets the store before its first render, then hydrates the stored prefs once); with it off the pages
 * keep their own state (today). The store has no IO: only useViewPrefsPersistence (App) sends the prefs to main.
 * Early access (`awaiting`) and Incomplete (`incomplete`): the page reads its entry at mount and reports
 * into it.
 */
export const PAGE_VIEW_IDS = ['library', 'browse', 'missing', 'pending', 'awaiting', 'incomplete'] as const
export type PageViewId = (typeof PAGE_VIEW_IDS)[number]
export type PageViewPrefs<Id extends PageViewId> = PersistedViewPrefs[Id]

interface PageViewEntry<Id extends PageViewId> {
  readonly prefs: PageViewPrefs<Id>
  /** Pager page, session only (never in the stored prefs). */
  readonly page: number
}

type Entries = { [Id in PageViewId]: PageViewEntry<Id> }
type Listener = () => void

const DEFAULT_PREFS: PersistedViewPrefs = {
  library: DEFAULT_LIBRARY_VIEW_PREFS,
  browse: DEFAULT_BROWSE_VIEW_PREFS,
  missing: DEFAULT_MISSING_VIEW_PREFS,
  pending: DEFAULT_PENDING_VIEW_PREFS,
  awaiting: DEFAULT_AWAITING_VIEW_PREFS,
  incomplete: DEFAULT_INCOMPLETE_VIEW_PREFS
}

const initialEntries = (): Entries => ({
  library: { prefs: DEFAULT_PREFS.library, page: 1 },
  browse: { prefs: DEFAULT_PREFS.browse, page: 1 },
  missing: { prefs: DEFAULT_PREFS.missing, page: 1 },
  pending: { prefs: DEFAULT_PREFS.pending, page: 1 },
  awaiting: { prefs: DEFAULT_PREFS.awaiting, page: 1 },
  incomplete: { prefs: DEFAULT_PREFS.incomplete, page: 1 }
})

let entries: Entries = initialEntries()
const listeners: Record<PageViewId, Set<Listener>> = {
  library: new Set(),
  browse: new Set(),
  missing: new Set(),
  pending: new Set(),
  awaiting: new Set(),
  incomplete: new Set()
}

function checkId(id: string): asserts id is PageViewId {
  if (!(PAGE_VIEW_IDS as readonly string[]).includes(id)) throw new Error(`unknown page view: ${id}`)
}

function notify(ids: readonly PageViewId[]): void {
  for (const id of ids) for (const listener of Array.from(listeners[id])) listener()
}

function commit<Id extends PageViewId>(id: Id, next: PageViewEntry<Id>): void {
  if (next === entries[id]) return
  entries = { ...entries, [id]: next }
  notify([id])
}

const own = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key)

/** JSON with object keys sorted (the same object in another key order is the same value). */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, (v as Record<string, unknown>)[k]]))
      : v
  )
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  return typeof a === 'object' && a !== null && typeof b === 'object' && b !== null && stableJson(a) === stableJson(b)
}

/** An additive key the previous prefs hold and the page's next prefs lack stays (a page writes today's keys only). */
function keepAdditive<Id extends PageViewId>(id: Id, prev: PageViewPrefs<Id>, next: PageViewPrefs<Id>): PageViewPrefs<Id> {
  let out = next
  for (const key of Object.keys(ADDITIVE_VIEW_PREF_DEFAULTS[id])) {
    if (!own(prev, key) || own(next, key)) continue
    if (out === next) out = { ...next }
    ;(out as unknown as Record<string, unknown>)[key] = (prev as unknown as Record<string, unknown>)[key]
  }
  return out
}

export function getPageView<Id extends PageViewId>(id: Id): PageViewEntry<Id> {
  checkId(id)
  return entries[id] as PageViewEntry<Id>
}

export function subscribePageView(id: PageViewId, listener: Listener): () => void {
  checkId(id)
  listeners[id].add(listener)
  return () => {
    listeners[id].delete(listener)
  }
}

/** A page's whole prefs (today's onViewPrefsChange); returning `prev` changes nothing and notifies nobody. */
export function replacePageViewPrefs<Id extends PageViewId>(
  id: Id,
  update: (prev: PageViewPrefs<Id>) => PageViewPrefs<Id>
): void {
  const entry = getPageView(id)
  const next = update(entry.prefs)
  if (next === entry.prefs) return
  commit(id, { ...entry, prefs: keepAdditive(id, entry.prefs, next) })
}

/**
 * Changed keys only (objects compared by value in any key order); nothing changed = no notify. Only the
 * page's keys (its defaults and additive keys) with the default's type; `undefined` and other keys are ignored.
 */
export function patchPageViewPrefs<Id extends PageViewId>(id: Id, patch: Partial<PageViewPrefs<Id>>): void {
  const entry = getPageView(id)
  const prev = entry.prefs as unknown as Record<string, unknown>
  const allowed = viewPrefKeyDefaults(id)
  const changed: Record<string, unknown> = {}
  let any = false
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || !own(allowed, key) || !viewPrefValueFits(allowed[key], value)) continue
    if (own(prev, key) && sameValue(prev[key], value)) continue
    // An additive key the prefs do not hold reads as its default (an older stored shape), so a page reporting
    // that default changes nothing (Browse reports its direction at boot: no save from opening the App).
    const additive = ADDITIVE_VIEW_PREF_DEFAULTS[id] as Record<string, unknown>
    if (!own(prev, key) && own(additive, key) && sameValue(additive[key], value)) continue
    changed[key] = value
    any = true
  }
  if (!any) return
  commit(id, { ...entry, prefs: { ...entry.prefs, ...changed } })
}

export function setPageViewPage(id: PageViewId, page: number): void {
  const entry = getPageView(id)
  if (entry.page === page) return
  commit(id, { ...entry, page })
}

/** The page's defaults and pager page 1. */
export function resetPageView(id: PageViewId): void {
  const entry = getPageView(id)
  if (entry.prefs === DEFAULT_PREFS[id] && entry.page === 1) return
  commit(id, { prefs: DEFAULT_PREFS[id], page: 1 } as PageViewEntry<typeof id>)
}

/** Boot: the stored prefs (hydrated) once; pager pages stay. One notify per page after all are set. */
export function hydratePageViews(prefs: PersistedViewPrefs): void {
  const changed: PageViewId[] = []
  const next = { ...entries }
  for (const id of PAGE_VIEW_IDS) {
    if (prefs[id] === entries[id].prefs) continue
    ;(next as Record<PageViewId, PageViewEntry<PageViewId>>)[id] = { ...entries[id], prefs: prefs[id] }
    changed.push(id)
  }
  if (!changed.length) return
  entries = next
  notify(changed)
}

/** A new App instance starts from the defaults; listeners stay. */
export function resetPageViewStore(): void {
  const changed = PAGE_VIEW_IDS.filter((id) => entries[id].prefs !== DEFAULT_PREFS[id] || entries[id].page !== 1)
  if (!changed.length) return
  entries = initialEntries()
  notify(changed)
}

/** What useViewPrefsPersistence stores: the page prefs, no pager page. */
export function getPersistedViewPrefs(): PersistedViewPrefs {
  return {
    library: entries.library.prefs,
    browse: entries.browse.prefs,
    missing: entries.missing.prefs,
    pending: entries.pending.prefs,
    awaiting: entries.awaiting.prefs,
    incomplete: entries.incomplete.prefs
  }
}

export function resetPageViewStoreForTests(): void {
  entries = initialEntries()
  for (const id of PAGE_VIEW_IDS) listeners[id].clear()
}
