import { RATING_FILTER_OPTIONS, type RatingFilter } from '../../shared/rating-filter'
import type { BrowseSort, DeferredSort, LibrarySort, MissingSort, PendingSort } from './list-sort'
import {
  normalizeBrowseSort,
  normalizeDeferredSort,
  normalizeLibrarySort,
  normalizeMissingSort,
  normalizePendingSort
} from './list-sort'

export type { BrowseSort, DeferredSort, LibrarySort, MissingSort, PendingSort } from './list-sort'
export {
  BROWSE_SORT_OPTIONS,
  DEFERRED_SORT_OPTIONS,
  LIBRARY_SORT_OPTIONS,
  MISSING_SORT_OPTIONS,
  PENDING_SORT_OPTIONS,
  normalizeBrowseSort,
  normalizeDeferredSort,
  normalizeLibrarySort,
  normalizeMissingSort,
  normalizePendingSort
} from './list-sort'

/** Library sidebar / toolbar filter (preserve-filters snapshot). */
export type LibraryFilter =
  | { type: 'all' }
  | { type: 'untagged' }
  | { type: 'unrecognized' }
  | { type: 'routing'; name: string }
  | { type: 'subfolder'; name: string }
  | { type: 'civitai'; name: string }
  | { type: 'cluster'; key: string }
  | { type: 'baseModel'; name: string }
  | { type: 'session' }
  | { type: 'alwaysUpdate' }
  | { type: 'unavailable' }
  | { type: 'byDate'; day: string }
  | { type: 'byDateRange'; from: string; to: string }

export interface LibraryViewPrefs {
  libraryFilter: LibraryFilter
  /** Stacks with main filters; tag/folder filters ignore this (show everything for the tag). */
  modelTypeFilter: string | null
  librarySort: LibrarySort
  nsfwFilter: RatingFilter
  hideFolderAssigned: boolean
  /** Keep models whose routing tag is in libraryExcludedTags when hide folder-assigned is on. */
  ignoreExcludedTags: boolean
  /**
   * Hide models whose every Civitai tag already has a Tag Folders rule —
   * focus on cards that still need tag assignment.
   */
  hideFullyTagged: boolean
  /** Temporarily hide folder-assigned tags (mapped/final) on library cards. */
  hideAllAssignedTags: boolean
  modelSearch: string
  modelLetter: string | null
  /** Filter sidebar expanded (default true). */
  sidebarExpanded: boolean
}

export const DEFAULT_LIBRARY_VIEW_PREFS: LibraryViewPrefs = {
  libraryFilter: { type: 'all' },
  modelTypeFilter: null,
  librarySort: 'recent',
  nsfwFilter: 'all',
  hideFolderAssigned: false,
  ignoreExcludedTags: false,
  hideFullyTagged: false,
  hideAllAssignedTags: false,
  modelSearch: '',
  modelLetter: null,
  sidebarExpanded: true
}

/** Browse show/hide checkboxes + sort (preserve-filters snapshot). */
export interface BrowseViewPrefs {
  onlyMissing: boolean
  hideBanned: boolean
  hideAwaitingAccess: boolean
  showAwaitingConfirm: boolean
  /** Show Updates versions the user skipped (per versionId). Default off. */
  showSkipped: boolean
  showBlockedModels: boolean
  browseSort: BrowseSort
  ratingFilter: RatingFilter
  searchQuery: string
  tagFilter: string | null
  /** Model type label (LoRA, Checkpoint, …); null = All types. */
  modelTypeFilter: string | null
}

export const DEFAULT_BROWSE_VIEW_PREFS: BrowseViewPrefs = {
  onlyMissing: true,
  hideBanned: true,
  hideAwaitingAccess: true,
  showAwaitingConfirm: false,
  showSkipped: false,
  showBlockedModels: false,
  browseSort: 'recent',
  ratingFilter: 'all',
  searchQuery: '',
  tagFilter: null,
  modelTypeFilter: null
}

