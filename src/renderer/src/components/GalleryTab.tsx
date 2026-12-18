import { useForgetModel } from '../hooks/useForgetModel'
import { useBanScope } from '../hooks/useBanScope'
import { BanMenuRow } from './BanMenuRow'
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, memo, startTransition, type MouseEvent, type RefObject } from 'react'
import type {
  BannedModel,
  InventoryRecord,
  TagFolderRule
} from '../../../shared/types'
import type { ModelDetailTarget } from './ModelDetailModal'
import { LibraryModelCard } from './LibraryModelCard'
import { LibraryQualityPairCard } from './LibraryQualityPairCard'
import {
  buildQualityTierPairUnits,
  tierScannableFromInventory,
  type QualityTierGridUnit
} from '../../../shared/quality-tier-pair'
import { useModelCardPreviewOverrides } from '../hooks/useModelCardPreviewOverrides'
import type { ModelCardPreviewOverride } from '../utils/model-card-preview'
import { libraryCardPreviewSource } from '../utils/model-card-preview'
import { aggregateResultTags, domainLabel, getModelPageUrl } from '../../../shared/utils'
import type { CivitaiDomain, CivitaiDomainSetting } from '../../../shared/types'
import {
  countModelsByRatingFilter,
  matchesRatingFilter,
  patchForRatingLevel,
  RATING_FILTER_OPTIONS,
  type RatingFilter
} from '../../../shared/rating-filter'
import { useI18n } from '../i18n/context'
import { useTagVisibility } from '../tag-visibility'
import { ipcErrorText } from '../utils/ipc-error'
import { modelNameText } from '../utils/civitai-labels'
import {
  findRuleForTag,
  namesForRoutingFilter,
  parseTagRuleNames,
  ruleCoversTag,
  countInventoryInTagSubfolder,
  collectCustomAssignmentSidebarEntries,
  collectTagSubfolderRoutes,
  displayFolderForTag,
  recordMatchesTagSubfolder,
  recordMatchesCustomAssignmentTag,
  customAssignmentPrimaryTag,
  subfolderNameForRule,
  isCustomTagFolderRule,
  normalizeHiddenTags,
  isUnsortedRoutingTag,
  expandCivitaiTagNames,
  bindModelTagsToFolderRule
} from '../../../shared/tag-routing'
import {
  buildTagClusters,
  buildPrimaryClusterKeyLookup,
  recordMatchesCluster,
  type TagCluster
} from '../../../shared/tag-cluster'
import { contextMenuButtonProps, ContextMenuPortal } from '../utils/context-menu'
import { useResultsWindow } from '../hooks/useResultsWindow'
import { ResultsPager } from './ResultsPager'
import { SidebarDownloadCalendar } from './SidebarDownloadCalendar'
import { AssignModelToTagModal } from './AssignModelToTagModal'
import { scrollResultsAnchorIntoView } from '../utils/scroll-results'
import { itemDayKey, localDayKey, shiftDayKey } from '../utils/local-day'
import {
  normalizeResultsDisplayMode,
  normalizeResultsPageSize
} from '../../../shared/results-display'
import { isUnrecognizedInventoryRecord } from '../../../shared/local-inventory'
import { fuzzyTagMatch } from '../../../shared/tag-fuzzy'
import { aggregateBaseModelOptions, baseModelLabel, baseModelsMatch } from '../../../shared/base-model-label'
import { isModelTakenDown, isModelArchived } from '../../../shared/civitai-meta'
import { textMatchesListSearch } from '../../../shared/list-search'
import {
  LIBRARY_SORT_OPTIONS,
  normalizeLibrarySort,
  type LibraryFilter,
  type LibrarySort
} from '../view-prefs'
import { usePageView } from '../hooks/usePageView'
import { useCardContextMenu } from '../hooks/useCardContextMenu'
import { useSelection } from '../hooks/useSelection'
import {
  refreshAutoUpdateModels,
  setAutoUpdateModelLocal,
  useAutoUpdateModels
} from '../hooks/useAutoUpdateModels'
import { getPageView, resetPageView } from '../utils/page-view-store'
import { useCardRoving } from './card/useCardRoving'
import { PageToolbar } from './page/PageToolbar'
import { compareOptionalCount } from '../list-sort'
import { SkippedTagsPanel } from './SkippedTagsPanel'
import { folderLabelForRecord, recordTagsFullyAssigned } from './gallery-card-utils'
import { CardGridSkeleton } from './ui/CardGridSkeleton'
import { EmptyState } from './ui/EmptyState'

interface Props {
  inventory: InventoryRecord[]
  /** The first Library read after startup has not answered yet (skeleton instead of an empty list). */
  listLoading?: boolean
  tagRules: TagFolderRule[]
  domain: CivitaiDomainSetting
  defaultLinkDomain: CivitaiDomain
  uiExtended?: boolean
  banFunctionMode?: boolean
  onBanFunctionModeChange?: (enabled: boolean) => void
  fastTagMode?: boolean
  onFastTagModeChange?: (enabled: boolean) => void
  libraryExcludedTags?: string[]
  onLibraryExcludedTagsChange?: (tags: string[]) => Promise<void>
  /** Permanent ban-by-tag chips (purple). */
  blockedTags?: string[]
  /** Browse pause/exclude chips (amber). */
  pausedTags?: string[]
  /** Same pool as Tag folders (for Fast tag suggestions). */
  tagSuggestions?: string[]
  /** When false, skip Fast tag / bulk move confirmation. Default true. */
  confirmTagFolderMoves?: boolean
  /** Show custom assignment tag + relative subfolder paths (default on). */
  showCustomAssignmentSubfolders?: boolean
  onSaveTagRules: (rules: TagFolderRule[]) => Promise<void>
  focusModelId?: number | null
  /** Prefill Library search (Updates → Open in Library). */
  focusModelName?: string | null
  onFocusHandled?: () => void
  focusCivitaiTag?: string | null
  onFocusTagHandled?: () => void
  /** Open Tag folders with this Civitai tag prefilled in search. */
  onOpenTagFolders?: (
    tag: string,
    returnTo?: { kind: 'gallery'; modelId: number; versionId: number; modelName: string }
  ) => void
  onRefresh: () => Promise<void>
  onRepairPreviews?: () => Promise<void>
  previewRepairBusy?: boolean
  onBusyAction?: <T>(message: string, action: () => Promise<T>, subMessage?: string) => Promise<T>
  syncMessage?: string | null
  loraFolder?: string
  checkpointFolder?: string
  sessionDownloadIds?: number[]
  highlightVersionIds?: number[]
  /** Open Library on Session downloads (from +badge). Show List must leave this false. */
  preferSessionFilter?: boolean
  onPreferSessionHandled?: () => void
  /** Settings → Preserve filters: the page view store entry outlives the page (else it is reset at mount / unmount). */
  preserveView?: boolean
  isActive?: boolean
  resultsDisplayMode?: import('../../../shared/results-display').ResultsDisplayMode
  resultsPageSize?: import('../../../shared/results-display').ResultsPageSize
  onOpenModelDetail?: (target: ModelDetailTarget) => void
  /** Early-access favorites — pin matching models to the top of Library. */
  eaFavoriteIds?: number[]
  onToggleEaFavorite?: (modelId: number) => void
  /** Per-version cache buster for library thumbnail `<img>` after preview save. */
  libraryPreviewCacheBust?: Record<number, number>
  /** Play video preview on hover (Settings). */
  browseVideoPreviews?: boolean
  /**
   * Library sidebar tag counts / clusters (Settings → Tag stats).
   * Default off — expensive with large libraries.
   */
  showTagStats?: boolean
  /** Notify parent after version-scoped exclude so Browse cards update. */
  onBannedChange?: (
    modelId: number,
    banned: boolean,
    stub?: {
      name?: string
      versionId?: number
      baseModel?: string
      creator?: string
      previewUrl?: string
    }
  ) => void
  /** Patch App inventory after exclude/delete without a full disk scan. */
  onInventoryVersionsRemoved?: (versionIds: number[]) => void
}

/** The view keys a one-shot jump may set. */
type LibraryJumpKey = 'libraryFilter' | 'modelTypeFilter' | 'modelSearch' | 'modelLetter'
/**
 * Keys that change together: a tag-style filter clears the model type and a type drops a tag-style
 * filter; Clear empties search and letter. A user change of one releases its group, so the store never gets half of
 * a jump's view.
 */
const LIBRARY_JUMP_GROUPS: readonly (readonly LibraryJumpKey[])[] = [
  ['libraryFilter', 'modelTypeFilter'],
  ['modelSearch', 'modelLetter']
]
const sameViewValue = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

interface ContextMenuState {
  x: number
  y: number
  modelId: number
  modelName: string
  versionId?: number
}

function recordInDownloadDay(r: InventoryRecord, day: string): boolean {
  return itemDayKey(r.downloadedAt) === day
}

function recordInDownloadRange(r: InventoryRecord, from: string, to: string): boolean {
  const day = itemDayKey(r.downloadedAt)
  if (!day) return false
  return day >= from && day <= to
}

function isLibraryTagStyleFilter(f: LibraryFilter): boolean {
  return (
    f.type === 'routing' ||
    f.type === 'subfolder' ||
    f.type === 'civitai' ||
    f.type === 'cluster'
  )
}

/** LoRA / Checkpoint match for Library model-type filter + sidebar counts. */
function recordMatchesLibraryModelType(
  r: InventoryRecord,
  wantRaw: string,
  checkpointFolder: string
): boolean {
  const want = wantRaw.trim().toUpperCase()
  const mt = (r.modelType || '').trim().toUpperCase()
  if (mt) return mt === want || (want === 'LORA' && mt !== 'CHECKPOINT')
  const folder = r.outputFolder.replace(/\\/g, '/').toLowerCase()
  const ckpt = checkpointFolder.replace(/\\/g, '/').toLowerCase()
  const isCkpt = Boolean(ckpt && folder.startsWith(ckpt))
  return want === 'CHECKPOINT' ? isCkpt : !isCkpt
}