/** Missing sidebar / toolbar (preserve-filters snapshot). */
export interface MissingViewPrefs {
  hideBanned: boolean
  hidePaused: boolean
  hideSeen: boolean
  /** When true, hovering a full ban card marks it seen. Default off — browse without marking. */
  markSeenMode: boolean
  showForgotten: boolean
  /** Hide Missing (404 / not-found) cards so the tab focuses on ban / pause / tag reviews. */
  hideMissing: boolean
  sortMode: MissingSort
  ratingFilter: RatingFilter
  search: string
  sidebarExpanded: boolean
  /** Case-insensitive base model filter (uppercase label). */
  baseModelFilter: string | null
}

// Hide banned / Hide paused default off = the view Missing opens with; with Preserve filters on the stored value comes
// back.
export const DEFAULT_MISSING_VIEW_PREFS: MissingViewPrefs = {
  hideBanned: false,
  hidePaused: false,
  hideSeen: true,
  markSeenMode: false,
  showForgotten: false,
  hideMissing: true,
  sortMode: 'recent',
  ratingFilter: 'all',
  search: '',
  sidebarExpanded: true,
  baseModelFilter: null
}

/** Updates sidebar / toolbar filter (status / base model — model type stacks separately). */
export type PendingSideFilter =
  | { type: 'all' }
  | { type: 'baseModel'; name: string }
  | { type: 'unseen' }
  | { type: 'skipped' }
  | { type: 'forgotten' }
  /** The models with Always update on (not their offers); not restored at the next open, like the status filters. */
  | { type: 'alwaysUpdate' }

export interface PendingViewPrefs {
  hideSeen: boolean
  /** Hide Done (temporary) cards and versions already queued for download. */
  hideConfirmed: boolean
  markSeenMode: boolean
  showForgotten: boolean
  showSkipped: boolean
  sortMode: PendingSort
  ratingFilter: RatingFilter
  search: string
  sideFilter: PendingSideFilter
  /** Stacks with sideFilter (LoRA ∩ Unseen, etc.). */
  modelTypeFilter: string | null
  sidebarExpanded: boolean
}

export const DEFAULT_PENDING_VIEW_PREFS: PendingViewPrefs = {
  hideSeen: false,
  /** Off by default so Settings → Show temporary can keep Done/queued cards in place. */
  hideConfirmed: false,
  markSeenMode: false,
  showForgotten: false,
  showSkipped: false,
  sortMode: 'recent',
  ratingFilter: 'all',
  search: '',
  sideFilter: { type: 'all' },
  modelTypeFilter: null,
  sidebarExpanded: true
}

/** Early access sidebar filter (status / base model; model type stacks separately). */
export type AwaitingSideFilter =
  | { type: 'all' }
  | { type: 'sessionNew' }
  | { type: 'wait' }
  | { type: 'buy' }
  /** Key / login refusals (auth, forbidden), checked only by the user's Retry. */
  | { type: 'key' }
  | { type: 'favorites' }
  | { type: 'banPauseReview' }
  | { type: 'sessionBans' }
  | { type: 'sessionPause' }
  | { type: 'baseModel'; name: string }

export type AwaitingKindFilter = 'all' | 'bannedByTag' | 'pausedByTag'

/**
 * The Early access view, stored as `viewPrefs.awaiting` (replaces the unused
 * DeferredViewPrefs; its `deferredSort` key is kept). Session only, never here: pager page, unlock-day filter, sidebar
 * search, section open state.
 */
export interface AwaitingViewPrefs {
  search: string
  ratingFilter: RatingFilter
  deferredSort: DeferredSort
  sideFilter: AwaitingSideFilter
  kindFilter: AwaitingKindFilter
  hideBanned: boolean
  hidePaused: boolean
  hideSeen: boolean
  markSeenMode: boolean
  modelTypeFilter: string | null
  sidebarExpanded: boolean
  /** The sort direction button (false = the default order). */
  sortAscending: boolean
}

export const DEFAULT_AWAITING_VIEW_PREFS: AwaitingViewPrefs = {
  search: '',
  ratingFilter: 'all',
  deferredSort: 'unlock',
  sideFilter: { type: 'all' },
  kindFilter: 'all',
  hideBanned: true,
  hidePaused: true,
  hideSeen: false,
  markSeenMode: false,
  modelTypeFilter: null,
  sidebarExpanded: true,
  sortAscending: false
}

const AWAITING_SIDE_TYPES = ['all', 'sessionNew', 'wait', 'buy', 'key', 'favorites', 'banPauseReview', 'sessionBans', 'sessionPause'] as const
const AWAITING_KIND_FILTERS: readonly AwaitingKindFilter[] = ['all', 'bannedByTag', 'pausedByTag']

/** Incomplete sidebar status filter. */
export type IncompleteSideFilter = 'all' | 'waiting' | 'ready'
const INCOMPLETE_SIDE_FILTERS: readonly IncompleteSideFilter[] = ['all', 'waiting', 'ready']

/**
 * The Incomplete view, stored as `viewPrefs.incomplete`. `search` is the page's search field. The page has no sort
 * select, no sort direction and no pager.
 */
export interface IncompleteViewPrefs {
  search: string
  ratingFilter: RatingFilter
  sideFilter: IncompleteSideFilter
  modelTypeFilter: string | null
  baseModelFilter: string | null
  sidebarExpanded: boolean
}

export const DEFAULT_INCOMPLETE_VIEW_PREFS: IncompleteViewPrefs = {
  search: '',
  ratingFilter: 'all',
  sideFilter: 'all',
  modelTypeFilter: null,
  baseModelFilter: null,
  sidebarExpanded: true
}

/** Coerce persisted / partial prefs (legacy `default` sort → `recent`). */
export function coerceLibraryViewPrefs(raw: Partial<LibraryViewPrefs> | null | undefined): LibraryViewPrefs {
  const base = { ...DEFAULT_LIBRARY_VIEW_PREFS, ...(raw ?? {}) }
  const rawFilter = base.libraryFilter as { type?: string; name?: string } | null | undefined
  let modelTypeFilter =
    typeof base.modelTypeFilter === 'string' && base.modelTypeFilter.trim()
      ? base.modelTypeFilter.trim()
      : null
  let libraryFilter: LibraryFilter = { type: 'all' }
  if (rawFilter && typeof rawFilter === 'object' && typeof rawFilter.type === 'string') {
    if (rawFilter.type === 'modelType' && typeof rawFilter.name === 'string' && rawFilter.name.trim()) {
      modelTypeFilter = rawFilter.name.trim().toUpperCase() === 'CHECKPOINT' ? 'CHECKPOINT' : 'LORA'
      libraryFilter = { type: 'all' }
    } else if (
      rawFilter.type === 'all' ||
      rawFilter.type === 'untagged' ||
      rawFilter.type === 'unrecognized' ||
      rawFilter.type === 'session' ||
      rawFilter.type === 'alwaysUpdate' ||
      rawFilter.type === 'unavailable'
    ) {
      libraryFilter = { type: rawFilter.type }
    } else if (
      (rawFilter.type === 'routing' ||
        rawFilter.type === 'subfolder' ||
        rawFilter.type === 'civitai' ||
        rawFilter.type === 'baseModel') &&
      typeof rawFilter.name === 'string'
    ) {
      libraryFilter = { type: rawFilter.type, name: rawFilter.name } as LibraryFilter
    } else if (rawFilter.type === 'cluster' && typeof (rawFilter as { key?: string }).key === 'string') {
      libraryFilter = { type: 'cluster', key: (rawFilter as { key: string }).key }
    } else if (rawFilter.type === 'byDate' && typeof (rawFilter as { day?: string }).day === 'string') {
      libraryFilter = { type: 'byDate', day: (rawFilter as { day: string }).day }
    } else if (
      rawFilter.type === 'byDateRange' &&
      typeof (rawFilter as { from?: string }).from === 'string' &&
      typeof (rawFilter as { to?: string }).to === 'string'
    ) {
      libraryFilter = {
        type: 'byDateRange',
        from: (rawFilter as { from: string }).from,
        to: (rawFilter as { to: string }).to
      }
    }
  }
  return {
    ...base,
    librarySort: normalizeLibrarySort(base.librarySort),
    libraryFilter,
    modelTypeFilter,
    hideFullyTagged: base.hideFullyTagged === true
  }
}