function aggregateModelTags(inventory: InventoryRecord[]): Array<{ name: string; count: number }> {
  const map = new Map<string, number>()
  for (const r of inventory) {
    for (const raw of expandCivitaiTagNames(r.civitaiTags)) {
      const name = raw.trim()
      if (!name) continue
      map.set(name, (map.get(name) ?? 0) + 1)
    }
  }
  return [...map.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
}

function newId(): string {
  return crypto.randomUUID()
}

function GalleryTabInner({
  inventory,
  listLoading = false,
  tagRules,
  domain,
  defaultLinkDomain,
  uiExtended = false,
  banFunctionMode = false,
  onBanFunctionModeChange,
  fastTagMode = false,
  onFastTagModeChange,
  libraryExcludedTags = [],
  onLibraryExcludedTagsChange,
  blockedTags = [],
  pausedTags = [],
  tagSuggestions = [],
  confirmTagFolderMoves = true,
  showCustomAssignmentSubfolders = true,
  onSaveTagRules,
  focusModelId,
  focusModelName,
  onFocusHandled,
  focusCivitaiTag,
  onFocusTagHandled,
  onOpenTagFolders,
  onRefresh,
  onRepairPreviews,
  previewRepairBusy = false,
  onBusyAction,
  syncMessage,
  loraFolder = '',
  checkpointFolder = '',
  sessionDownloadIds = [],
  highlightVersionIds = [],
  preferSessionFilter = false,
  onPreferSessionHandled,
  preserveView = false,
  isActive = false,
  resultsDisplayMode: resultsDisplayModeProp = 'autoAdvance',
  resultsPageSize: resultsPageSizeProp = 100,
  onOpenModelDetail,
  eaFavoriteIds = [],
  onToggleEaFavorite,
  libraryPreviewCacheBust,
  browseVideoPreviews = false,
  showTagStats = false,
  onBannedChange,
  onInventoryVersionsRemoved
}: Props) {
  const { t, locale } = useI18n()
  const tagVisibility = useTagVisibility()
  const { requestForget, confirmation: forgetConfirmation } = useForgetModel()
  const resultsDisplayMode = normalizeResultsDisplayMode(resultsDisplayModeProp)
  const resultsPageSize = normalizeResultsPageSize(resultsPageSizeProp)
  // The view lives in the page view store entry `library` (as on Missing). Preserve filters
  // off: the page opens with its defaults (reset before the first read and at unmount; nobody follows the entry then:
  // App only while Preserve filters is on). The page keeps its view in local state (read once here) and reports it with
  // `set`, so a change renders this page once.
  const preserveViewRef = useRef(preserveView)
  preserveViewRef.current = preserveView
  useState(() => {
    if (!preserveView) resetPageView('library')
  })
  const view = usePageView('library', { live: false })
  const stored = view.prefs
  const openOnSession = preferSessionFilter && focusModelId == null
  /**
   * A one-shot jump (Show in Library / Activity "Library →", Tag Folders "Show in Library",
   * the Session badge) sets the view, never the stored prefs: the values it set are held here and not reported until
   * the user changes that key. Only a value that differs from the stored one is held (an equal
   * value is the page's own view already).
   */
  const jumpHeldRef = useRef<Partial<Record<LibraryJumpKey, unknown>>>(
    openOnSession ? { libraryFilter: { type: 'session' } } : {}
  )
  const holdJumpView = useCallback((held: Partial<Record<LibraryJumpKey, unknown>>) => {
    const own = getPageView('library').prefs
    const next = { ...jumpHeldRef.current }
    for (const key of Object.keys(held) as LibraryJumpKey[]) {
      if (sameViewValue(held[key], own[key])) delete next[key]
      else next[key] = held[key]
    }
    jumpHeldRef.current = next
  }, [])
  const { selected, toggle: toggleSelect, clear: clearSelection } = useSelection()
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilter>(() =>
    preferSessionFilter && focusModelId == null ? { type: 'session' } : stored.libraryFilter
  )
  const [modelTypeFilter, setModelTypeFilter] = useState<string | null>(stored.modelTypeFilter)
  /** First click in calendar; second click completes a range. */
  const [dateRangeAnchor, setDateRangeAnchor] = useState<string | null>(null)
  const [librarySort, setLibrarySort] = useState<LibrarySort>(stored.librarySort)
  /** false = newest/highest first (default); true = reverse. */
  const [sortAscending, setSortAscending] = useState(stored.sortAscending === true)
  const [nsfwFilter, setNsfwFilter] = useState<RatingFilter>(stored.nsfwFilter)
  const [hideFolderAssigned, setHideFolderAssigned] = useState(stored.hideFolderAssigned)
  const [ignoreExcludedTags, setIgnoreExcludedTags] = useState(stored.ignoreExcludedTags)
  const [hideFullyTagged, setHideFullyTagged] = useState(stored.hideFullyTagged)
  const [hideAllAssignedTags, setHideAllAssignedTags] = useState(stored.hideAllAssignedTags)
  const [tagSearch, setTagSearch] = useState('')
  const deferredTagSearch = useDeferredValue(tagSearch)
  const [modelSearch, setModelSearch] = useState(stored.modelSearch)
  const deferredModelSearch = useDeferredValue(modelSearch)
  // The typed value; the view is reported once the deferred copy caught up with it, and stored at unmount.
  const modelSearchRef = useRef(modelSearch)
  modelSearchRef.current = modelSearch
  /** Exact-model pin from Updates → Open in Library (skips full-grid search/scroll). */
  const [pinModelId, setPinModelId] = useState<number | null>(null)
  const [modelLetter, setModelLetter] = useState<string | null>(stored.modelLetter)
  const [sidebarExpanded, setSidebarExpanded] = useState(stored.sidebarExpanded)
  const [expandedClusters, setExpandedClusters] = useState<Set<string>>(new Set())
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set())
  const [sectionOpen, setSectionOpen] = useState({
    baseModels: true,
    folders: false,
    tagGroups: true
  })
  const [moving, setMoving] = useState(false)
  const [message, setMessage] = useState('')
  const { requestBan: requestBanScope, confirmation: banConfirmation } = useBanScope(setMessage)
  const [versionBanIds, setVersionBanIds] = useState<Set<number>>(() => new Set())
  const [bannedList, setBannedList] = useState<BannedModel[]>([])
  /** Instant hide on Ban — survives stale loadBanned / refresh races that caused card flicker. */
  const [pendingBanIds, setPendingBanIds] = useState<Set<number>>(() => new Set())
  /**
   * Exclude/delete: keep the card in-grid as a dimmed temporary placeholder until leaving Library
   * (same pattern as Updates/Pending). No full inventory refresh.
   */
  const [pendingHiddenVersionIds, setPendingHiddenVersionIds] = useState<Set<number>>(
    () => new Set()
  )
  /**
   * After moon / Fast-tag assign: keep the card in the current grid until leaving Library,
   * even when Hide folder-assigned / Untagged / Hide tagged would drop it.
   */
  const [heldAssignedVersionIds, setHeldAssignedVersionIds] = useState<Set<number>>(
    () => new Set()
  )
  const wasLibraryActiveRef = useRef(isActive)
  // The shared copy (a Turn off under Updates → Always update shows here at once).
  const { ids: autoUpdateModelIds } = useAutoUpdateModels()
  useEffect(() => {
    void refreshAutoUpdateModels()
  }, [inventory])
  const libraryRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const { menu: contextMenu, setMenu: setContextMenu, menuRef: contextMenuRef, open: openCardMenu } =
    useCardContextMenu<Omit<ContextMenuState, 'x' | 'y'>>()
  const openContextMenu = useCallback(
    (e: MouseEvent, modelId: number, modelName: string, versionId?: number) => openCardMenu(e, { modelId, modelName, versionId }),
    [openCardMenu]
  )
  /** Keep `.content` scroll stable across exclude/delete re-renders (Missing-style). */
  const savedContentScrollRef = useRef<number | null>(null)
  const rememberContentScroll = useCallback(() => {
    const el = document.querySelector('.content')
    if (el instanceof HTMLElement) savedContentScrollRef.current = el.scrollTop
  }, [])
  const restoreContentScroll = useCallback(() => {
    const top = savedContentScrollRef.current
    if (top == null) return
    const el = document.querySelector('.content')
    if (el instanceof HTMLElement) el.scrollTop = top
  }, [])
  const [quickAssignTarget, setQuickAssignTarget] = useState<{
    versionId: number
    modelName: string
    modelTags: string[]
    initialTag?: string
    /** model = only this card; rules = also bind selected Civitai tags (Fast tag). */
    initialScope?: 'model' | 'rules'
  } | null>(null)
  const [highlightVersionId, setHighlightVersionId] = useState<number | null>(null)
  /** Flash all owned versions of a model (Open in Library from New Versions). */
  const [highlightModelId, setHighlightModelId] = useState<number | null>(null)

  const highlightSet = useMemo(() => new Set(highlightVersionIds), [highlightVersionIds])
  const sessionSet = useMemo(() => new Set(sessionDownloadIds), [sessionDownloadIds])
  const liveEaFavoriteSet = useMemo(() => new Set(eaFavoriteIds), [eaFavoriteIds])
  /** Sort pin — only refresh when Library tab is opened (starring must not jump the grid). */
  const [pinEaFavoriteIds, setPinEaFavoriteIds] = useState<number[]>(eaFavoriteIds)
  const pinEaFavoriteSet = useMemo(() => new Set(pinEaFavoriteIds), [pinEaFavoriteIds])
  const libraryWasActiveRef = useRef(false)
  /** Session filter was applied via Library badge (+N) — clear on next open without new downloads. */
  const sessionFilterFromBadgeRef = useRef(false)

  // Auto-select Session downloads only when opening Library via badge (preferSessionFilter).
  // Do not switch filters while already on Library — sidebar entry alone is enough to review later.
  useEffect(() => {
    const justOpened = isActive && !libraryWasActiveRef.current
    libraryWasActiveRef.current = isActive
    if (justOpened) setPinEaFavoriteIds(eaFavoriteIds)
    if (!justOpened) return
    if (focusModelId != null) {
      if (preferSessionFilter) onPreferSessionHandled?.()
      return
    }
    if (preferSessionFilter) {
      setLibraryFilter({ type: 'session' })
      holdJumpView({ libraryFilter: { type: 'session' } })
      sessionFilterFromBadgeRef.current = true
      onPreferSessionHandled?.()
      return
    }
    // Badge already cleared (no new downloads) — don't keep Session from the prior badge jump: back to the page's own
    // (stored) filter, which the badge view never replaced.
    if (sessionFilterFromBadgeRef.current) {
      sessionFilterFromBadgeRef.current = false
      setLibraryFilter(getPageView('library').prefs.libraryFilter)
    }
  }, [isActive, eaFavoriteIds, focusModelId, preferSessionFilter, onPreferSessionHandled, holdJumpView])

  // Reported: the view as the user left it (each key compared by value). A key a one-shot jump set stays in the view
  // until the user changes it; Hide folder-assigned / Hide tagged are reported where the user changes them, never
  // their automatic switch-off. The deferred search, so App (which follows the entry while
  // Preserve filters is on) does not render per keystroke; while the deferred copy lags the typed text nothing is
  // reported (a jump's held search is compared with the value it set, never with the copy a render behind).
  useEffect(() => {
    if (modelSearchRef.current !== deferredModelSearch) return
    const patch: Partial<typeof stored> = {
      libraryFilter,
      modelTypeFilter,
      librarySort,
      sortAscending,
      nsfwFilter,
      ignoreExcludedTags,
      hideAllAssignedTags,
      modelSearch: deferredModelSearch,
      modelLetter,
      sidebarExpanded
    }
    const held = jumpHeldRef.current
    const own = getPageView('library').prefs
    for (const group of LIBRARY_JUMP_GROUPS) {
      const keys = group.filter((key) => key in held)
      if (!keys.length) continue
      // The user changed a key of the group (a held key away from the jump's value, or another one away from the stored
      // value): the whole group is the user's again (reported); else it stays the jump's.
      const changed = group.some((key) => !sameViewValue(patch[key], key in held ? held[key] : own[key]))
      if (changed) for (const key of keys) delete held[key]
      else for (const key of group) delete patch[key]
    }
    view.set(patch)
  }, [
    view,
    libraryFilter,
    modelTypeFilter,
    librarySort,
    sortAscending,
    nsfwFilter,
    ignoreExcludedTags,
    hideAllAssignedTags,
    deferredModelSearch,
    modelLetter,
    sidebarExpanded
  ])
  useEffect(
    () => () => {
      // Preserve filters off: the entry ends with the page (a later switch to on starts from the defaults).
      if (!preserveViewRef.current) {
        resetPageView('library')
        return
      }
      // The last typed value is stored even when the page goes before the deferred copy caught up; a jump's search
      // the user did not change stays the jump's.
      const held = jumpHeldRef.current
      const typed = modelSearchRef.current
      if (!('modelSearch' in held && sameViewValue(typed, held.modelSearch))) view.set({ modelSearch: typed })
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- unmount only; `view` (live: false) keeps its identity
    []
  )

  const bannedIds = useMemo(() => new Set(bannedList.map((b) => b.modelId)), [bannedList])
  const hiddenModelIds = useMemo(() => {
    if (pendingBanIds.size === 0) return bannedIds
    const merged = new Set(bannedIds)
    for (const id of pendingBanIds) merged.add(id)
    return merged
  }, [bannedIds, pendingBanIds])
  // Hidden tags (Tag folders ×) are not listed in the Library tag sidebar.
  const modelTags = useMemo(
    () => (showTagStats ? aggregateModelTags(inventory).filter((row) => !tagVisibility.isHidden(row.name)) : []),
    [inventory, showTagStats, tagVisibility]
  )
  const tagClusters = useMemo(() => buildTagClusters(modelTags), [modelTags])

  const inventoryForMainCounts = useMemo(() => {
    if (!modelTypeFilter) return inventory
    return inventory.filter((r) =>
      recordMatchesLibraryModelType(r, modelTypeFilter, checkpointFolder ?? '')
    )
  }, [inventory, modelTypeFilter, checkpointFolder])

  const libraryRatingCounts = useMemo(
    () =>
      countModelsByRatingFilter(
        inventoryForMainCounts.map((r) => ({ nsfw: r.isNsfw, nsfwLevel: r.nsfwLevel }))
      ),
    [inventoryForMainCounts]
  )

  const baseModelOptions = useMemo(() => {
    return aggregateBaseModelOptions(
      inventoryForMainCounts
        .filter((r) => !pendingHiddenVersionIds.has(r.versionId))
        .map((r) => r.baseModel)
        .filter(Boolean)
    )
  }, [inventoryForMainCounts, pendingHiddenVersionIds])

  const filterByBaseModel = useCallback((name: string) => {
    setLibraryFilter({ type: 'baseModel', name: baseModelLabel(name) })
  }, [])

  const hideBaseModelOnCards = libraryFilter.type === 'baseModel'

  const downloadDayCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const r of inventoryForMainCounts) {
      const day = itemDayKey(r.downloadedAt)
      if (!day) continue
      map.set(day, (map.get(day) ?? 0) + 1)
    }
    return [...map.entries()]
      .map(([day, count]) => ({ day, count }))
      .sort((a, b) => b.day.localeCompare(a.day))
  }, [inventoryForMainCounts])

  const downloadCountByDay = useMemo(() => {
    const map = new Map<string, number>()
    for (const { day, count } of downloadDayCounts) map.set(day, count)
    return map
  }, [downloadDayCounts])

  const calendarFrom =
    libraryFilter.type === 'byDate'
      ? libraryFilter.day
      : libraryFilter.type === 'byDateRange'
        ? libraryFilter.from
        : null
  const calendarTo =
    libraryFilter.type === 'byDate'
      ? libraryFilter.day
      : libraryFilter.type === 'byDateRange'
        ? libraryFilter.to
        : null

  const selectedDateDownloadCount = useMemo(() => {
    if (!calendarFrom || !calendarTo) return null
    const from = calendarFrom <= calendarTo ? calendarFrom : calendarTo
    const to = calendarFrom <= calendarTo ? calendarTo : calendarFrom
    let total = 0
    for (const [day, count] of downloadCountByDay) {
      if (day >= from && day <= to) total += count
    }
    return total
  }, [calendarFrom, calendarTo, downloadCountByDay])

  const applyCalendarDay = useCallback((day: string) => {
    if (dateRangeAnchor == null) {
      setDateRangeAnchor(day)
      setLibraryFilter({ type: 'byDate', day })
      return
    }
    const from = dateRangeAnchor <= day ? dateRangeAnchor : day
    const to = dateRangeAnchor <= day ? day : dateRangeAnchor
    setDateRangeAnchor(null)
    if (from === to) setLibraryFilter({ type: 'byDate', day: from })
    else setLibraryFilter({ type: 'byDateRange', from, to })
  }, [dateRangeAnchor])

  const applyLibraryFilter = useCallback((next: LibraryFilter) => {
    // Manual sidebar choice is not a badge jump — keep it across tab switches.
    sessionFilterFromBadgeRef.current = false
    setLibraryFilter(next)
    // Tag/folder filters show everything for that tag — clear model type.
    if (isLibraryTagStyleFilter(next)) {
      setModelTypeFilter(null)
    }
    if (next.type === 'all') {
      setModelTypeFilter(null)
    }
  }, [])

  const applyModelTypeFilter = useCallback((name: string) => {
    const want = name.trim().toUpperCase() === 'CHECKPOINT' ? 'CHECKPOINT' : 'LORA'
    setModelTypeFilter((prev) => (prev && prev.toUpperCase() === want ? null : want))
    // Leave tag mode if stacking into main filters.
    setLibraryFilter((prev) => (isLibraryTagStyleFilter(prev) ? { type: 'all' } : prev))
  }, [])

  const applyDatePreset = useCallback((next: LibraryFilter) => {
    setDateRangeAnchor(null)
    setLibraryFilter(next)
  }, [])

  const filteredBaseModelOptions = useMemo(() => {
    const q = deferredTagSearch.trim().toLowerCase()
    if (!q) return baseModelOptions
    return baseModelOptions.filter(({ name }) => name.toLowerCase().includes(q))
  }, [baseModelOptions, deferredTagSearch])

  const TAG_SIDEBAR_IDLE_LIMIT = 50

  const filteredTagClusters = useMemo(() => {
    const q = deferredTagSearch.trim().toLowerCase()
    if (q) {
      // Search: show every match (this is how you find tags beyond the idle list).
      return tagClusters
        .map((cluster) => ({
          ...cluster,
          variants: cluster.variants.filter(
            (v) => v.name.toLowerCase().includes(q) || cluster.key.includes(q)
          )
        }))
        .filter((c) => c.variants.length > 0)
    }
    // Idle: top groups only — type in Search tags to reach the rest.
    return tagClusters.slice(0, TAG_SIDEBAR_IDLE_LIMIT)
  }, [tagClusters, deferredTagSearch])

  const tagClustersTruncated =
    !deferredTagSearch.trim() && tagClusters.length > TAG_SIDEBAR_IDLE_LIMIT
      ? tagClusters.length
      : 0

  const filteredFolderRules = useMemo(() => {
    const q = deferredTagSearch.trim().toLowerCase()
    if (!q) return tagRules
    return tagRules.filter((r) => {
      const names = parseTagRuleNames(r.tagName)
      const subfolder = subfolderNameForRule(r).toLowerCase()
      return (
        names.some((n) => n.toLowerCase().includes(q)) ||
        r.folderPath.toLowerCase().includes(q) ||
        subfolder.includes(q)
      )
    })
  }, [tagRules, deferredTagSearch])

  /** Tags that route into each auto Tag-folders subfolder (aliases under one folder). */
  const aliasesBySubfolder = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const rule of tagRules) {
      if (isCustomTagFolderRule(rule, loraFolder, checkpointFolder)) continue
      const sub = subfolderNameForRule(rule)
      if (!sub) continue
      const key = sub.toLowerCase()
      const list = map.get(key) ?? []
      for (const raw of parseTagRuleNames(rule.tagName)) {
        const tag = raw.trim()
        if (!tag) continue
        if (!list.some((t) => t.toLowerCase() === tag.toLowerCase())) list.push(tag)
      }
      map.set(key, list)
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    }
    return map
  }, [tagRules, loraFolder, checkpointFolder])

  const customFolderRules = useMemo(
    () =>
      filteredFolderRules.filter((r) =>
        isCustomTagFolderRule(r, loraFolder, checkpointFolder)
      ),
    [filteredFolderRules, loraFolder, checkpointFolder]
  )

  const routingTagCounts = useMemo(() => {
    const map = new Map<string, number>()
    if (!showTagStats) return map
    for (const r of inventory) {
      const tag = r.routingTag?.trim()
      if (!tag) continue
      const key = tag.toLowerCase()
      map.set(key, (map.get(key) ?? 0) + 1)
    }
    return map
  }, [inventory, showTagStats])

  const allTagSubfolderRoutes = useMemo(
    () => collectTagSubfolderRoutes(tagRules, loraFolder, checkpointFolder),
    [tagRules, loraFolder, checkpointFolder]
  )

  const filteredTagSubfolders = useMemo(() => {
    const q = deferredTagSearch.trim().toLowerCase()
    if (!q) return allTagSubfolderRoutes
    return allTagSubfolderRoutes.filter((route) => {
      if (
        route.name.toLowerCase().includes(q) ||
        route.display.toLowerCase().includes(q)
      ) {
        return true
      }
      const aliases = aliasesBySubfolder.get(route.name.toLowerCase()) ?? []
      return aliases.some((a) => a.toLowerCase().includes(q))
    })
  }, [allTagSubfolderRoutes, deferredTagSearch, aliasesBySubfolder])

  /** Counts for all routes — independent of sidebar search (search must stay cheap). */
  const tagSubfolderCounts = useMemo(() => {
    const map = new Map<string, number>()
    if (!showTagStats) return map
    for (const route of allTagSubfolderRoutes) {
      map.set(
        route.name,
        countInventoryInTagSubfolder(
          route.name,
          inventory,
          tagRules,
          loraFolder,
          checkpointFolder
        )
      )
    }
    return map
  }, [allTagSubfolderRoutes, inventory, tagRules, loraFolder, checkpointFolder, showTagStats])

  const modelSearchLetters = useMemo(() => {
    const set = new Set<string>()
    for (const r of inventory) {
      const c = r.modelName.trim()[0]?.toLowerCase()
      if (c && /[a-z0-9]/.test(c)) set.add(c)
    }
    return set
  }, [inventory])

  /**
   * Prebuilt lowercase haystack — one includes() per card instead of many field checks. Also the version name,
   * model type and file name (as Browse's local library search), and several words match each on its own.
   */
  const searchHayByVersionId = useMemo(() => {
    const map = new Map<number, string>()
    for (const r of inventory) {
      const tags = r.civitaiTags?.length ? `\0${r.civitaiTags.join('\0')}` : ''
      map.set(
        r.versionId,
        (
          `${r.modelName}\0${modelNameText(r.modelName, t)}\0${r.slug}\0${r.author}\0${r.routingTag}\0${r.baseModel}` +
          `\0${r.versionName ?? ''}\0${r.modelType ?? ''}\0${r.primaryFileName ?? ''}${tags}`
        ).toLowerCase()
      )
    }
    return map
  }, [inventory, t])

  const matchesModelSearch = useCallback(
    (record: InventoryRecord): boolean => {
      if (modelLetter) {
        const first = record.modelName.trim()[0]?.toLowerCase()
        if (first !== modelLetter) return false
      }
      const q = deferredModelSearch.trim().toLowerCase()
      if (!q) return true
      if (String(record.modelId) === q) return true
      if (String(record.versionId) === q) return true
      const hay = searchHayByVersionId.get(record.versionId)
      return hay ? textMatchesListSearch(hay, q) : false
    },
    [deferredModelSearch, modelLetter, searchHayByVersionId]
  )

  const loadBanned = useCallback(async () => {
    try {
      const [list, exclusions] = await Promise.all([window.api.getBannedModels(), window.api.getExclusions()])
      setBannedList(list)
      setVersionBanIds(new Set(exclusions.filter(row => row.kind === 'excludedVersion').map(row => row.versionId!)))
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    if (isActive) void loadBanned()
  }, [inventory, isActive, loadBanned])

  useEffect(() => window.api.onExclusionsRemoved(payload => {
    if (payload.kinds?.length && !payload.kinds.some(kind => kind === 'bannedManual' || kind === 'excludedVersion')) return
    if (payload.versionId) setVersionBanIds(previous => {
      if (!previous.has(payload.versionId!)) return previous
      const next = new Set(previous); next.delete(payload.versionId!); return next
    })
    else {
      setBannedList(previous => previous.filter(row => row.modelId !== payload.modelId))
      setPendingBanIds(previous => {
        if (!previous.has(payload.modelId)) return previous
        const next = new Set(previous); next.delete(payload.modelId); return next
      })
    }
  }), [])

  // Drop pending hides once inventory no longer contains those models/versions.
  useEffect(() => {
    if (pendingBanIds.size === 0 && pendingHiddenVersionIds.size === 0) return
    setPendingBanIds((prev) => {
      if (prev.size === 0) return prev
      let changed = false
      const next = new Set(prev)
      for (const id of prev) {
        if (id <= 0 || !inventory.some((r) => r.modelId === id)) {
          next.delete(id)
          changed = true
        }
      }
      return changed ? next : prev
    })
    setPendingHiddenVersionIds((prev) => {
      if (prev.size === 0) return prev
      let changed = false
      const next = new Set(prev)
      for (const id of prev) {
        if (!inventory.some((r) => r.versionId === id)) {
          next.delete(id)
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [inventory, pendingBanIds.size, pendingHiddenVersionIds.size])

  // Leave Library: drop temporary excludes from App inventory (no full refresh / other models).
  useEffect(() => {
    const wasActive = wasLibraryActiveRef.current
    wasLibraryActiveRef.current = isActive
    if (!wasActive || isActive) return
    if (pendingHiddenVersionIds.size === 0 && heldAssignedVersionIds.size === 0) return
    if (pendingHiddenVersionIds.size > 0) {
      const ids = [...pendingHiddenVersionIds]
      onInventoryVersionsRemoved?.(ids)
      setPendingHiddenVersionIds(new Set())
    }
    if (heldAssignedVersionIds.size > 0) {
      setHeldAssignedVersionIds(new Set())
    }
  }, [isActive, pendingHiddenVersionIds, heldAssignedVersionIds, onInventoryVersionsRemoved])

  // Ban/exclude re-renders must not yank the shared `.content` scroller (focus / status line).
  useLayoutEffect(() => {
    if (savedContentScrollRef.current == null) return
    restoreContentScroll()
    const top = savedContentScrollRef.current
    const a = window.requestAnimationFrame(() => {
      const el = document.querySelector('.content')
      if (el instanceof HTMLElement && top != null) el.scrollTop = top
    })
    return () => window.cancelAnimationFrame(a)
  }, [
    pendingHiddenVersionIds,
    heldAssignedVersionIds,
    message,
    restoreContentScroll
  ])

  const isBanned = (modelId: number) => hiddenModelIds.has(modelId)

  const isHeldAssigned = useCallback(
    (versionId: number) => heldAssignedVersionIds.has(versionId),
    [heldAssignedVersionIds]
  )

  const temporaryVersionIds = pendingHiddenVersionIds

  const filteredInventory = useMemo(() => {
    let list = inventory
    switch (libraryFilter.type) {
      case 'untagged':
        list = list.filter(
          (r) =>
            isHeldAssigned(r.versionId) ||
            !r.routingTag?.trim() ||
            isUnsortedRoutingTag(r.routingTag)
        )
        break
      case 'unrecognized':
        list = list.filter((r) => isUnrecognizedInventoryRecord(r))
        break
      case 'routing': {
        const names = new Set(
          namesForRoutingFilter(libraryFilter.name, tagRules).map((n) => n.toLowerCase())
        )
        list = list.filter((r) => {
          if (names.has(r.routingTag.toLowerCase())) return true
          if (recordMatchesCustomAssignmentTag(r, libraryFilter.name, tagRules)) return true
          return false
        })
        break
      }
      case 'subfolder':
        list = list.filter((r) =>
          recordMatchesTagSubfolder(r, libraryFilter.name, tagRules, loraFolder, checkpointFolder)
        )
        break
      case 'civitai':
        list = list.filter((r) => {
          if (
            expandCivitaiTagNames(r.civitaiTags).some(
              (t) => t.toLowerCase() === libraryFilter.name.toLowerCase()
            )
          ) {
            return true
          }
          // Custom folder assignments are personal labels — also match by folder path.
          return recordMatchesCustomAssignmentTag(r, libraryFilter.name, tagRules)
        })
        break
      case 'cluster': {
        const cluster = tagClusters.find((c) => c.key === libraryFilter.key)
        if (cluster) list = list.filter((r) => recordMatchesCluster(r.civitaiTags, cluster))
        break
      }
      case 'baseModel':
        list = list.filter((r) => baseModelsMatch(r.baseModel, libraryFilter.name))
        break
      case 'session':
        list = list.filter((r) => sessionSet.has(r.versionId))
        break
      case 'alwaysUpdate':
        list = list.filter((r) => autoUpdateModelIds.has(r.modelId))
        break
      case 'unavailable':
        list = list.filter(
          (r) => isModelTakenDown(r.civitaiMode) || isModelArchived(r.civitaiMode)
        )
        break
      case 'byDate':
        list = list.filter((r) => recordInDownloadDay(r, libraryFilter.day))
        break
      case 'byDateRange':
        list = list.filter((r) =>
          recordInDownloadRange(r, libraryFilter.from, libraryFilter.to)
        )
        break
      default:
        break
    }
    // Model type stacks with main filters; tag/folder filters ignore it (show all for the tag).
    if (modelTypeFilter && !isLibraryTagStyleFilter(libraryFilter)) {
      list = list.filter((r) =>
        recordMatchesLibraryModelType(r, modelTypeFilter, checkpointFolder ?? '')
      )
    }
    // Whole-model bans stay off the active library list; their files remain on disk.
    list = list.filter((r) => !hiddenModelIds.has(r.modelId))
    if (nsfwFilter !== 'all') {
      list = list.filter((r) =>
        matchesRatingFilter({ nsfw: r.isNsfw, nsfwLevel: r.nsfwLevel }, nsfwFilter)
      )
    }
    if (hideFolderAssigned && libraryFilter.type !== 'session' && !deferredModelSearch.trim() && pinModelId == null) {
      const excluded = normalizeHiddenTags(libraryExcludedTags)
      list = list.filter((r) => {
        // Keep held assigns + this-session downloads visible for review.
        if (isHeldAssigned(r.versionId)) return true
        if (sessionSet.has(r.versionId)) return true
        const route = r.routingTag?.trim()
        if (!route) return true
        if (
          ignoreExcludedTags &&
          excluded.some((ex) => fuzzyTagMatch(ex, route))
        ) {
          return true
        }
        return false
      })
    }
    if (hideFullyTagged && libraryFilter.type !== 'session' && !deferredModelSearch.trim() && pinModelId == null) {
      list = list.filter((r) => {
        if (isHeldAssigned(r.versionId)) return true
        if (sessionSet.has(r.versionId)) return true
        const folderLabel = folderLabelForRecord(r, tagRules, loraFolder, checkpointFolder)
        return !recordTagsFullyAssigned(r, tagRules, folderLabel)
      })
    }
    if (pinModelId != null) {
      list = list.filter((r) => r.modelId === pinModelId)
    } else {
      list = list.filter((r) => matchesModelSearch(r))
    }
    return list
  }, [
    inventory,
    libraryFilter,
    modelTypeFilter,
    hiddenModelIds,
    tagClusters,
    tagRules,
    matchesModelSearch,
    nsfwFilter,
    hideFolderAssigned,
    hideFullyTagged,
    ignoreExcludedTags,
    libraryExcludedTags,
    sessionSet,
    isHeldAssigned,
    autoUpdateModelIds,
    pinModelId,
    deferredModelSearch,
    loraFolder,
    checkpointFolder
  ])

  const headerToggleAvailability = useMemo(() => {
    const hideApplies =
      libraryFilter.type !== 'session' && !deferredModelSearch.trim() && pinModelId == null
    const excluded = normalizeHiddenTags(libraryExcludedTags)
    const ignoreExcluded = excluded.length > 0 || ignoreExcludedTags
    if (!hideApplies) {
      return { hideFolderAssigned: false, hideFullyTagged: false, ignoreExcluded }
    }
    let folderAssigned = 0
    let fullyTagged = 0
    for (const r of inventory) {
      if (hiddenModelIds.has(r.modelId)) continue
      if (pinModelId != null && r.modelId !== pinModelId) continue
      if (!matchesModelSearch(r)) continue
      if (nsfwFilter !== 'all' && !matchesRatingFilter({ nsfw: r.isNsfw, nsfwLevel: r.nsfwLevel }, nsfwFilter)) {
        continue
      }
      if (isHeldAssigned(r.versionId) || sessionSet.has(r.versionId)) continue
      const route = r.routingTag?.trim()
      if (route) {
        if (!(ignoreExcludedTags && excluded.some((ex) => fuzzyTagMatch(ex, route)))) {
          folderAssigned++
        }
      }
      if (!fullyTagged) {
        const folderLabel = folderLabelForRecord(r, tagRules, loraFolder, checkpointFolder)
        if (recordTagsFullyAssigned(r, tagRules, folderLabel)) fullyTagged++
      }
      // Only availability is needed, not counts across the entire library.
      if (folderAssigned && fullyTagged) break
    }
    return {
      hideFolderAssigned: hideApplies && folderAssigned > 0,
      hideFullyTagged: hideApplies && fullyTagged > 0,
      ignoreExcluded
    }
  }, [
    inventory,
    libraryFilter.type,
    deferredModelSearch,
    pinModelId,
    hiddenModelIds,
    matchesModelSearch,
    nsfwFilter,
    isHeldAssigned,
    sessionSet,
    libraryExcludedTags,
    ignoreExcludedTags,
    tagRules,
    loraFolder,
    checkpointFolder
  ])

  // An unavailable toggle hides nothing, so it shows off (also before the switch-off below) and the pager reset key uses
  // the effective value.
  const hideFolderAssignedOn = hideFolderAssigned && headerToggleAvailability.hideFolderAssigned
  const hideFullyTaggedOn = hideFullyTagged && headerToggleAvailability.hideFullyTagged
  // The automatic switch-off stays in the view (never reported) and waits for the list (an empty list
  // while it loads makes every toggle unavailable).
  useEffect(() => {
    if (listLoading && !inventory.length) return
    if (!headerToggleAvailability.hideFolderAssigned && hideFolderAssigned) {
      setHideFolderAssigned(false)
    }
    if (!headerToggleAvailability.hideFullyTagged && hideFullyTagged) {
      setHideFullyTagged(false)
    }
  }, [
    listLoading,
    inventory.length,
    headerToggleAvailability.hideFolderAssigned,
    headerToggleAvailability.hideFullyTagged,
    hideFolderAssigned,
    hideFullyTagged
  ])

  const sortedInventory = useMemo(() => {
    const list = [...filteredInventory]
    const dateFilterActive =
      libraryFilter.type === 'byDate' || libraryFilter.type === 'byDateRange'
    if (dateFilterActive) {
      list.sort(
        (a, b) =>
          b.downloadedAt.localeCompare(a.downloadedAt) || a.modelName.localeCompare(b.modelName)
      )
      if (sortAscending) list.reverse()
    } else {
      switch (librarySort) {
        case 'folder':
          list.sort(
            (a, b) =>
              (a.routingTag || '\uffff').localeCompare(b.routingTag || '\uffff') ||
              a.modelName.localeCompare(b.modelName)
          )
          break
        case 'tagGroup': {
          const keyFor = buildPrimaryClusterKeyLookup(tagClusters)
          const clusterKeyByVersion = new Map<number, string>()
          for (const r of list) {
            clusterKeyByVersion.set(r.versionId, keyFor(r.civitaiTags))
          }
          list.sort(
            (a, b) =>
              (clusterKeyByVersion.get(a.versionId) ?? '\uffff').localeCompare(
                clusterKeyByVersion.get(b.versionId) ?? '\uffff'
              ) ||
              (a.routingTag || '\uffff').localeCompare(b.routingTag || '\uffff') ||
              a.modelName.localeCompare(b.modelName)
          )
          break
        }
        case 'downloads':
          list.sort(
            (a, b) =>
              compareOptionalCount(a.downloadCount, b.downloadCount) ||
              a.modelName.localeCompare(b.modelName)
          )
          break
        case 'likes':
          list.sort(
            (a, b) =>
              compareOptionalCount(a.thumbsUpCount, b.thumbsUpCount) ||
              a.modelName.localeCompare(b.modelName)
          )
          break
        case 'name':
          list.sort((a, b) => a.modelName.localeCompare(b.modelName))
          break
        case 'recent':
        default:
          list.sort(
            (a, b) =>
              b.downloadedAt.localeCompare(a.downloadedAt) ||
              a.modelName.localeCompare(b.modelName)
          )
          break
      }
      if (sortAscending) list.reverse()
    }
    if (highlightSet.size > 0 || pinEaFavoriteSet.size > 0) {
      // Pin favorites / session highlights first — keep primary librarySort within each group.
      list.sort((a, b) => {
        const af = pinEaFavoriteSet.has(a.modelId) ? 0 : 1
        const bf = pinEaFavoriteSet.has(b.modelId) ? 0 : 1
        if (af !== bf) return af - bf
        const ah = highlightSet.has(a.versionId) ? 0 : 1
        const bh = highlightSet.has(b.versionId) ? 0 : 1
        if (ah !== bh) return ah - bh
        return 0
      })
    }
    return list
  }, [
    filteredInventory,
    librarySort,
    sortAscending,
    tagClusters,
    highlightSet,
    pinEaFavoriteSet,
    libraryFilter
  ])

  const libraryDisplayMode =
    resultsDisplayMode === 'autoAdvance' ? 'lazy' : resultsDisplayMode
  const libraryResetKey = useMemo(
    () =>
      [
        libraryFilter.type,
        libraryFilter.type === 'routing' ||
        libraryFilter.type === 'civitai' ||
        libraryFilter.type === 'subfolder'
          ? libraryFilter.name
          : '',
        libraryFilter.type === 'byDate'
          ? libraryFilter.day
          : libraryFilter.type === 'byDateRange'
            ? `${libraryFilter.from}:${libraryFilter.to}`
            : libraryFilter.type === 'baseModel'
              ? libraryFilter.name
              : libraryFilter.type === 'cluster'
                ? libraryFilter.key
                : libraryFilter.type === 'alwaysUpdate' || libraryFilter.type === 'session'
                  ? libraryFilter.type
                  : '',
        modelTypeFilter ?? '',
        // Trimmed: a trailing space does not send the pager back to page 1.
        deferredModelSearch.trim().toLowerCase(),
        modelLetter ?? '',
        pinModelId ?? '',
        nsfwFilter,
        librarySort,
        // The effective values, so the automatic switch-off of an unavailable toggle (which hides
        // nothing) does not reset the restored pager page.
        hideFolderAssignedOn ? 1 : 0,
        hideFullyTaggedOn ? 1 : 0,
        ignoreExcludedTags ? 1 : 0,
        libraryExcludedTags.join(',').toLowerCase(),
        libraryDisplayMode,
        resultsPageSize
      ].join('|'),
    [
      libraryFilter,
      modelTypeFilter,
      deferredModelSearch,
      modelLetter,
      pinModelId,
      nsfwFilter,
      librarySort,
      hideFolderAssignedOn,
      hideFullyTaggedOn,
      ignoreExcludedTags,
      libraryExcludedTags,
      libraryDisplayMode,
      resultsPageSize
    ]
  )
  const sortedPairUnits = useMemo(
    () => buildQualityTierPairUnits(sortedInventory, tierScannableFromInventory),
    [sortedInventory]
  )
  // The pager page is kept for the session (page view store; reset with the entry when Preserve
  // filters is off). A jump's view is not stored, so only a page of the page's own view is kept (as on Missing):
  // a page turned in a jump's view leaves the stored page alone, and a page opened on a jump starts at 1.
  const jumpPending = openOnSession || focusModelId != null || Boolean(focusCivitaiTag?.trim())
  const resultsWindow = useResultsWindow(sortedPairUnits, libraryDisplayMode, resultsPageSize, libraryResetKey, {
    initialPage: jumpPending ? 1 : view.page,
    onPageChange: (page) => {
      if (jumpPending || Object.keys(jumpHeldRef.current).length || pinModelId != null) return
      view.setPage(page)
    }
  })
  const gridUnits = resultsWindow.visible
  const libraryPreviewSources = useMemo(() => {
    const out: ReturnType<typeof libraryCardPreviewSource>[] = []
    for (const unit of gridUnits) {
      if (unit.kind === 'pair') {
        out.push(libraryCardPreviewSource(unit.high), libraryCardPreviewSource(unit.low))
      } else {
        out.push(libraryCardPreviewSource(unit.item))
      }
    }
    return out
  }, [gridUnits])
  const { overrides: libraryPreviewOverrides } = useModelCardPreviewOverrides(libraryPreviewSources, {
    enabled: isActive,
    contentFilter: 'all',
    fetchVideo: browseVideoPreviews
  })
  const gridSentinelRef = useRef<HTMLDivElement>(null)
  // One Tab stop for the card grid (roving, as the other list pages).
  const cardGridRef = useRef<HTMLDivElement>(null)
  useCardRoving(cardGridRef)
  const resultsTopRef = useRef<HTMLDivElement>(null)
  const pageScrollReadyRef = useRef(false)

  useEffect(() => {
    if (libraryDisplayMode !== 'pages') {
      pageScrollReadyRef.current = false
      return
    }
    if (!pageScrollReadyRef.current) {
      pageScrollReadyRef.current = true
      resultsWindow.consumeUserPageNavigation()
      return
    }
    // Only when the user clicked the pager — not filter resets / tab keep-alive.
    if (!resultsWindow.consumeUserPageNavigation()) return
    scrollResultsAnchorIntoView(resultsTopRef.current)
  }, [resultsWindow.page, libraryDisplayMode, resultsWindow.consumeUserPageNavigation])

  useEffect(() => {
    if (libraryDisplayMode === 'pages' || !isActive) return
    const el = gridSentinelRef.current
    if (!el || !resultsWindow.hasMoreLazy) return
    let scheduled = false
    // Page scroll lives on .content / viewport (same as Early Access / Browse).
    const scrollRoot = document.querySelector('.content')
    const obs = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting || scheduled) return
        scheduled = true
        requestAnimationFrame(() => {
          scheduled = false
          startTransition(() => resultsWindow.expandLazy())
        })
      },
      {
        root: scrollRoot instanceof Element ? scrollRoot : null,
        rootMargin: '120px',
        threshold: 0
      }
    )
    obs.observe(el)
    return () => obs.disconnect()
  }, [
    libraryDisplayMode,
    resultsWindow.hasMoreLazy,
    resultsWindow.expandLazy,
    gridUnits.length,
    isActive
  ])

  /** The model whose card takes the focus after a Show in Library jump (below). */
  const focusCardOfModelRef = useRef<number | null>(null)
  const scrollToModel = useCallback(
    (modelId: number, preferredName?: string | null) => {
      const rec = inventory.find((r) => r.modelId === modelId)
      const searchName = (preferredName?.trim() || rec?.modelName || '').trim()
      if (searchName) {
        // One-shot: the jump's search is the view's, never stored.
        holdJumpView({ modelSearch: searchName, modelLetter: null })
        setModelSearch(searchName)
        setModelLetter(null)
      }
      if (!rec) {
        setPinModelId(null)
        setMessage(t('gallery.modelNotInLibrary'))
        return
      }
      if (hiddenModelIds.has(modelId)) {
        setPinModelId(null)
        setMessage(t('gallery.modelNotInLibrary'))
        return
      }
      // Always All models — session (and other) filters hide siblings and confuse Show List.
      holdJumpView({ libraryFilter: { type: 'all' }, modelTypeFilter: null })
      applyLibraryFilter({ type: 'all' })
      // Pin to this model only — no deferred search, no full-grid render + scroll.
      setPinModelId(modelId)
      setHighlightModelId(modelId)
      setHighlightVersionId(rec.versionId)
      // The focus goes to the model's card once the pinned grid shows it.
      focusCardOfModelRef.current = modelId
      window.setTimeout(() => {
        setHighlightVersionId(null)
        setHighlightModelId(null)
      }, 4500)
    },
    [inventory, hiddenModelIds, t, applyLibraryFilter, holdJumpView]
  )

  useEffect(() => {
    if (focusModelId == null || !isActive) return
    scrollToModel(focusModelId, focusModelName)
    onFocusHandled?.()
  }, [focusModelId, focusModelName, isActive, scrollToModel, onFocusHandled])

  // After Show in Library / "Library →" the focus is on the pinned model's card
  // (the grid's roving stop), not on the tab. A frame later than App's restore after the model detail page closes
  // (that one falls back to the active tab), so the card wins.
  useEffect(() => {
    const modelId = focusCardOfModelRef.current
    if (modelId == null) return
    // Only the jump's own render may move the focus; leaving the page drops it.
    if (!isActive) {
      focusCardOfModelRef.current = null
      return
    }
    // The pin commits in the render after the jump (until then the grid is the one before it).
    if (pinModelId !== modelId) return
    // The pinned model filtered out (rating, hide toggles): nothing to focus, and no later focus move.
    if (!gridUnits.length) {
      focusCardOfModelRef.current = null
      return
    }
    const unitModel = (u: (typeof gridUnits)[number]) => (u.kind === 'pair' ? u.high.modelId : u.item.modelId)
    if (!gridUnits.every((u) => unitModel(u) === modelId)) return
    const frame = window.requestAnimationFrame(() => {
      if (focusCardOfModelRef.current !== modelId) return
      focusCardOfModelRef.current = null
      // The pinned grid shows only this model's versions: its first card.
      cardGridRef.current?.querySelector<HTMLElement>(':scope > [role="article"]')?.focus()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [gridUnits, isActive, pinModelId])

  useEffect(() => {
    if (!focusCivitaiTag?.trim()) return
    const name = focusCivitaiTag.trim()
    setPinModelId(null)
    const rule = findRuleForTag(name, tagRules)
    const next: LibraryFilter = rule?.customAssignment
      ? { type: 'routing', name: parseTagRuleNames(rule.tagName)[0] ?? name }
      : { type: 'civitai', name }
    // One-shot: the tag view is the view's, never stored.
    holdJumpView({ libraryFilter: next, modelTypeFilter: null, modelSearch: '', modelLetter: null })
    applyLibraryFilter(next)
    setModelSearch('')
    setModelLetter(null)
    onFocusTagHandled?.()
  }, [focusCivitaiTag, onFocusTagHandled, tagRules, applyLibraryFilter, holdJumpView])

  const unrecognizedCount = useMemo(
    () => inventoryForMainCounts.filter((r) => isUnrecognizedInventoryRecord(r)).length,
    [inventoryForMainCounts]
  )
  const sessionFilterCount = useMemo(() => {
    // Match the grid: only versions that are actually in Library inventory.
    // (sessionDownloadIds may briefly hold orphans from cancel/ban — do not inflate the badge.)
    return inventoryForMainCounts.filter((r) => sessionSet.has(r.versionId)).length
  }, [inventoryForMainCounts, sessionSet])
  const alwaysUpdateFilterCount = useMemo(
    () => inventoryForMainCounts.filter((r) => autoUpdateModelIds.has(r.modelId)).length,
    [inventoryForMainCounts, autoUpdateModelIds]
  )
  const unavailableFilterCount = useMemo(
    () =>
      inventoryForMainCounts.filter(
        (r) => isModelTakenDown(r.civitaiMode) || isModelArchived(r.civitaiMode)
      ).length,
    [inventoryForMainCounts]
  )
  const versionNameById = useMemo(() => {
    const map = new Map<number, string>()
    for (const r of inventory) map.set(r.versionId, r.modelName)
    return map
  }, [inventory])

  const turnOffAlwaysUpdate = useCallback(
    async (modelId: number, modelName: string) => {
      if (modelId <= 0) return
      try {
        await window.api.setModelAutoUpdate(modelId, false, modelName)
        setAutoUpdateModelLocal(modelId, false)
        setMessage(t('gallery.alwaysUpdateTurnedOff', { name: modelNameText(modelName, t) }))
      } catch (err) {
        setMessage(err instanceof Error ? err.message : String(err))
      }
    },
    [t]
  )

  const scheduleLibraryRefresh = useCallback(() => {
    if (libraryRefreshTimerRef.current) clearTimeout(libraryRefreshTimerRef.current)
    libraryRefreshTimerRef.current = setTimeout(() => {
      libraryRefreshTimerRef.current = null
      void onRefresh()
    }, 500)
  }, [onRefresh])

  useEffect(() => {
    return () => {
      if (libraryRefreshTimerRef.current) clearTimeout(libraryRefreshTimerRef.current)
    }
  }, [])

  const allowBannedVersion = useCallback(async (modelId: number, versionId: number) => {
    try {
      await window.api.allowVersion({ modelId, versionId })
      onBannedChange?.(modelId, false, { versionId })
      await loadBanned()
    } catch (error) { setMessage(ipcErrorText(t, locale, error)) }
  }, [loadBanned, onBannedChange, t, locale])

  const unbanModel = useCallback(
    async (modelId: number, modelName: string) => {
      setBannedList((prev) => prev.filter((b) => b.modelId !== modelId))
      setPendingBanIds((prev) => {
        if (!prev.has(modelId)) return prev
        const next = new Set(prev)
        next.delete(modelId)
        return next
      })
      setContextMenu(null)
      try {
        await window.api.unbanModel(modelId)
        scheduleLibraryRefresh()
      } catch (err) {
        setBannedList((prev) => [
          { modelId, modelName, bannedAt: new Date().toISOString() },
          ...prev
        ])
        setMessage(ipcErrorText(t, locale, err))
      }
    },
    [scheduleLibraryRefresh, setContextMenu, t, locale]
  )

  const openLibraryDetails = useCallback(
    (rec: InventoryRecord) => {
      onOpenModelDetail?.({
        kind: 'library',
        record: rec,
        domain: rec.civitaiDomain ?? defaultLinkDomain,
        siblingRecords: inventory.filter(
          (r) =>
            r.modelId === rec.modelId && r.versionId !== rec.versionId && r.modelId > 0
        )
      })
    },
    [onOpenModelDetail, defaultLinkDomain, inventory]
  )

  const setRecordRating = async (
    versionId: number,
    patch: { isNsfw?: boolean | null; nsfwLevel?: number | null }
  ) => {
    setContextMenu(null)
    try {
      await window.api.patchVersionNsfw(versionId, patch)
      await onRefresh()
      setMessage(t('gallery.ratingUpdated'))
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err))
    }
  }

  const applyBan = useCallback((modelId: number, modelName: string, versionId?: number) => {
    setContextMenu(null)
    const record = inventory.find(row => row.versionId === versionId)
    if (modelId <= 0 || (versionId != null && versionId <= 0)) {
      if (record) requestForget({ modelId: record.modelId, versionId: record.versionId, modelName })
      return
    }
    void (async () => {
      try {
        if (versionId != null) {
          await window.api.excludeVersion({ modelId, versionId, modelName,
            versionName: record?.versionName, baseModel: record?.baseModel, author: record?.author,
            previewUrl: record?.previewPath, modelType: record?.modelType, tags: record?.civitaiTags })
          onBannedChange?.(modelId, true, { name: modelName, versionId })
        } else {
          await window.api.banModel(modelId, modelName)
          onBannedChange?.(modelId, true)
        }
        await loadBanned()
        scheduleLibraryRefresh()
      } catch (error) { setMessage(ipcErrorText(t, locale, error)) }
    })()
  }, [inventory, onBannedChange, scheduleLibraryRefresh, requestForget, setContextMenu, t, locale])

  const banModel = useCallback((modelId: number, modelName: string, versionId?: number) => {
    setContextMenu(null)
    if (modelId <= 0) {
      const record = inventory.find(row => row.versionId === versionId)
      if (record) requestForget({ modelId, versionId: record.versionId, modelName })
      return
    }
    const record = inventory.find(row => row.versionId === versionId)
    void requestBanScope({ modelId, modelName, versionId, versionName: record?.versionName,
      baseModel: record?.baseModel, sourceDomain: record?.civitaiDomain,
      knownVersions: inventory.filter(row => row.modelId === modelId).map(row => ({
        id: row.versionId, name: row.versionName, baseModel: row.baseModel
      }))
    }, (scope, resolved) => applyBan(modelId, modelName, scope === 'version' ? resolved.versionId : undefined))
  }, [inventory, requestForget, requestBanScope, applyBan, setContextMenu])

  const folderTagSuggestions = useMemo(() => {
    const names = new Set<string>()
    for (const rule of tagRules) {
      for (const n of parseTagRuleNames(rule.tagName)) {
        const t = n.trim()
        if (t) names.add(t)
      }
      const sub = rule.subfolderName?.trim()
      if (sub) names.add(sub)
    }
    for (const tag of modelTags) {
      if (tag.name.trim()) names.add(tag.name.trim())
    }
    return [...names].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
  }, [tagRules, modelTags])

  const moveSelectedToTag = async (tagName: string) => {
    if (!selected.size) return
    const count = selected.size
    const ids = [...selected]
    setMoving(true)
    setMessage('')
    try {
      await window.api.assignTag(ids, tagName, { lockRouting: true })
      setHeldAssignedVersionIds((prev) => {
        const next = new Set(prev)
        for (const id of ids) next.add(id)
        return next
      })
      clearSelection()
      setMessage(t('gallery.movedTo', { count, tag: tagName }))
      await onRefresh()
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setMoving(false)
    }
  }

  const ensureTagFolder = async (
    tagName: string,
    mode: 'auto' | 'pick' = 'pick'
  ): Promise<boolean> => {
    if (findRuleForTag(tagName, tagRules)) return true
    if (mode === 'auto') {
      // Same as Tag Folders: empty path → type / baseModel / subfolder on disk.
      await onSaveTagRules([...tagRules, { id: newId(), tagName, folderPath: '' }])
      return true
    }
    const path = await window.api.pickFolder()
    if (!path) return false
    const existing = tagRules.filter((r) => !ruleCoversTag(r, tagName))
    await onSaveTagRules([...existing, { id: newId(), tagName, folderPath: path }])
    return true
  }

  const assignFolderByTag = (
    rawTag: string,
    versionId: number | undefined,
    linkedModelTags: string[] = []
  ) => {
    const tagName = rawTag.trim()
    if (!tagName || versionId == null) return
    const ids =
      selected.has(versionId) && selected.size > 0 ? [...selected] : [versionId]
    setContextMenu(null)
    setQuickAssignTarget(null)
    setHeldAssignedVersionIds((prev) => {
      const next = new Set(prev)
      for (const id of ids) next.add(id)
      return next
    })
    setMessage(t('gallery.movedTo', { count: ids.length, tag: tagName }))
    // Background move — keep Library interactive while files transfer.
    void (async () => {
      try {
        if (linkedModelTags.length > 0) {
          const nextRules = bindModelTagsToFolderRule(
            tagRules,
            tagName,
            linkedModelTags,
            newId
          )
          await onSaveTagRules(nextRules)
        } else if (!(await ensureTagFolder(tagName, 'auto'))) {
          setMessage('')
          return
        }
        await window.api.assignTag(ids, tagName, { lockRouting: true })
        clearSelection()
        setMessage(t('gallery.movedTo', { count: ids.length, tag: tagName }))
        await onRefresh()
      } catch (err) {
        setMessage(err instanceof Error ? err.message : String(err))
      }
    })()
  }

  const openQuickAssign = useCallback((record: InventoryRecord) => {
    setContextMenu(null)
    const rt = (record.routingTag || '').trim()
    const initialTag = rt && !isUnsortedRoutingTag(rt) ? rt : undefined
    setQuickAssignTarget({
      versionId: record.versionId,
      modelName: record.modelName,
      modelTags: expandCivitaiTagNames(record.civitaiTags),
      initialTag,
      initialScope: 'model'
    })
  }, [setContextMenu])

  const closeQuickAssign = useCallback(() => {
    setQuickAssignTarget(null)
  }, [])

  const routeTagAndMove = async (tagName: string) => {
    if (!selected.size) {
      setMessage(t('gallery.selectThenMove', { tag: tagName }))
      return
    }
    if (!(await ensureTagFolder(tagName, 'pick'))) return
    await moveSelectedToTag(tagName)
  }

  const openTagInFolders = useCallback(
    (civitaiTag: string, record?: InventoryRecord) => {
      if (fastTagMode) {
        if (record) {
          setQuickAssignTarget({
            versionId: record.versionId,
            modelName: record.modelName,
            modelTags: expandCivitaiTagNames(record.civitaiTags),
            initialTag: civitaiTag.trim() || undefined,
            initialScope: 'rules'
          })
        }
        return
      }
      if (record && record.modelId > 0) {
        onOpenTagFolders?.(civitaiTag, {
          kind: 'gallery',
          modelId: record.modelId,
          versionId: record.versionId,
          modelName: record.modelName
        })
        return
      }
      onOpenTagFolders?.(civitaiTag)
    },
    [fastTagMode, onOpenTagFolders]
  )

  const hideCardTags = useMemo(
    () => (ignoreExcludedTags ? normalizeHiddenTags(libraryExcludedTags) : []),
    [ignoreExcludedTags, libraryExcludedTags]
  )

  const excludedTagSuggestions = useMemo(() => {
    const set = new Set<string>()
    for (const r of inventory) {
      for (const tag of r.civitaiTags ?? []) {
        const n = tag.trim()
        if (n) set.add(n)
      }
      const route = r.routingTag?.trim()
      if (route) set.add(route)
    }
    return [...set].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
  }, [inventory])

  const filterActive = (f: LibraryFilter): boolean => {
    if (libraryFilter.type !== f.type) return false
    if (f.type === 'routing' && libraryFilter.type === 'routing') return libraryFilter.name === f.name
    if (f.type === 'subfolder' && libraryFilter.type === 'subfolder') {
      return libraryFilter.name.toLowerCase() === f.name.toLowerCase()
    }
    if (f.type === 'civitai' && libraryFilter.type === 'civitai') return libraryFilter.name === f.name
    if (f.type === 'unrecognized' && libraryFilter.type === 'unrecognized') return true
    if (f.type === 'cluster' && libraryFilter.type === 'cluster') return libraryFilter.key === f.key
    if (f.type === 'baseModel' && libraryFilter.type === 'baseModel') {
      return libraryFilter.name.toLowerCase() === f.name.toLowerCase()
    }
    if (f.type === 'session' && libraryFilter.type === 'session') return true
    if (f.type === 'alwaysUpdate' && libraryFilter.type === 'alwaysUpdate') return true
    if (f.type === 'byDate' && libraryFilter.type === 'byDate') {
      return libraryFilter.day === f.day
    }
    if (f.type === 'byDateRange' && libraryFilter.type === 'byDateRange') {
      return libraryFilter.from === f.from && libraryFilter.to === f.to
    }
    return true
  }

  const modelTypeFilterActive = (name: string) =>
    Boolean(modelTypeFilter && modelTypeFilter.toUpperCase() === name.trim().toUpperCase())

  const toggleClusterExpand = (key: string) => {
    setExpandedClusters((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const toggleFolderExpand = (name: string) => {
    const key = name.toLowerCase()
    setExpandedFolders((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const folderExpanded = (name: string): boolean => {
    const key = name.toLowerCase()
    if (expandedFolders.has(key)) return true
    const q = deferredTagSearch.trim().toLowerCase()
    if (!q) return false
    if (name.toLowerCase().includes(q)) return true
    const aliases = aliasesBySubfolder.get(key) ?? []
    return aliases.some((a) => a.toLowerCase().includes(q))
  }

  const clusterExpanded = (cluster: TagCluster): boolean => {
    if (expandedClusters.has(cluster.key)) return true
    // While searching, show only the matching variants for this cluster (already filtered).
    if (deferredTagSearch.trim() && cluster.variants.length > 1) return true
    return false
  }

  const renderClusterVariant = (tag: { name: string; count: number }, indent = false) => {
    const mapped = displayFolderForTag(tag.name, tagRules, loraFolder, checkpointFolder)
    return (
      <div key={tag.name} className={`sidebar-tag-row ${indent ? 'tag-cluster-variant' : ''}`}>
        <button
          type="button"
          className={`sidebar-tag ${filterActive({ type: 'civitai', name: tag.name }) ? 'active' : ''}`}
          onClick={() => applyLibraryFilter({ type: 'civitai', name: tag.name })}
        >
          <span className="tag-name">{tag.name}</span>
          {showTagStats && <span className="muted tag-count-inline">{tag.count}</span>}
        </button>
        {selected.size > 0 && (
          <button
            type="button"
            className="sidebar-move"
            disabled={moving}
            title={mapped ? t('gallery.moveTo', { folder: mapped }) : t('gallery.pickFolderMove')}
            onClick={() => void routeTagAndMove(tag.name)}
          >
            {mapped ? t('gallery.move') : '📁'}
          </button>
        )}
      </div>
    )
  }

  const menuBanned = contextMenu ? isBanned(contextMenu.modelId) : false
  const menuTemporary =
    contextMenu?.versionId != null && temporaryVersionIds.has(contextMenu.versionId)
  const menuRecord = contextMenu?.versionId != null
    ? inventory.find((r) => r.versionId === contextMenu.versionId)
    : null
  const menuLocal = menuRecord ? isUnrecognizedInventoryRecord(menuRecord) : false

  return (
    <div className="gallery-layout panel library-page-panel">
      <div className="gallery-panel-head library-panel-head">
          <PageToolbar
            className="library-results-title-row"
            search={{
              value: modelSearch,
              onChange: (value) => {
                setPinModelId(null)
                setModelSearch(value)
              },
              placeholder: t('gallery.searchPlaceholder'),
              className: 'library-model-search'
            }}
            filters={
              <>
                <label
                  className={`checkbox-field${!headerToggleAvailability.hideFolderAssigned ? ' is-unavailable' : ''}`}
                  title={
                    !headerToggleAvailability.hideFolderAssigned
                      ? t('common.filterToggleEmpty')
                      : t('gallery.hideFolderAssignedTitle')
                  }
                >
                  <input
                    type="checkbox"
                    checked={hideFolderAssignedOn}
                    disabled={!headerToggleAvailability.hideFolderAssigned}
                    onChange={(e) => {
                      setHideFolderAssigned(e.target.checked)
                      view.set({ hideFolderAssigned: e.target.checked })
                    }}
                  />
                  {t('gallery.hideFolderAssigned')}
                </label>
                <label
                  className={`checkbox-field${!headerToggleAvailability.hideFullyTagged ? ' is-unavailable' : ''}`}
                  title={
                    !headerToggleAvailability.hideFullyTagged
                      ? t('common.filterToggleEmpty')
                      : t('gallery.hideFullyTaggedTitle')
                  }
                >
                  <input
                    type="checkbox"
                    checked={hideFullyTaggedOn}
                    disabled={!headerToggleAvailability.hideFullyTagged}
                    onChange={(e) => {
                      setHideFullyTagged(e.target.checked)
                      view.set({ hideFullyTagged: e.target.checked })
                    }}
                  />
                  {t('gallery.hideFullyTagged')}
                </label>
                <label
                  className={`checkbox-field${!headerToggleAvailability.ignoreExcluded ? ' is-unavailable' : ''}`}
                  title={
                    !headerToggleAvailability.ignoreExcluded
                      ? t('common.filterToggleEmpty')
                      : t('gallery.ignoreExcludedTitle')
                  }
                >
                  <input
                    type="checkbox"
                    checked={ignoreExcludedTags}
                    disabled={!headerToggleAvailability.ignoreExcluded}
                    onChange={(e) => setIgnoreExcludedTags(e.target.checked)}
                  />
                  {t('gallery.ignoreExcluded')}
                </label>
              </>
            }
            modes={
              onBanFunctionModeChange || onFastTagModeChange ? (
                <>
                  {onBanFunctionModeChange && (
                    <button
                      type="button"
                      className={`btn-sm browse-ban-toggle ${banFunctionMode ? 'browse-ban-toggle-on' : 'browse-ban-toggle-off'}`}
                      onClick={() => {
                        const next = !banFunctionMode
                        startTransition(() => onBanFunctionModeChange(next))
                      }}
                      title={t('browse.banModeTitle')}
                      aria-pressed={banFunctionMode}
                    >
                      {banFunctionMode ? t('browse.banModeOn') : t('browse.banModeOff')}
                    </button>
                  )}
                  {onFastTagModeChange && (
                    <button
                      type="button"
                      className={`btn-sm browse-ban-toggle ${fastTagMode ? 'browse-ban-toggle-on' : 'browse-ban-toggle-off'}`}
                      onClick={() => onFastTagModeChange(!fastTagMode)}
                      title={t('gallery.fastTagModeTitle')}
                      aria-pressed={fastTagMode}
                    >
                      {fastTagMode ? t('gallery.fastTagModeOn') : t('gallery.fastTagModeOff')}
                    </button>
                  )}
                </>
              ) : null
            }
            filterActions={
              onRepairPreviews && inventory.length > 0 ? (
                <button
                  type="button"
                  className="btn-sm"
                  disabled={previewRepairBusy}
                  title={t('gallery.repairPreviewsTitle')}
                  onClick={() => void onRepairPreviews()}
                >
                  {previewRepairBusy ? t('gallery.repairPreviewsBusy') : t('gallery.repairPreviews')}
                </button>
              ) : null
            }
            controls={
              <select
                className={`browse-content-filter${nsfwFilter !== 'all' ? ' filtered' : ''}`}
                value={nsfwFilter}
                onChange={(e) => setNsfwFilter(e.target.value as RatingFilter)}
                title={t('gallery.contentLabel')}
              >
                {RATING_FILTER_OPTIONS.map((opt) => (
                  <option
                    key={opt}
                    value={opt}
                    disabled={
                      opt !== 'all' && opt !== nsfwFilter && libraryRatingCounts[opt] === 0
                    }
                  >
                    {t(`gallery.ratingFilter.${opt}`)}
                    {opt !== 'all' ? ` (${libraryRatingCounts[opt]})` : ''}
                  </option>
                ))}
              </select>
            }
            sort={{
              label: t('listSort.label'),
              value: librarySort,
              options: LIBRARY_SORT_OPTIONS.map((key) => ({
                value: key,
                label:
                  key === 'recent'
                    ? t('listSort.recentLibrary')
                    : key === 'tagGroup'
                      ? t('listSort.tagGroup')
                      : key === 'folder'
                        ? t('listSort.folder')
                        : t(`listSort.${key}`)
              })),
              onChange: (value) => setLibrarySort(normalizeLibrarySort(value)),
              title: librarySort === 'recent' ? t('listSort.recentHintLibrary') : undefined,
              className: 'library-sort',
              ascending: sortAscending,
              onToggleDirection: () => setSortAscending((v) => !v),
              directionLabel: t('listSort.sortDirToggle'),
              directionClassName: 'library-sort-dir'
            }}
            controlsEnd={
              <>
                {!sidebarExpanded ? (
                  <button
                    type="button"
                    className="tag-sidebar-rail-btn"
                    aria-expanded={false}
                    title={t('gallery.expandSidebar')}
                    onClick={() => setSidebarExpanded(true)}
                  >
                    «
                  </button>
                ) : null}
              </>
            }
          />
          {onLibraryExcludedTagsChange ? (
            <div className="library-excluded-row">
              <SkippedTagsPanel
                compact
                hiddenTags={libraryExcludedTags}
                tagSuggestions={excludedTagSuggestions}
                onChange={onLibraryExcludedTagsChange}
                labels={{
                  compactLabel: t('gallery.excludedTagsLabel'),
                  compactEmpty: t('gallery.excludedTagsEmpty'),
                  compactHint: t('gallery.excludedTagsHint'),
                  blockPlaceholderShort: t('gallery.excludedTagsPlaceholder'),
                  blockBtn: t('gallery.excludedTagsAdd')
                }}
              />
              <label
                className={`checkbox-field library-hide-assigned-tags${hideAllAssignedTags ? ' library-hide-assigned-tags-on' : ''}`}
                title={t('gallery.hideAllAssignedTagsTitle')}
              >
                <input
                  type="checkbox"
                  checked={hideAllAssignedTags}
                  onChange={(e) => setHideAllAssignedTags(e.target.checked)}
                />
                {t('gallery.hideAllAssignedTags')}
              </label>
            </div>
          ) : null}
          {/* The selection hint and the status line sit in the A–Z row's free right-hand space, so neither moves
              the grid when it appears; the live region stays mounted. */}
          <div className="library-letter-bar">
          <div className="library-letter-row" role="toolbar" aria-label={t('gallery.filterByLetter')}>
            <button
              type="button"
              className={`library-letter ${modelLetter === null ? 'active' : ''}`}
              onClick={() => {
                setPinModelId(null)
                setModelLetter(null)
              }}
            >
              {t('gallery.allLetters')}
            </button>
            {'abcdefghijklmnopqrstuvwxyz'.split('').map((letter) => (
              <button
                key={letter}
                type="button"
                className={`library-letter ${modelLetter === letter ? 'active' : ''}`}
                disabled={!modelSearchLetters.has(letter)}
                onClick={() => {
                  setPinModelId(null)
                  setModelLetter(modelLetter === letter ? null : letter)
                }}
              >
                {letter.toUpperCase()}
              </button>
            ))}
          </div>
          <div className="library-letter-status">
            {selected.size > 0 ? (
              <span
                className="muted gallery-selection-hint"
                title={t('gallery.selectedHint', { count: selected.size })}
              >
                {t('gallery.selectedHint', { count: selected.size })}
              </span>
            ) : null}
            <p className="gallery-status-msg" aria-live="polite" title={message || undefined}>
              {message || null}
            </p>
          </div>
          </div>
          {uiExtended && (
            <p className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
              {t('gallery.helpText')}
            </p>
          )}
          {uiExtended && syncMessage && <p className="muted">{syncMessage}</p>}
          </div>
        <div className="gallery-body-row">
          <div className="gallery-main">
            <section className="gallery-panel">
          <div className="gallery-main-scroll">
          {listLoading && !inventory.length ? (
            <CardGridSkeleton />
          ) : !sortedInventory.length ? (
            <EmptyState>
              {inventory.length > 0 &&
              (modelSearch ||
                modelLetter ||
                libraryFilter.type !== 'all' ||
                modelTypeFilter ||
                pinModelId != null)
                ? t('gallery.emptyFiltered')
                : t('gallery.emptyNone')}
            </EmptyState>
          ) : (
            <>
            <div ref={resultsTopRef} className="results-page-anchor" aria-hidden />
            <LibraryCardGrid
              gridRef={cardGridRef}
              units={gridUnits}
              selected={selected}
              hiddenModelIds={hiddenModelIds}
              versionBanIds={versionBanIds}
              temporaryVersionIds={temporaryVersionIds}
              highlightVersionId={highlightVersionId}
              highlightModelId={highlightModelId}
              highlightSet={highlightSet}
              autoUpdateModelIds={autoUpdateModelIds}
              hideBaseModelOnCards={hideBaseModelOnCards}
              defaultLinkDomain={defaultLinkDomain}
              tagRules={tagRules}
              loraFolder={loraFolder}
              checkpointFolder={checkpointFolder}
              showCustomAssignmentSubfolders={showCustomAssignmentSubfolders}
              banFunctionMode={banFunctionMode}
              hideCardTags={hideCardTags}
              hideAssignedTags={hideAllAssignedTags}
              versionNameById={versionNameById}
              onBanModel={banModel}
              onToggleSelect={toggleSelect}
              onOpenContextMenu={openContextMenu}
              onOpenDetails={openLibraryDetails}
              onCivitaiTagClick={openTagInFolders}
              onQuickAssign={openQuickAssign}
              quickAssignVersionId={quickAssignTarget?.versionId ?? null}
              onBaseModelClick={filterByBaseModel}
              blockedTags={blockedTags}
              pausedTags={pausedTags}
              eaFavoriteSet={liveEaFavoriteSet}
              onToggleEaFavorite={onToggleEaFavorite}
              libraryPreviewCacheBust={libraryPreviewCacheBust}
              libraryPreviewOverrides={libraryPreviewOverrides}
              browseVideoPreviews={browseVideoPreviews}
            />
            <ResultsPager
              mode={libraryDisplayMode}
              page={resultsWindow.page}
              totalPages={resultsWindow.totalPages}
              totalItems={resultsWindow.totalItems}
              pageSize={resultsPageSize}
              shownCount={gridUnits.length}
              hasMoreLazy={resultsWindow.hasMoreLazy}
              onPrev={resultsWindow.prevPage}
              onNext={resultsWindow.nextPage}
              onExpandLazy={resultsWindow.expandLazy}
            />
            {libraryDisplayMode !== 'pages' && resultsWindow.hasMoreLazy && (
              <div ref={gridSentinelRef} className="browse-load-sentinel" />
            )}
            </>
          )}
          </div>
        </section>
      </div>

      {sidebarExpanded ? (
      <aside className="tag-sidebar">
        <div className="tag-sidebar-head">
          <div className="tag-sidebar-head-row">
            <h3>{t('gallery.sidebarTitle')}</h3>
            <button
              type="button"
              className="tag-sidebar-toggle"
              aria-expanded
              title={t('gallery.collapseSidebar')}
              onClick={() => setSidebarExpanded(false)}
            >
              »
            </button>
          </div>
          <input
            type="search"
            className="sidebar-tag-search"
            placeholder={t('gallery.sidebarSearchPlaceholder')}
            value={tagSearch}
            onChange={(e) => setTagSearch(e.target.value)}
          />
        </div>

        <div className="tag-sidebar-scroll">
          <button
            type="button"
            className={`sidebar-tag ${
              filterActive({ type: 'all' }) && !modelTypeFilter ? 'active' : ''
            }`}
            onClick={() => applyLibraryFilter({ type: 'all' })}
          >
            <span className="tag-name">{t('gallery.allModels')}</span>
            <span className="muted tag-count-inline">{inventoryForMainCounts.length}</span>
          </button>
          <h4 className="sidebar-section-title">{t('gallery.modelTypes')}</h4>
          <button
            type="button"
            className={`sidebar-tag ${modelTypeFilterActive('LORA') ? 'active' : ''}`}
            onClick={() => applyModelTypeFilter('LORA')}
          >
            <span className="tag-name">{t('gallery.filterLora')}</span>
          </button>
          <button
            type="button"
            className={`sidebar-tag ${modelTypeFilterActive('CHECKPOINT') ? 'active' : ''}`}
            onClick={() => applyModelTypeFilter('CHECKPOINT')}
          >
            <span className="tag-name">{t('gallery.filterCheckpoint')}</span>
          </button>
          <button
            type="button"
            className={`sidebar-tag ${filterActive({ type: 'untagged' }) ? 'active' : ''}`}
            onClick={() => applyLibraryFilter({ type: 'untagged' })}
          >
            {t('gallery.untaggedFolder')}
          </button>
          {unrecognizedCount > 0 && (
            <button
              type="button"
              className={`sidebar-tag ${filterActive({ type: 'unrecognized' }) ? 'active' : ''}`}
              onClick={() => applyLibraryFilter({ type: 'unrecognized' })}
            >
              <span className="tag-name">{t('gallery.unrecognized')}</span>
              <span className="muted tag-count-inline">{unrecognizedCount}</span>
            </button>
          )}
          {sessionFilterCount > 0 && (
            <button
              type="button"
              className={`sidebar-tag ${filterActive({ type: 'session' }) ? 'active' : ''}`}
              onClick={() => applyLibraryFilter({ type: 'session' })}
            >
              <span className="tag-name">{t('gallery.sessionDownloads')}</span>
              <span className="muted tag-count-inline">{sessionFilterCount}</span>
            </button>
          )}
          {alwaysUpdateFilterCount > 0 && (
            <button
              type="button"
              className={`sidebar-tag ${filterActive({ type: 'alwaysUpdate' }) ? 'active' : ''}`}
              onClick={() => applyLibraryFilter({ type: 'alwaysUpdate' })}
              title={t('gallery.alwaysUpdateFilterHint')}
            >
              <span className="tag-name">{t('gallery.alwaysUpdateFilter')}</span>
              <span className="muted tag-count-inline">{alwaysUpdateFilterCount}</span>
            </button>
          )}
          {unavailableFilterCount > 0 && (
            <button
              type="button"
              className={`sidebar-tag ${filterActive({ type: 'unavailable' }) ? 'active' : ''}`}
              onClick={() => applyLibraryFilter({ type: 'unavailable' })}
              title={t('gallery.unavailableFilterHint')}
            >
              <span className="tag-name">{t('gallery.unavailableFilter')}</span>
              <span className="muted tag-count-inline">{unavailableFilterCount}</span>
            </button>
          )}

          {downloadDayCounts.length > 0 && (
            <>
              <h4 className="sidebar-section-title">{t('gallery.downloadedByDate')}</h4>
              <div className="sidebar-date-presets">
                <button
                  type="button"
                  className={`btn-sm ${
                    filterActive({ type: 'byDate', day: localDayKey() }) ? 'primary' : ''
                  }`}
                  onClick={() => applyDatePreset({ type: 'byDate', day: localDayKey() })}
                >
                  {t('gallery.downloadedToday')}
                </button>
                <button
                  type="button"
                  className={`btn-sm ${
                    filterActive({ type: 'byDate', day: shiftDayKey(localDayKey(), -1) })
                      ? 'primary'
                      : ''
                  }`}
                  onClick={() =>
                    applyDatePreset({ type: 'byDate', day: shiftDayKey(localDayKey(), -1) })
                  }
                >
                  {t('gallery.downloadedYesterday')}
                </button>
                <button
                  type="button"
                  className={`btn-sm ${
                    libraryFilter.type === 'byDateRange' &&
                    libraryFilter.from === shiftDayKey(localDayKey(), -6) &&
                    libraryFilter.to === localDayKey()
                      ? 'primary'
                      : ''
                  }`}
                  onClick={() => {
                    const to = localDayKey()
                    applyDatePreset({
                      type: 'byDateRange',
                      from: shiftDayKey(to, -6),
                      to
                    })
                  }}
                >
                  {t('gallery.downloadedLast7Days')}
                </button>
              </div>
              <SidebarDownloadCalendar
                from={calendarFrom}
                to={calendarTo}
                daysWithCounts={downloadCountByDay}
                onPickDay={applyCalendarDay}
              />
              {selectedDateDownloadCount != null && (
                <p className="sidebar-date-download-count muted">
                  {t('gallery.downloadsInSelection', { count: selectedDateDownloadCount })}
                </p>
              )}
            </>
          )}

          {filteredBaseModelOptions.length > 0 && (
            <div className="sidebar-collapsible">
              <button
                type="button"
                className="sidebar-section-toggle"
                aria-expanded={sectionOpen.baseModels}
                onClick={() =>
                  setSectionOpen((s) => ({ ...s, baseModels: !s.baseModels }))
                }
              >
                <span className="sidebar-section-chevron" aria-hidden>
                  {sectionOpen.baseModels ? '▼' : '▶'}
                </span>
                <span className="sidebar-section-toggle-label">{t('gallery.baseModels')}</span>
                <span className="muted tag-count-inline">{filteredBaseModelOptions.length}</span>
              </button>
              {sectionOpen.baseModels &&
                filteredBaseModelOptions.map(({ name, count }) => (
                  <button
                    key={name}
                    type="button"
                    className={`sidebar-tag ${filterActive({ type: 'baseModel', name }) ? 'active' : ''}`}
                    onClick={() => applyLibraryFilter({ type: 'baseModel', name })}
                  >
                    <span className="tag-name">{name}</span>
                    <span className="muted tag-count-inline">{count}</span>
                  </button>
                ))}
            </div>
          )}

          {(filteredTagSubfolders.length > 0 || customFolderRules.length > 0) && (
            <div className="sidebar-collapsible">
              <button
                type="button"
                className="sidebar-section-toggle"
                aria-expanded={sectionOpen.folders}
                onClick={() => setSectionOpen((s) => ({ ...s, folders: !s.folders }))}
              >
                <span className="sidebar-section-chevron" aria-hidden>
                  {sectionOpen.folders ? '▼' : '▶'}
                </span>
                <span className="sidebar-section-toggle-label">{t('gallery.tagFolders')}</span>
                <span className="muted tag-count-inline">
                  {filteredTagSubfolders.length + customFolderRules.length}
                </span>
              </button>
              {sectionOpen.folders && (
                <>
                  <p className="muted sidebar-hint sidebar-hint-compact">
                    {t('gallery.tagFoldersSidebarHint')}
                  </p>
                  {filteredTagSubfolders.map((route) => {
                    const aliases = aliasesBySubfolder.get(route.name.toLowerCase()) ?? []
                    const multi = aliases.length > 1
                    const expanded = folderExpanded(route.name)
                    const primaryTag = aliases[0] ?? route.name
                    return (
                      <div key={route.name} className="tag-cluster-block">
                        <div className="sidebar-tag-row tag-cluster-header">
                          {multi ? (
                            <button
                              type="button"
                              className="tag-cluster-toggle"
                              aria-expanded={expanded}
                              onClick={() => toggleFolderExpand(route.name)}
                              title={
                                expanded ? t('gallery.collapse') : t('gallery.expandVariants')
                              }
                            >
                              {expanded ? '▼' : '▶'}
                            </button>
                          ) : (
                            <span className="tag-cluster-toggle-spacer" aria-hidden />
                          )}
                          <button
                            type="button"
                            className={`sidebar-tag ${filterActive({ type: 'subfolder', name: route.name }) ? 'active' : ''}`}
                            onClick={() =>
                              applyLibraryFilter({ type: 'subfolder', name: route.name })
                            }
                            title={route.display}
                          >
                            <span className="tag-name">{route.name}</span>
                            {showTagStats && (
                              <span className="muted tag-count-inline">
                                {tagSubfolderCounts.get(route.name) ?? 0}
                              </span>
                            )}
                          </button>
                          {selected.size > 0 && (
                            <button
                              type="button"
                              className="sidebar-move"
                              disabled={moving}
                              onClick={() => void moveSelectedToTag(primaryTag)}
                              title={t('gallery.moveTo', { folder: route.name })}
                            >
                              {t('gallery.move')}
                            </button>
                          )}
                        </div>
                        {multi && expanded && (
                          <div className="tag-cluster-variants">
                            {aliases.map((tag) => (
                              <div key={tag} className="sidebar-tag-row tag-cluster-variant">
                                <button
                                  type="button"
                                  className={`sidebar-tag ${filterActive({ type: 'routing', name: tag }) ? 'active' : ''}`}
                                  onClick={() =>
                                    applyLibraryFilter({ type: 'routing', name: tag })
                                  }
                                  title={
                                    displayFolderForTag(
                                      tag,
                                      tagRules,
                                      loraFolder,
                                      checkpointFolder
                                    ) ?? tag
                                  }
                                >
                                  <span className="tag-name">{tag}</span>
                                  {showTagStats && (
                                    <span className="muted tag-count-inline">
                                      {routingTagCounts.get(tag.toLowerCase()) ?? 0}
                                    </span>
                                  )}
                                </button>
                                {selected.size > 0 && (
                                  <button
                                    type="button"
                                    className="sidebar-move"
                                    disabled={moving}
                                    onClick={() => void moveSelectedToTag(tag)}
                                    title={t('gallery.moveTo', { folder: tag })}
                                  >
                                    {t('gallery.move')}
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )
                  })}
                  {customFolderRules.flatMap((rule) => {
                    const entries = collectCustomAssignmentSidebarEntries(
                      rule,
                      inventory,
                      showCustomAssignmentSubfolders
                    )
                    return entries.map((entry) => (
                      <div
                        key={`${rule.id}:${entry.label}`}
                        className={`sidebar-tag-row ${entry.isRoot ? '' : 'tag-cluster-variant'}`}
                      >
                        <button
                          type="button"
                          className={`sidebar-tag ${filterActive({ type: 'routing', name: entry.label }) ? 'active' : ''}`}
                          onClick={() => applyLibraryFilter({ type: 'routing', name: entry.label })}
                          title={
                            entry.isRoot
                              ? rule.folderPath || entry.label
                              : `${rule.folderPath}\\${entry.label.slice(entry.label.indexOf('/') + 1)}`
                          }
                        >
                          <span className="tag-name">{entry.label}</span>
                          {showTagStats && (
                            <span className="muted tag-count-inline">{entry.count}</span>
                          )}
                        </button>
                        {selected.size > 0 && entry.isRoot && (
                          <button
                            type="button"
                            className="sidebar-move"
                            disabled={moving}
                            onClick={() =>
                              void moveSelectedToTag(customAssignmentPrimaryTag(rule) || entry.label)
                            }
                            title={rule.folderPath || t('gallery.moveTo', { folder: entry.label })}
                          >
                            {t('gallery.move')}
                          </button>
                        )}
                      </div>
                    ))
                  })}
                </>
              )}
            </div>
          )}

        {filteredTagClusters.length > 0 ? (
          <div className="sidebar-collapsible">
            <button
              type="button"
              className="sidebar-section-toggle"
              aria-expanded={sectionOpen.tagGroups}
              onClick={() => setSectionOpen((s) => ({ ...s, tagGroups: !s.tagGroups }))}
            >
              <span className="sidebar-section-chevron" aria-hidden>
                {sectionOpen.tagGroups ? '▼' : '▶'}
              </span>
              <span className="sidebar-section-toggle-label">{t('gallery.tagGroups')}</span>
              <span className="muted tag-count-inline">{filteredTagClusters.length}</span>
            </button>
            {sectionOpen.tagGroups && (
              <>
                <p className="muted sidebar-hint sidebar-hint-compact">
                  {t('gallery.tagGroupsSidebarHint')}
                </p>
                {filteredTagClusters.map((cluster) => {
              const multi = cluster.variants.length > 1
              const expanded = clusterExpanded(cluster)
              if (!multi) {
                return (
                  <div key={cluster.key} className="tag-cluster-block">
                    {renderClusterVariant(cluster.variants[0])}
                  </div>
                )
              }
              return (
                <div key={cluster.key} className="tag-cluster-block">
                  <div className="sidebar-tag-row tag-cluster-header">
                    <button
                      type="button"
                      className="tag-cluster-toggle"
                      aria-expanded={expanded}
                      onClick={() => toggleClusterExpand(cluster.key)}
                      title={expanded ? t('gallery.collapse') : t('gallery.expandVariants')}
                    >
                      {expanded ? '▼' : '▶'}
                    </button>
                    <button
                      type="button"
                      className={`sidebar-tag ${filterActive({ type: 'cluster', key: cluster.key }) ? 'active' : ''}`}
                      onClick={() => applyLibraryFilter({ type: 'cluster', key: cluster.key })}
                      title={t('gallery.relatedTags', { count: cluster.variants.length })}
                    >
                      <span className="tag-name">{cluster.label}</span>
                      {showTagStats && (
                        <span className="muted tag-count-inline">{cluster.total}</span>
                      )}
                    </button>
                  </div>
                  {expanded && (
                    <div className="tag-cluster-variants">
                      {cluster.variants.map((tag) => renderClusterVariant(tag, true))}
                    </div>
                  )}
                </div>
              )
            })}
            {tagClustersTruncated > 0 && (
              <p className="muted sidebar-hint sidebar-hint-compact">
                {t('gallery.tagGroupsTruncated', {
                  shown: filteredTagClusters.length,
                  total: tagClustersTruncated
                })}
              </p>
            )}
              </>
            )}
          </div>
        ) : (
          <p className="muted sidebar-hint">
            {t('gallery.noTagsYet')}
          </p>
        )}

          {selected.size > 0 && (
            <p className="muted sidebar-hint" style={{ marginTop: 8 }}>
              {t('gallery.selectedCount', { count: selected.size })}
            </p>
          )}
        </div>
        </aside>
      ) : null}
        </div>

      {contextMenu && (
        <ContextMenuPortal
          open
          x={contextMenu.x}
          y={contextMenu.y}
          menuRef={contextMenuRef}
          onClose={() => setContextMenu(null)}
        >
          <div className="context-menu-title">{modelNameText(contextMenu.modelName, t)}</div>
            {contextMenu.versionId != null && !menuLocal && contextMenu.modelId > 0 && (
              <button
                {...contextMenuButtonProps(() => {
                  setContextMenu(null)
                  const rec = inventory.find(
                    (r) => r.modelId === contextMenu.modelId && r.versionId === contextMenu.versionId
                  )
                  void window.api.openExternal(
                    getModelPageUrl(
                      rec?.civitaiDomain ?? defaultLinkDomain,
                      contextMenu.modelId,
                      contextMenu.versionId
                    )
                  )
                })}
              >
                {t('gallery.openOnCivitaiMenu')}
              </button>
            )}
            {menuRecord && onOpenModelDetail && (
              <button {...contextMenuButtonProps(() => openLibraryDetails(menuRecord), () => setContextMenu(null))}>
                {t('gallery.modelDetails')}
              </button>
            )}
            {contextMenu.modelId > 0 && autoUpdateModelIds.has(contextMenu.modelId) && (
              <button {...contextMenuButtonProps(() => {
                void turnOffAlwaysUpdate(contextMenu.modelId, contextMenu.modelName)
              }, () => setContextMenu(null))}>
                {t('gallery.turnOffAlwaysUpdate')}
              </button>
            )}
            {contextMenu.versionId != null && (
              <button
                disabled={moving}
                // The menu closes (and gives the focus back) before the dialog opens and captures it.
                {...contextMenuButtonProps(() => {
                  setQuickAssignTarget({
                    versionId: contextMenu.versionId!,
                    modelName: contextMenu.modelName,
                    modelTags: expandCivitaiTagNames(menuRecord?.civitaiTags)
                  })
                }, () => setContextMenu(null))}
              >
                {t('gallery.assignFolderByTag')}
              </button>
            )}
            {contextMenu.versionId != null && !menuLocal && (
              <>
                <div className="context-menu-divider" />
                <div className="context-menu-subtitle">{t('gallery.setRating')}</div>
                <div className="context-menu-tag-picks context-menu-rating-picks">
                  <button
                    className="tag-chip context-menu-tag-chip"
                    {...contextMenuButtonProps(() =>
                      void setRecordRating(contextMenu.versionId!, {
                        isNsfw: false,
                        nsfwLevel: null
                      })
                    )}
                  >
                    SFW
                  </button>
                  <button
                    className="tag-chip context-menu-tag-chip"
                    {...contextMenuButtonProps(() =>
                      void setRecordRating(contextMenu.versionId!, patchForRatingLevel(1))
                    )}
                  >
                    PG
                  </button>
                  <button
                    className="tag-chip context-menu-tag-chip"
                    {...contextMenuButtonProps(() =>
                      void setRecordRating(contextMenu.versionId!, patchForRatingLevel(2))
                    )}
                  >
                    PG-13
                  </button>
                  <button
                    className="tag-chip context-menu-tag-chip"
                    {...contextMenuButtonProps(() =>
                      void setRecordRating(contextMenu.versionId!, patchForRatingLevel(4))
                    )}
                  >
                    R
                  </button>
                  <button
                    className="tag-chip context-menu-tag-chip"
                    {...contextMenuButtonProps(() =>
                      void setRecordRating(contextMenu.versionId!, patchForRatingLevel(8))
                    )}
                  >
                    X
                  </button>
                  <button
                    className="tag-chip context-menu-tag-chip"
                    {...contextMenuButtonProps(() =>
                      void setRecordRating(contextMenu.versionId!, patchForRatingLevel(16))
                    )}
                  >
                    XXX
                  </button>
                  <button
                    className="tag-chip context-menu-tag-chip"
                    {...contextMenuButtonProps(() =>
                      void setRecordRating(contextMenu.versionId!, { isNsfw: true })
                    )}
                  >
                    NSFW
                  </button>
                  <button
                    className="tag-chip context-menu-tag-chip"
                    {...contextMenuButtonProps(() =>
                      void setRecordRating(contextMenu.versionId!, {
                        isNsfw: false,
                        nsfwLevel: null
                      })
                    )}
                  >
                    {t('gallery.clearRating')}
                  </button>
                </div>
              </>
            )}
            {!menuLocal && (menuBanned || (contextMenu.versionId != null && versionBanIds.has(contextMenu.versionId)) ? (
              <button {...contextMenuButtonProps(() => {
                if (menuBanned) void unbanModel(contextMenu.modelId, contextMenu.modelName)
                else if (contextMenu.versionId != null) void allowBannedVersion(contextMenu.modelId, contextMenu.versionId)
              }, () => setContextMenu(null))}>
                {t('modelActions.unban')}</button>
            ) : (
              <BanMenuRow target={{ modelId: contextMenu.modelId, modelName: contextMenu.modelName,
                versionId: contextMenu.versionId, baseModel: menuRecord?.baseModel, sourceDomain: menuRecord?.civitaiDomain,
                knownVersions: inventory.filter(row => row.modelId === contextMenu.modelId).map(row => ({
                  id: row.versionId, name: row.versionName, baseModel: row.baseModel
                })) }}
                onDefault={() => banModel(contextMenu.modelId, contextMenu.modelName, contextMenu.versionId)}
                onSelect={(scope, resolved) => applyBan(contextMenu.modelId, contextMenu.modelName,
                  scope === 'version' ? resolved.versionId : undefined)}
                onClose={() => setContextMenu(null)} />
            ))}
            {(contextMenu.versionId != null || contextMenu.modelId > 0) && (
              <button className="context-menu-danger" {...contextMenuButtonProps(() => requestForget({
                modelId: contextMenu.modelId, versionId: contextMenu.versionId, modelName: contextMenu.modelName,
                versionName: menuRecord?.versionName
              }), () => setContextMenu(null))}>{t('modelActions.forget')}</button>
            )}
        </ContextMenuPortal>
      )}
      {banConfirmation}
      {quickAssignTarget ? (
        <AssignModelToTagModal
          key={`${quickAssignTarget.versionId}:${quickAssignTarget.initialTag ?? ''}:${quickAssignTarget.initialScope ?? 'model'}`}
          modelName={quickAssignTarget.modelName}
          modelTags={quickAssignTarget.modelTags}
          suggestions={folderTagSuggestions}
          initialQuery={quickAssignTarget.initialTag}
          initialScope={quickAssignTarget.initialScope ?? 'model'}
          disabled={moving}
          onClose={closeQuickAssign}
          onConfirm={(tag, linkedModelTags) =>
            assignFolderByTag(tag, quickAssignTarget.versionId, linkedModelTags)
          }
        />
      ) : null}
      {forgetConfirmation}
    </div>
  )
}

type LibraryCardGridProps = {
  units: QualityTierGridUnit<InventoryRecord>[]
  selected: Set<number>
  hiddenModelIds: Set<number>
  versionBanIds?: Set<number>
  temporaryVersionIds?: Set<number>
  highlightVersionId: number | null
  highlightModelId: number | null
  highlightSet: Set<number>
  autoUpdateModelIds?: ReadonlySet<number>
  hideBaseModelOnCards: boolean
  defaultLinkDomain: CivitaiDomain
  tagRules: TagFolderRule[]
  loraFolder: string
  checkpointFolder: string
  showCustomAssignmentSubfolders?: boolean
  banFunctionMode: boolean
  hideCardTags?: string[]
  hideAssignedTags?: boolean
  blockedTags?: string[]
  pausedTags?: string[]
  versionNameById: Map<number, string>
  onBanModel: (modelId: number, modelName: string, versionId?: number) => void
  onToggleSelect: (versionId: number) => void
  onOpenContextMenu: (
    e: MouseEvent,
    modelId: number,
    modelName: string,
    versionId?: number
  ) => void
  onOpenDetails: (record: InventoryRecord) => void
  onCivitaiTagClick: (tag: string, record: InventoryRecord) => void
  onQuickAssign?: (record: InventoryRecord) => void
  quickAssignVersionId?: number | null
  onBaseModelClick?: (baseModel: string) => void
  eaFavoriteSet?: Set<number>
  onToggleEaFavorite?: (modelId: number) => void
  libraryPreviewCacheBust?: Record<number, number>
  libraryPreviewOverrides?: Record<number, ModelCardPreviewOverride>
  browseVideoPreviews?: boolean
  /** The grid element (GalleryTab runs useCardRoving on it). */
  gridRef?: RefObject<HTMLDivElement>
}

/** Isolates card renders from search-input keystrokes until deferred filter catches up. */
const LibraryCardGrid = memo(function LibraryCardGrid({
  units,
  selected,
  hiddenModelIds,
  versionBanIds = new Set<number>(),
  temporaryVersionIds,
  highlightVersionId,
  highlightModelId,
  highlightSet,
  autoUpdateModelIds,
  hideBaseModelOnCards,
  defaultLinkDomain,
  tagRules,
  loraFolder,
  checkpointFolder,
  showCustomAssignmentSubfolders = true,
  banFunctionMode,
  hideCardTags,
  hideAssignedTags = false,
  blockedTags = [],
  pausedTags = [],
  versionNameById,
  onBanModel,
  onToggleSelect,
  onOpenContextMenu,
  onOpenDetails,
  onCivitaiTagClick,
  onQuickAssign,
  quickAssignVersionId = null,
  onBaseModelClick,
  eaFavoriteSet,
  onToggleEaFavorite,
  libraryPreviewCacheBust,
  libraryPreviewOverrides = {},
  browseVideoPreviews = false,
  gridRef
}: LibraryCardGridProps) {
  return (
    <div ref={gridRef} className="gallery-grid">
      {units.map((unit) =>
        unit.kind === 'pair' ? (
          <LibraryQualityPairCard
            key={`pair:${unit.key}`}
            cardFocus="roving"
            high={unit.high}
            low={unit.low}
            highPreviewOverride={libraryPreviewOverrides[unit.high.versionId]}
            lowPreviewOverride={libraryPreviewOverrides[unit.low.versionId]}
            browseVideoPreviews={browseVideoPreviews}
            selectedHigh={selected.has(unit.high.versionId)}
            selectedLow={selected.has(unit.low.versionId)}
            banned={hiddenModelIds.has(unit.high.modelId) || versionBanIds.has(unit.high.versionId) || versionBanIds.has(unit.low.versionId)}
            temporary={
              Boolean(temporaryVersionIds?.has(unit.high.versionId)) ||
              Boolean(temporaryVersionIds?.has(unit.low.versionId))
            }
            highlight={
              highlightVersionId === unit.high.versionId ||
              highlightVersionId === unit.low.versionId ||
              highlightModelId === unit.high.modelId
            }
            sessionNew={
              highlightSet.has(unit.high.versionId) || highlightSet.has(unit.low.versionId)
            }
            alwaysUpdate={autoUpdateModelIds?.has(unit.high.modelId) ?? false}
            hideBaseModelOnCards={hideBaseModelOnCards}
            defaultLinkDomain={defaultLinkDomain}
            tagRules={tagRules}
            loraFolder={loraFolder}
            checkpointFolder={checkpointFolder}
            showCustomSubfolders={showCustomAssignmentSubfolders}
            banFunctionMode={banFunctionMode}
            hideCardTags={hideCardTags}
            hideAssignedTags={hideAssignedTags}
            blockedTags={blockedTags}
            pausedTags={pausedTags}
            onBanModel={onBanModel}
            onToggleSelect={onToggleSelect}
            onOpenContextMenu={onOpenContextMenu}
            onOpenDetails={onOpenDetails}
            onCivitaiTagClick={onCivitaiTagClick}
            onQuickAssign={onQuickAssign}
            quickAssignOpen={quickAssignVersionId === unit.high.versionId}
            onBaseModelClick={onBaseModelClick}
            eaFavorited={eaFavoriteSet?.has(unit.high.modelId) ?? false}
            onToggleEaFavorite={onToggleEaFavorite}
            previewCacheBust={libraryPreviewCacheBust}
          />
        ) : (
          <LibraryModelCard
            key={unit.item.versionId}
            cardFocus="roving"
            record={unit.item}
            previewOverride={libraryPreviewOverrides[unit.item.versionId]}
            browseVideoPreviews={browseVideoPreviews}
            selected={selected.has(unit.item.versionId)}
            banned={hiddenModelIds.has(unit.item.modelId) || versionBanIds.has(unit.item.versionId)}
            temporary={Boolean(temporaryVersionIds?.has(unit.item.versionId))}
            highlight={
              highlightVersionId === unit.item.versionId ||
              highlightModelId === unit.item.modelId
            }
            sessionNew={highlightSet.has(unit.item.versionId)}
            alwaysUpdate={autoUpdateModelIds?.has(unit.item.modelId) ?? false}
            hideBaseModelOnCards={hideBaseModelOnCards}
            defaultLinkDomain={defaultLinkDomain}
            tagRules={tagRules}
            loraFolder={loraFolder}
            checkpointFolder={checkpointFolder}
            showCustomSubfolders={showCustomAssignmentSubfolders}
            banFunctionMode={banFunctionMode}
            hideCardTags={hideCardTags}
            hideAssignedTags={hideAssignedTags}
            blockedTags={blockedTags}
            pausedTags={pausedTags}
            onBanModel={onBanModel}
            duplicateOfName={
              unit.item.duplicateOfVersionId != null
                ? versionNameById.get(unit.item.duplicateOfVersionId) ??
                  `#${unit.item.duplicateOfVersionId}`
                : null
            }
            onToggleSelect={onToggleSelect}
            onOpenContextMenu={onOpenContextMenu}
            onOpenDetails={onOpenDetails}
            onCivitaiTagClick={onCivitaiTagClick}
            onQuickAssign={onQuickAssign}
            quickAssignOpen={quickAssignVersionId === unit.item.versionId}
            onBaseModelClick={onBaseModelClick}
            eaFavorited={eaFavoriteSet?.has(unit.item.modelId) ?? false}
            onToggleEaFavorite={onToggleEaFavorite}
            previewCacheBust={libraryPreviewCacheBust?.[unit.item.versionId]}
          />
        )
      )}
    </div>
  )
})

export const GalleryTab = memo(GalleryTabInner)