export function coerceBrowseViewPrefs(raw: Partial<BrowseViewPrefs> | null | undefined): BrowseViewPrefs {
  const base = { ...DEFAULT_BROWSE_VIEW_PREFS, ...(raw ?? {}) }
  return {
    ...base,
    browseSort: normalizeBrowseSort(base.browseSort),
    showSkipped: base.showSkipped === true,
    modelTypeFilter:
      typeof base.modelTypeFilter === 'string' && base.modelTypeFilter.trim()
        ? base.modelTypeFilter.trim()
        : null
  }
}

export function coerceMissingViewPrefs(raw: Partial<MissingViewPrefs> | null | undefined): MissingViewPrefs {
  const base = { ...DEFAULT_MISSING_VIEW_PREFS, ...(raw ?? {}) }
  return {
    ...base,
    // Forgotten is a sidebar filter, never a restored view (like Pending).
    showForgotten: false,
    sortMode: normalizeMissingSort(base.sortMode),
    ratingFilter: (base.ratingFilter as RatingFilter | undefined) ?? 'all',
    baseModelFilter:
      typeof base.baseModelFilter === 'string' && base.baseModelFilter.trim()
        ? base.baseModelFilter.trim()
        : null
  }
}

export function coercePendingViewPrefs(raw: Partial<PendingViewPrefs> | null | undefined): PendingViewPrefs {
  const base = { ...DEFAULT_PENDING_VIEW_PREFS, ...(raw ?? {}) }
  const side = base.sideFilter as { type?: string; name?: string } | null | undefined
  // Legacy: modelType lived inside sideFilter — lift into modelTypeFilter.
  let modelTypeFilter =
    typeof base.modelTypeFilter === 'string' && base.modelTypeFilter.trim()
      ? base.modelTypeFilter.trim()
      : null
  let sideFilter: PendingSideFilter = { type: 'all' }
  if (side && typeof side === 'object' && typeof side.type === 'string') {
    if (side.type === 'modelType' && typeof side.name === 'string' && side.name.trim()) {
      modelTypeFilter = side.name.trim()
      sideFilter = { type: 'all' }
    } else if (side.type === 'baseModel' && typeof side.name === 'string') {
      sideFilter = { type: 'baseModel', name: side.name }
    } else if (
      side.type === 'all' ||
      side.type === 'unseen' ||
      side.type === 'skipped'
    ) {
      sideFilter = { type: side.type }
    }
  }
  return {
    ...base,
    hideConfirmed: base.hideConfirmed === true,
    showForgotten: false,
    sortMode: normalizePendingSort(base.sortMode),
    ratingFilter: base.ratingFilter ?? 'all',
    sideFilter,
    modelTypeFilter
  }
}

function coerceAwaitingViewPrefs(raw: Partial<AwaitingViewPrefs> | null | undefined): AwaitingViewPrefs {
  const base = { ...DEFAULT_AWAITING_VIEW_PREFS, ...(raw ?? {}) }
  const side = base.sideFilter as { type?: unknown; name?: unknown } | null | undefined
  let sideFilter: AwaitingSideFilter = { type: 'all' }
  if (side && typeof side === 'object') {
    if (side.type === 'baseModel' && typeof side.name === 'string' && side.name.trim()) {
      sideFilter = { type: 'baseModel', name: side.name }
    } else if ((AWAITING_SIDE_TYPES as readonly unknown[]).includes(side.type)) {
      sideFilter = { type: side.type as (typeof AWAITING_SIDE_TYPES)[number] }
    }
  }
  return {
    ...base,
    ratingFilter: RATING_FILTER_OPTIONS.includes(base.ratingFilter) ? base.ratingFilter : 'all',
    deferredSort: normalizeDeferredSort(base.deferredSort),
    sideFilter,
    kindFilter: AWAITING_KIND_FILTERS.includes(base.kindFilter) ? base.kindFilter : 'all',
    modelTypeFilter:
      typeof base.modelTypeFilter === 'string' && base.modelTypeFilter.trim() ? base.modelTypeFilter : null
  }
}

function coerceIncompleteViewPrefs(raw: Partial<IncompleteViewPrefs> | null | undefined): IncompleteViewPrefs {
  const base = { ...DEFAULT_INCOMPLETE_VIEW_PREFS, ...(raw ?? {}) }
  const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value : null)
  return {
    search: typeof base.search === 'string' ? base.search : '',
    ratingFilter: RATING_FILTER_OPTIONS.includes(base.ratingFilter) ? base.ratingFilter : 'all',
    sideFilter: INCOMPLETE_SIDE_FILTERS.includes(base.sideFilter) ? base.sideFilter : 'all',
    modelTypeFilter: text(base.modelTypeFilter),
    baseModelFilter: text(base.baseModelFilter),
    sidebarExpanded: base.sidebarExpanded !== false
  }
}

/**
 * Keys a stored page entry may hold beyond the base prefs (additive only, no key renamed). A key is read only with the
 * default's type and is absent until a page writes it (`sortAscending`); the page store keeps it when a page reports
 * prefs without it.
 */
export interface AdditiveViewPrefs {
  sortAscending?: boolean
}

// Library, Browse, Missing and Updates add `sortAscending`. Early access stores its direction as one of its own keys, nothing
// additive. Incomplete has no sort.
export const ADDITIVE_VIEW_PREF_DEFAULTS: Record<
  'library' | 'browse' | 'missing' | 'pending' | 'awaiting' | 'incomplete',
  AdditiveViewPrefs
> = {
  library: { sortAscending: false },
  browse: { sortAscending: false },
  missing: { sortAscending: false },
  pending: { sortAscending: false },
  awaiting: {},
  incomplete: {}
}

/** The pages whose prefs Preserve filters keeps. */
export interface PersistedViewPrefs {
  library: LibraryViewPrefs & AdditiveViewPrefs
  browse: BrowseViewPrefs & AdditiveViewPrefs
  missing: MissingViewPrefs & AdditiveViewPrefs
  pending: PendingViewPrefs & AdditiveViewPrefs
  awaiting: AwaitingViewPrefs
  incomplete: IncompleteViewPrefs
}

/**
 * Keys of `defaults` only, each with the default's type (null defaults take a string; object defaults take a
 * plain object, checked by the page's coerce function). The settings file can be edited by hand.
 */
function pickStoredPrefs<P extends object>(defaults: P, raw: unknown): Partial<P> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const source = raw as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [key, fallback] of Object.entries(defaults)) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue
    const value = source[key]
    if (viewPrefValueFits(fallback, value)) out[key] = value
  }
  return out as Partial<P>
}

/** The additive keys a stored entry holds with the default's type (none: nothing added, the old shape stays). */
function pickAdditivePrefs(page: keyof typeof ADDITIVE_VIEW_PREF_DEFAULTS, raw: unknown): AdditiveViewPrefs {
  return pickStoredPrefs(ADDITIVE_VIEW_PREF_DEFAULTS[page], raw)
}

/** Stored prefs (main `viewPrefs:get`, any shape) to full page prefs; anything unusable falls back to the default. */
export function hydrateViewPrefs(stored: unknown): PersistedViewPrefs {
  const pages = (typeof stored === 'object' && stored !== null ? stored : {}) as Record<string, unknown>
  return {
    library: {
      ...coerceLibraryViewPrefs(pickStoredPrefs(DEFAULT_LIBRARY_VIEW_PREFS, pages.library)),
      ...pickAdditivePrefs('library', pages.library)
    },
    browse: {
      ...coerceBrowseViewPrefs(pickStoredPrefs(DEFAULT_BROWSE_VIEW_PREFS, pages.browse)),
      ...pickAdditivePrefs('browse', pages.browse)
    },
    missing: {
      ...coerceMissingViewPrefs(pickStoredPrefs(DEFAULT_MISSING_VIEW_PREFS, pages.missing)),
      ...pickAdditivePrefs('missing', pages.missing)
    },
    pending: {
      ...coercePendingViewPrefs(pickStoredPrefs(DEFAULT_PENDING_VIEW_PREFS, pages.pending)),
      ...pickAdditivePrefs('pending', pages.pending)
    },
    awaiting: coerceAwaitingViewPrefs(pickStoredPrefs(DEFAULT_AWAITING_VIEW_PREFS, pages.awaiting)),
    incomplete: coerceIncompleteViewPrefs(pickStoredPrefs(DEFAULT_INCOMPLETE_VIEW_PREFS, pages.incomplete))
  }
}

/** Each page's search key; the search lives for the session only (tab switches, Back). */
const SESSION_ONLY_SEARCH_KEYS = {
  library: 'modelSearch',
  browse: 'searchQuery',
  missing: 'search',
  pending: 'search',
  awaiting: 'search',
  incomplete: 'search'
} as const satisfies { [P in keyof PersistedViewPrefs]: keyof PersistedViewPrefs[P] }

/**
 * The prefs without the page searches: what is saved, and what boot restores (a search an older version stored is
 * dropped). A page without a search keeps its object.
 */
export function withoutSessionOnlyViewPrefs(prefs: PersistedViewPrefs): PersistedViewPrefs {
  const out = { ...prefs } as Record<keyof PersistedViewPrefs, object>
  for (const [page, key] of Object.entries(SESSION_ONLY_SEARCH_KEYS) as [keyof PersistedViewPrefs, string][]) {
    const entry = prefs[page] as unknown as Record<string, unknown>
    if (entry[key] !== '') out[page] = { ...entry, [key]: '' }
  }
  return out as PersistedViewPrefs
}

/** The keys a page's prefs may hold (its defaults and its additive keys), each with the default's value for its type. */
export function viewPrefKeyDefaults(page: keyof PersistedViewPrefs): Readonly<Record<string, unknown>> {
  const base: Record<keyof PersistedViewPrefs, object> = {
    library: DEFAULT_LIBRARY_VIEW_PREFS,
    browse: DEFAULT_BROWSE_VIEW_PREFS,
    missing: DEFAULT_MISSING_VIEW_PREFS,
    pending: DEFAULT_PENDING_VIEW_PREFS,
    awaiting: DEFAULT_AWAITING_VIEW_PREFS,
    incomplete: DEFAULT_INCOMPLETE_VIEW_PREFS
  }
  return { ...base[page], ...ADDITIVE_VIEW_PREF_DEFAULTS[page] }
}

/** True when `value` may be stored under a key whose default is `fallback` (pickStoredPrefs' type rule). */
export function viewPrefValueFits(fallback: unknown, value: unknown): boolean {
  if (fallback === null) return value === null || typeof value === 'string'
  if (typeof fallback === 'object') return typeof value === 'object' && value !== null && !Array.isArray(value)
  return typeof value === typeof fallback
}

/** One flag, one label: the Settings row says whether the prefs survive a restart. */
export function preserveFiltersLabelKeys(persist: boolean): {
  label: 'settings.fields.preserveFilters' | 'settings.fields.preserveFiltersSession'
  note: 'settings.notes.preserveFilters' | 'settings.notes.preserveFiltersSession'
} {
  return persist
    ? { label: 'settings.fields.preserveFilters', note: 'settings.notes.preserveFilters' }
    : { label: 'settings.fields.preserveFiltersSession', note: 'settings.notes.preserveFiltersSession' }
}
