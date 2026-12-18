import { useForgetModel, useOnModelForgotten } from '../hooks/useForgetModel'
import { matchesSelection } from '../../../shared/model-actions'
import {
  startTransition,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode
} from 'react'
import type { DeferredDownload, InventoryRecord, TagFolderRule, WatchRule } from '../../../shared/types'
import { isDeferredVisibleInAwaitingTab } from '../../../shared/deferred-visibility'
import {
  MAX_AUTO_DEFERRED_ATTEMPTS,
  shouldAutoRetryDeferred
} from '../../../shared/download-errors'
import { deferredKindText, downloadReasonText } from '../utils/download-reason'
import { awaitingAccessGroup, canWaitForDeferredUnlock } from '../../../shared/early-access'
import { formatCountdownTo, formatWaitDuration, isDisplayablePreviewUrl } from '../../../shared/utils'
import { isPermanentlyBannedModelTag, isPausedOnlyModelTag, expandCivitaiTagNames, bindModelTagsToFolderRule, findRuleForTag, parseTagRuleNames, liveFolderRoutingTag, isUnsortedRoutingTag } from '../../../shared/tag-routing'
import { useI18n, type TranslateFn } from '../i18n/context'
import { ipcErrorText } from '../utils/ipc-error'
import { modelNameText } from '../utils/civitai-labels'
import { StatusModelCard } from './StatusModelCard'
import { BuzzAccessActions } from './BuzzAccessActions'
import { ModelCardInfo } from './ModelCardInfo'
import { BanMenuRow } from './BanMenuRow'
import { useBanScope } from '../hooks/useBanScope'
import { useBusyIds } from '../hooks/useBusyIds'
import { FloatingMarkSeenToggle } from './FloatingMarkSeenToggle'
import { AssignModelToTagModal } from './AssignModelToTagModal'
import { SidebarDownloadCalendar } from './SidebarDownloadCalendar'
import { MoreTagsChip } from './MoreTagsChip'
import { useTagVisibility } from '../tag-visibility'
import { contextMenuButtonProps, ContextMenuPortal } from '../utils/context-menu'
import { resolveModelCardThumb, deferredCardPreviewSource, inventoryByVersionMap, videoPreviewAvailabilityFor } from '../utils/model-card-preview'
import { useModelCardPreviewOverrides } from '../hooks/useModelCardPreviewOverrides'
import { forgetDeferredEnrichAttempt, nextDeferredEnrichCheck, planDeferredEnrich } from '../utils/deferred-enrich-plan'
import { useResultsWindow } from '../hooks/useResultsWindow'
import { scrollResultsAnchorIntoView } from '../utils/scroll-results'
import { ResultsPager } from './ResultsPager'
import {
  normalizeResultsDisplayMode,
  normalizeResultsPageSize,
  type ResultsDisplayMode
} from '../../../shared/results-display'
import type { ModelDetailTarget } from './ModelDetailModal'
import {
  aggregateBaseModelOptions,
  baseModelLabel,
  baseModelsMatch
} from '../../../shared/base-model-label'
import { describeNsfwRatingForCard } from '../../../shared/nsfw-rating'
import {
  countModelsByRatingFilter,
  matchesRatingFilter,
  RATING_FILTER_OPTIONS,
  type RatingFilter
} from '../../../shared/rating-filter'
import {
  cardTagFolderRole,
  cardTagFolderRoleClass,
  shortCardFolderLabel,
  sortTagsByFolderRole
} from './gallery-card-utils'
import {
  DEFERRED_SORT_OPTIONS,
  normalizeDeferredSort,
  type AwaitingKindFilter,
  type AwaitingSideFilter,
  type DeferredSort
} from '../view-prefs'
import { usePageView } from '../hooks/usePageView'
import { useCardContextMenu } from '../hooks/useCardContextMenu'
import { useMarkSeen } from '../hooks/useMarkSeen'
import { resetPageView } from '../utils/page-view-store'
import { PageToolbar } from './page/PageToolbar'
import { useCardRoving } from './card/useCardRoving'
import { CardGridSkeleton } from './ui/CardGridSkeleton'
import { EmptyState } from './ui/EmptyState'
import { RatingBadge } from './card/RatingBadge'
import { CardBanButton, CardDetailButton, CardFavoriteButton, CardWebButton } from './card/CardTitleActions'

function newId(): string {
  return crypto.randomUUID()
}

type SideFilter = AwaitingSideFilter
type KindFilter = AwaitingKindFilter

/**
 * Preserve filters on, no tab badge: the side filters that come back when the page opens again. The others
 * are review views of this session (snapshots, session bans / pauses) and open on All.
 */
function sideFilterKeptOnOpen(filter: SideFilter): boolean {
  return filter.type === 'baseModel' || filter.type === 'wait' || filter.type === 'buy' || filter.type === 'key' ||
    filter.type === 'favorites'
}

/** Local calendar day (YYYY-MM-DD) for ban-seen marks (shared with Missing). */
function localDayKey(d = new Date()): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

interface Props {
  bannedModelIds?: ReadonlySet<number>
  bannedVersionIds?: ReadonlySet<number>
  deferred: DeferredDownload[]
  /** The first read of this list after startup has not answered yet (skeleton instead of an empty list). */
  listLoading?: boolean
  watchRules?: WatchRule[]
  domain: 'com' | 'red' | 'both'
  hasApiKey: boolean
  onRefresh: () => Promise<void>
  /** Re-read only the Early access list (after an enrich); falls back to onRefresh. */
  onRefreshDeferred?: () => Promise<void>
  isActive?: boolean
  /** Early access is the page under Tag Folders opened from its model detail (isActive false); default isActive. */
  isOpen?: boolean
  /** Preserve filters on = the view comes back from the page view store; off = defaults at mount. */
  preserveView?: boolean
  onBrowseModelBanned?: (
    modelId: number,
    stub: {
      name: string
      versionId?: number
      type?: string
      previewUrl?: string
    }
  ) => void
  banFunctionMode?: boolean
  onBanFunctionModeChange?: (enabled: boolean) => void
  onShowInLibrary?: (modelId: number, modelName: string) => void
  onOpenModelDetail?: (target: ModelDetailTarget) => void
  eaFavoriteIds?: number[]
  onToggleEaFavorite?: (modelId: number) => void
  tagRules?: TagFolderRule[]
  tagSuggestions?: string[]
  inventory?: InventoryRecord[]
  loraFolder?: string
  checkpointFolder?: string
  hiddenTags?: string[]
  bannedTags?: string[]
  /** Model IDs banned this session (same rule as Missing → Session bans). */
  sessionBanModelIds?: number[]
  /** Model IDs paused this session (same rule as Missing → Session pause). */
  sessionPauseModelIds?: number[]
  /** Clear Browse/App ban state after Unban from this tab. */
  onBrowseModelUnbanned?: (modelId: number, versionId?: number) => void
  /** Tab badge — if > 0 open New this session, else All. */
  badgeCount?: number
  /** Version ids currently counted on the EA +N badge (snapshot on tab open). */
  sessionNewVersionIds?: number[]
  fastTagMode?: boolean
  confirmTagFolderMoves?: boolean
  onSaveTagRules?: (rules: TagFolderRule[]) => Promise<void>
  onOpenTagFolders?: (tag: string) => void
  browseVideoPreviews?: boolean
  /** `{user}`: Civitai username of the API key (settings, from GET /me). */
  civitaiUsername?: string
  onOpenSettings?: () => void
  /** Cards are mounted in windows (Settings → results display), like Missing and Library. */
  resultsDisplayMode?: ResultsDisplayMode
  resultsPageSize?: number
}

function modelPageUrl(domain: 'com' | 'red' | 'both', modelId: number, versionId: number): string {
  const host = domain === 'red' ? 'civitai.red' : 'civitai.com'
  return `https://${host}/models/${modelId}?modelVersionId=${versionId}`
}

/** Local calendar day (YYYY-MM-DD) when early access unlocks. */
function unlockDayKey(iso: string | undefined | null): string | null {
  if (!iso?.trim()) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function sortDeferred(
  items: DeferredDownload[],
  favoriteIds: Set<number>,
  mode: DeferredSort,
  /** Reverses the mode's order; favorites stay first. */
  ascending = false
): DeferredDownload[] {
  const list = [...items]
  const byMode = (a: DeferredDownload, b: DeferredDownload): number => {
    switch (mode) {
      case 'name':
        return a.modelName.localeCompare(b.modelName)
      case 'folder':
        return (
          (a.routingTag || '\uffff').localeCompare(b.routingTag || '\uffff') ||
          a.modelName.localeCompare(b.modelName)
        )
      case 'recent':
        return (
          new Date(b.deferredAt).getTime() - new Date(a.deferredAt).getTime() ||
          a.modelName.localeCompare(b.modelName)
        )
      case 'unlock':
      default: {
        const aEnd = a.earlyAccessEndsAt
          ? new Date(a.earlyAccessEndsAt).getTime()
          : Number.MAX_SAFE_INTEGER
        const bEnd = b.earlyAccessEndsAt
          ? new Date(b.earlyAccessEndsAt).getTime()
          : Number.MAX_SAFE_INTEGER
        if (aEnd !== bEnd) return aEnd - bEnd
        return new Date(b.deferredAt).getTime() - new Date(a.deferredAt).getTime()
      }
    }
  }
  list.sort((a, b) => {
    const af = favoriteIds.has(a.modelId) ? 0 : 1
    const bf = favoriteIds.has(b.modelId) ? 0 : 1
    if (af !== bf) return af - bf
    return ascending ? byMode(b, a) : byMode(a, b)
  })
  return list
}

function matchesSearch(item: DeferredDownload, q: string, t: TranslateFn): boolean {
  if (!q) return true
  return (
    item.modelName.toLowerCase().includes(q) ||
    modelNameText(item.modelName, t).toLowerCase().includes(q) ||
    (item.versionName?.toLowerCase().includes(q) ?? false) ||
    item.modelType.toLowerCase().includes(q) ||
    (item.baseModel?.toLowerCase().includes(q) ?? false) ||
    (item.routingTag?.toLowerCase().includes(q) ?? false) ||
    (item.civitaiTags ?? []).some((tag) => tag.toLowerCase().includes(q)) ||
    String(item.modelId).includes(q) ||
    String(item.versionId).includes(q)
  )
}

function deferredBaseModelLabel(
  item: DeferredDownload,
  browseCards: Record<number, import('../../../shared/types').WatchRuleTestModel>,
  inventoryByVersion: Map<number, InventoryRecord>
): string {
  const bm = (
    item.baseModel?.trim() ||
    browseCards[item.versionId]?.baseModel?.trim() ||
    inventoryByVersion.get(item.versionId)?.baseModel?.trim() ||
    ''
  )
  return bm || '—'
}

function deferredNeedsBaseModelBackfill(
  item: DeferredDownload,
  browseCards: Record<number, import('../../../shared/types').WatchRuleTestModel>,
  inventoryByVersion: Map<number, InventoryRecord>
): boolean {
  if ((item.baseModel || '').trim()) return false
  if (browseCards[item.versionId]?.baseModel?.trim()) return false
  if (inventoryByVersion.get(item.versionId)?.baseModel?.trim()) return false
  return true
}

function resolveDeferredNsfw(
  item: DeferredDownload,
  browseCards: Record<number, import('../../../shared/types').WatchRuleTestModel>,
  inventoryByVersion: Map<number, InventoryRecord>
): { nsfw?: boolean; nsfwLevel?: number } {
  const card = browseCards[item.versionId]
  const owned = inventoryByVersion.get(item.versionId)
  return {
    nsfw: card?.nsfw ?? owned?.isNsfw,
    nsfwLevel: card?.nsfwLevel ?? owned?.nsfwLevel
  }
}

function resolveDeferredModelType(item: DeferredDownload): string {
  const raw = (item.modelType || '').trim()
  const upper = raw.toUpperCase()
  if (upper === 'LORA' || upper === 'LORAS') return 'LoRA'
  if (upper === 'CHECKPOINT' || upper === 'CHECKPOINTS') return 'Checkpoint'
  if (upper === 'TEXTUALINVERSION' || upper === 'TEXTUAL INVERSION') return 'TextualInversion'
  if (upper === 'VAE') return 'VAE'
  if (upper === 'TEXENCODER' || upper === 'TEXTENCODER' || upper === 'TEXT ENCODER') {
    return 'Text Encoder'
  }
  if (raw) return raw
  const folder = (item.outputFolder || '').replace(/\\/g, '/').toLowerCase()
  if (folder.includes('/checkpoint')) return 'Checkpoint'
  if (folder.includes('/vae')) return 'VAE'
  if (folder.includes('/embedding') || folder.includes('/textual')) return 'TextualInversion'
  if (folder.includes('/textencoder') || folder.includes('/text-encoder') || folder.includes('/clip')) {
    return 'Text Encoder'
  }
  if (folder.includes('/lora')) return 'LoRA'
  return 'LoRA'
}

function itemHasPausedTag(
  item: DeferredDownload,
  hiddenTags: string[],
  bannedTags: string[]
): boolean {
  for (const tag of expandCivitaiTagNames(item.civitaiTags)) {
    if (isPausedOnlyModelTag(tag, hiddenTags, bannedTags)) return true
  }
  const route = item.routingTag?.trim()
  if (route && isPausedOnlyModelTag(route, hiddenTags, bannedTags)) return true
  return false
}

function itemHasBannedTag(item: DeferredDownload, bannedTags: string[]): boolean {
  for (const tag of expandCivitaiTagNames(item.civitaiTags)) {
    if (isPermanentlyBannedModelTag(tag, bannedTags)) return true
  }
  const route = item.routingTag?.trim()
  if (route && isPermanentlyBannedModelTag(route, bannedTags)) return true
  return false
}

export function DeferredTab({
  deferred,
  listLoading = false,
  watchRules = [],
  domain,
  hasApiKey,
  onRefresh,
  onRefreshDeferred,
  isActive = false,
  isOpen: isOpenProp,
  preserveView = false,
  onBrowseModelBanned,
  banFunctionMode = false,
  onBanFunctionModeChange,
  onShowInLibrary: _onShowInLibrary,
  onOpenModelDetail,
  eaFavoriteIds = [],
  onToggleEaFavorite,
  tagRules = [],
  tagSuggestions = [],
  inventory = [],
  loraFolder = '',
  checkpointFolder = '',
  hiddenTags = [],
  bannedTags = [],
  sessionBanModelIds = [],
  sessionPauseModelIds = [],
  onBrowseModelUnbanned,
  bannedModelIds,
  bannedVersionIds,
  badgeCount,
  sessionNewVersionIds = [],
  fastTagMode = false,
  confirmTagFolderMoves = true,
  onSaveTagRules,
  onOpenTagFolders,
  browseVideoPreviews = false,
  civitaiUsername,
  onOpenSettings,
  resultsDisplayMode: resultsDisplayModeProp = 'autoAdvance',
  resultsPageSize: resultsPageSizeProp = 100
}: Props) {
  const { t, locale } = useI18n()
  const tagVisibility = useTagVisibility()
  const resultsPageSize = normalizeResultsPageSize(resultsPageSizeProp)
  const displayMode =
    normalizeResultsDisplayMode(resultsDisplayModeProp) === 'pages' ? 'pages' : 'lazy'
  const { requestForget, confirmation: forgetConfirmation } = useForgetModel()
  useOnModelForgotten(selection => {
    const keep = ([, row]: [number, DeferredDownload]) => !matchesSelection(selection, row.modelId, row.versionId)
    setTemporaryAllowedByModelId(prev => new Map([...prev].filter(keep)))
    setSessionBannedByModelId(prev => new Map([...prev].filter(keep)))
  })
  const [, setTick] = useState(0)
  const { requestBan: requestBanScope, confirmation: banConfirmation } = useBanScope()
  const { isBusy, begin: beginBusy, end: endBusy } = useBusyIds()
  const [hiddenModelIds, setHiddenModelIds] = useState<Set<number>>(() => new Set())
  const [sessionBannedVersionIds, setSessionBannedVersionIds] = useState(() => new Set<number>())
  const [banMode, setBanMode] = useState(Boolean(banFunctionMode))
  // The view lives in the page view store entry `awaiting`. Preserve filters off: the page opens with its defaults
  // (the entry lives while the page is mounted), reset before the first read (nobody follows the entry then: App only
  // while Preserve filters is on). The page keeps its view in local state (read once here) and reports it with `set`,
  // so a change renders this page once.
  const preserveViewRef = useRef(preserveView)
  preserveViewRef.current = preserveView
  useState(() => {
    if (!preserveView) resetPageView('awaiting')
  })
  const view = usePageView('awaiting', { live: false })
  const stored = view.prefs
  // Badge → New this session; no badge → All (like Updates Unseen); Preserve filters on keeps a stable side filter.
  const openSessionNew = (badgeCount ?? 0) > 0
  const [sideFilter, setSideFilter] = useState<SideFilter>(
    openSessionNew
      ? { type: 'sessionNew' }
      : preserveView && sideFilterKeptOnOpen(stored.sideFilter)
        ? stored.sideFilter
        : { type: 'all' }
  )
  const sessionNewSnapshotRef = useRef<Set<number>>(
    new Set(openSessionNew ? sessionNewVersionIds : [])
  )
  const [sessionNewSnapIds, setSessionNewSnapIds] = useState<number[]>(() =>
    openSessionNew ? [...sessionNewVersionIds] : []
  )

  const [kindFilter, setKindFilter] = useState<KindFilter>(
    !openSessionNew && preserveView ? stored.kindFilter : 'all'
  )
  const [hideBanned, setHideBanned] = useState(stored.hideBanned)
  const [hidePaused, setHidePaused] = useState(stored.hidePaused)
  const [hideSeen, setHideSeen] = useState(stored.hideSeen)
  const [markSeenMode, setMarkSeenMode] = useState(stored.markSeenMode)
  const [openDataReady, setOpenDataReady] = useState(false)
  const [banSeenByModelId, setBanSeenByModelId] = useState<Record<number, string>>({})
  const banSeenByModelIdRef = useRef(banSeenByModelId)
  banSeenByModelIdRef.current = banSeenByModelId
  const sendBanSeen = useCallback((ids: number[]) => {
    if (typeof window.api.markMissingBanSeen !== 'function') return
    const day = localDayKey()
    void window.api.markMissingBanSeen(ids, day).then((snap) => {
      const byId = snap.byModelId ?? {}
      banSeenByModelIdRef.current = byId
      setBanSeenByModelId(byId)
    })
  }, [])
  const isBanSeen = useCallback((modelId: number) => Boolean(banSeenByModelIdRef.current[modelId]), [])
  const markBanSeen = useCallback((modelId: number, day: string) => {
    banSeenByModelIdRef.current = { ...banSeenByModelIdRef.current, [modelId]: day }
    setBanSeenByModelId((prev) => (prev[modelId] ? prev : { ...prev, [modelId]: day }))
  }, [])
  const { queue: queueBanSeen, arm: armBanSeenOnEnter, sideLeave: tryMarkBanSeenOnSideLeave, unqueue: unqueueBanSeen, disarm: disarmBanSeen } =
    useMarkSeen({ mode: markSeenMode, active: isActive, isSeen: isBanSeen, mark: markBanSeen, send: sendBanSeen })

  const clearBanSeenMark = useCallback(async (modelId: number) => {
    if (modelId <= 0) return
    unqueueBanSeen(modelId)
    const next = { ...banSeenByModelIdRef.current }
    delete next[modelId]
    banSeenByModelIdRef.current = next
    setBanSeenByModelId(next)
    if (typeof window.api.clearMissingBanSeen !== 'function') return
    try {
      const snap = await window.api.clearMissingBanSeen({ modelId })
      const byId = snap.byModelId ?? {}
      banSeenByModelIdRef.current = byId
      setBanSeenByModelId(byId)
    } catch {
      /* keep optimistic clear */
    }
  }, [unqueueBanSeen])

  /** Unseen sidebar: keep cards visible after mark until Hide seen (like Missing). */
  const unseenSnapshotRef = useRef<Set<number>>(new Set())
  const reviewPoolRef = useRef<DeferredDownload[]>([])
  const [modelTypeFilter, setModelTypeFilter] = useState<string | null>(
    openSessionNew ? null : stored.modelTypeFilter
  )
  const [sidebarExpanded, setSidebarExpanded] = useState(stored.sidebarExpanded)
  const [sectionOpen, setSectionOpen] = useState({ baseModels: true })
  const [sidebarSearch, setSidebarSearch] = useState('')
  const deferredSidebarSearch = useDeferredValue(sidebarSearch)
  const [unlockDayFilter, setUnlockDayFilter] = useState<string | null>(null)
  const [deferredSort, setDeferredSort] = useState<DeferredSort>(stored.deferredSort)
  // Sort direction (false = the default order: soonest unlock / newest / A→Z first).
  const [sortAscending, setSortAscending] = useState(stored.sortAscending)
  const [ratingFilter, setRatingFilter] = useState<RatingFilter>(stored.ratingFilter)
  // The tab-badge view (New this session) opens without the saved search, as it opens without the other filters.
  const [search, setSearch] = useState(openSessionNew ? '' : stored.search)
  // The field shows `search` at once; the list follows the deferred copy (as Library / Updates / Incomplete).
  const deferredSearch = useDeferredValue(search)
  // The typed value, stored at unmount when the deferred copy (the one reported) had not reached it yet.
  const searchRef = useRef(search)
  searchRef.current = search
  // The badge view's empty search is not reported (the saved one stays) until the user types.
  const badgeSearchRef = useRef(openSessionNew)
  // Reported: the view as the user left it. Not reported: the hide toggles (the user's own choice is reported where it is
  // made, never the automatic switch-off of an unavailable toggle) and, while the tab-badge view (New this session)
  // shows, the side, kind and model type filters it set (a one-shot view). The deferred search is reported, so App
  // (which follows the entry while Preserve filters is on) does not render per keystroke.
  useEffect(() => {
    const badgeView = sideFilter.type === 'sessionNew'
    if (badgeSearchRef.current && deferredSearch !== '') badgeSearchRef.current = false
    view.set({
      ...(badgeSearchRef.current ? {} : { search: deferredSearch }),
      ratingFilter,
      deferredSort,
      ...(badgeView ? {} : { sideFilter, kindFilter, modelTypeFilter }),
      markSeenMode,
      sidebarExpanded,
      sortAscending
    })
  }, [
    view,
    deferredSearch,
    ratingFilter,
    deferredSort,
    sideFilter,
    kindFilter,
    markSeenMode,
    modelTypeFilter,
    sidebarExpanded,
    sortAscending
  ])
  useEffect(
    () => () => {
      // Preserve filters off: the entry ends with the page (a later switch to on starts from the defaults).
      if (!preserveViewRef.current) resetPageView('awaiting')
      // The last typed value is stored even when the page goes before the deferred copy caught up (not the badge
      // view's untouched empty search).
      else if (!badgeSearchRef.current || searchRef.current !== '') view.set({ search: searchRef.current })
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- unmount only; `view` (live: false) keeps its identity
    []
  )
  const [quickAssignTarget, setQuickAssignTarget] = useState<{
    item: DeferredDownload
    initialTag?: string
  } | null>(null)
  const [assignBusy, setAssignBusy] = useState(false)
  const [tagMessage, setTagMessage] = useState('')
  /** Kept after Ban so Session bans sidebar can still find them this session. */
  const [sessionBannedByModelId, setSessionBannedByModelId] = useState<
    Map<number, DeferredDownload>
  >(() => new Map())
  /** Allowed/unbanned cards kept in-grid until Early Access tab is left. */
  const [temporaryAllowedByModelId, setTemporaryAllowedByModelId] = useState<
    Map<number, DeferredDownload>
  >(() => new Map())
  /** Why the hold exists — keep Allow cards on Paused/Banned-by-tag filters. */
  const [temporaryHoldKindByModelId, setTemporaryHoldKindByModelId] = useState<
    Map<number, 'pausedByTag' | 'bannedByTag' | 'sessionBan'>
  >(() => new Map())
  /** Tag-skip allowlist ids from Allow this session (visibility + pause filter). */
  const [tagSkipAllowIds, setTagSkipAllowIds] = useState<Set<number>>(() => new Set())
  /** Favorites used for sort — refreshed only when entering the tab (no jump while starring). */
  const [pinFavoriteIds, setPinFavoriteIds] = useState<number[]>(eaFavoriteIds)
  const { menu: contextMenu, setMenu: setContextMenu, menuRef: contextMenuRef, open: openCardMenu } =
    useCardContextMenu<{ item: DeferredDownload }>({ stopPropagation: true })
  const openContextMenu = useCallback((e: MouseEvent, item: DeferredDownload) => openCardMenu(e, { item }), [openCardMenu])
  const isOpen = isOpenProp ?? isActive
  const wasOpenRef = useRef(false)
  const wasActiveRef = useRef(false)
  const deferredVersionSnapshotRef = useRef('')
  const enrichBusyRef = useRef(false)
  /** First-seen card order for the current filter — Allow/Unban must not reshuffle. */
  const sessionOrderRef = useRef<number[]>([])
  const sessionOrderFilterKeyRef = useRef('')

  useEffect(() => {
    setBanMode(Boolean(banFunctionMode))
  }, [banFunctionMode])

  useEffect(() => {
    const justOpened = isOpen && !wasOpenRef.current
    const regained = isActive && !wasActiveRef.current
    wasOpenRef.current = isOpen
    wasActiveRef.current = isActive
    if (!isOpen) {
      setTemporaryAllowedByModelId(new Map())
      setTemporaryHoldKindByModelId(new Map())
      sessionOrderRef.current = []
      sessionOrderFilterKeyRef.current = ''
      return
    }
    // Back from Tag Folders opened from a model detail: the view stays; an armed Mark-seen card is dropped.
    if (regained && !justOpened) {
      disarmBanSeen()
      return
    }
    if (justOpened) {
      setPinFavoriteIds(eaFavoriteIds)
      disarmBanSeen()
      if ((badgeCount ?? 0) > 0 && sessionNewVersionIds.length > 0) {
        const snap = [...sessionNewVersionIds]
        sessionNewSnapshotRef.current = new Set(snap)
        setSessionNewSnapIds(snap)
        setSideFilter({ type: 'sessionNew' })
        setKindFilter('all')
        setModelTypeFilter(null)
        setUnlockDayFilter(null)
      } else if (preserveViewRef.current) {
        // Preserve filters on keeps the view (a stable side filter and the kind filter); review views reset.
        setSideFilter((prev) => (sideFilterKeptOnOpen(prev) ? prev : { type: 'all' }))
      } else {
        setSideFilter({ type: 'all' })
        setKindFilter('all')
      }
      const allowlist = window.api.getTagSkipAllowlist?.().then((snap) => {
        const ids = snap?.modelIds ?? []
        setTagSkipAllowIds(new Set(ids.filter((id) => id > 0)))
      }).catch(() => {
        /* older preload without API — keep local set */
      })
      const banSeen =
        typeof window.api.getMissingBanSeen === 'function'
          ? window.api.getMissingBanSeen().then((snap) => {
              const byId = snap.byModelId ?? {}
              banSeenByModelIdRef.current = byId
              setBanSeenByModelId(byId)
            })
          : undefined
      // The hide toggles' availability depends on these two reads.
      void Promise.allSettled([allowlist, banSeen]).then(() => setOpenDataReady(true))
    }
  }, [isOpen, isActive, eaFavoriteIds, badgeCount, sessionNewVersionIds, disarmBanSeen])

  const toggleBanMode = useCallback(() => {
    const next = !banMode
    setBanMode(next)
    onBanFunctionModeChange?.(next)
  }, [banMode, onBanFunctionModeChange])

  const onRefreshRef = useRef(onRefresh)
  onRefreshRef.current = onRefresh
  const onRefreshDeferredRef = useRef(onRefreshDeferred)
  onRefreshDeferredRef.current = onRefreshDeferred
  /** versionId → when an enrich last covered it (see planDeferredEnrich). */
  const enrichAttemptedRef = useRef(new Map<number, number>())
  /** One timer that runs the plan again when the earliest cooldown ends (cleared on unmount). */
  const enrichRecheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [enrichRecheck, setEnrichRecheck] = useState(0)
  useEffect(
    () => () => {
      if (enrichRecheckTimerRef.current) clearTimeout(enrichRecheckTimerRef.current)
      enrichRecheckTimerRef.current = null
    },
    []
  )

  // 404 / not-found deferred rows are owned by the Missing tab when the model listing
  // is confirmed gone; live models stay as interrupted deferred for retry.
  // them on classify). Showing them here duplicates the card and clutters Awaiting access.
  const visibleDeferred = useMemo(
    () => deferred.filter((d) => d.failureKind !== 'not_found'),
    [deferred]
  )

  const inventoryByVersion = useMemo(() => inventoryByVersionMap(inventory), [inventory])

  const previewSources = useMemo(
    () => visibleDeferred.map((d) => deferredCardPreviewSource(d, inventoryByVersion)),
    [visibleDeferred, inventoryByVersion]
  )

  const { overrides: previewOverrides, browseCards, markPreviewBroken } =
    useModelCardPreviewOverrides(previewSources, {
      enabled: isActive,
      contentFilter: 'all',
      fetchVideo: browseVideoPreviews
    })

  useEffect(() => {
    if (!isActive || enrichBusyRef.current) return
    const versionKey = visibleDeferred
      .map((d) => d.versionId)
      .filter((id) => id > 0)
      .sort((a, b) => a - b)
      .join(',')
    const prevKey = deferredVersionSnapshotRef.current
    // First paint: let browse-cache / preview hook fill thumbs — don't storm enrichDeferred.
    const previousIds = new Set(prevKey.split(','))
    deferredVersionSnapshotRef.current = versionKey
    // Previews: hook fills thumbs; also run enrich when many rows lack stored previewUrl
    // (Session pause often never hit browse_card_cache during harvest skip).
    // Each row is tried once per cooldown, however often the list is pushed again.
    const now = Date.now()
    const attempted = enrichAttemptedRef.current
    const ids = planDeferredEnrich(visibleDeferred.map((d) => ({
      versionId: d.versionId,
      isNew: prevKey !== '' && !previousIds.has(String(d.versionId)),
      needsBaseModel: deferredNeedsBaseModelBackfill(d, browseCards, inventoryByVersion),
      missingPreview: !isDisplayablePreviewUrl(d.previewUrl)
    })), attempted, now)
    // Rows still lacking a preview or base model are checked again when the cooldown ends, without
    // waiting for another list push (one timer; the previous one is replaced).
    if (enrichRecheckTimerRef.current) clearTimeout(enrichRecheckTimerRef.current)
    const wait = nextDeferredEnrichCheck(attempted, now)
    enrichRecheckTimerRef.current = wait === null ? null : setTimeout(() => {
      enrichRecheckTimerRef.current = null
      setEnrichRecheck((n) => n + 1)
    }, wait + 1_000)
    if (!ids.length) return
    enrichBusyRef.current = true
    void window.api
      .enrichDeferred()
      .then(
        () => (onRefreshDeferredRef.current ?? onRefreshRef.current)(),
        () => {
          // The call failed, so these rows were not tried; the next run may try them again.
          forgetDeferredEnrichAttempt(ids, attempted, now)
        }
      )
      .catch(() => {})
      .finally(() => {
        enrichBusyRef.current = false
      })
  }, [
    isActive,
    visibleDeferred,
    inventoryByVersion,
    browseCards,
    enrichRecheck
  ])

  useEffect(() => {
    if (!isActive) return
    const id = setInterval(() => setTick((tick) => tick + 1), 30_000)
    return () => clearInterval(id)
  }, [isActive])

  const liveFavoriteSet = useMemo(() => new Set(eaFavoriteIds), [eaFavoriteIds])
  const pinFavoriteSet = useMemo(() => new Set(pinFavoriteIds), [pinFavoriteIds])
  const sessionBanSet = useMemo(() => new Set(sessionBanModelIds), [sessionBanModelIds])
  const isDirectlyBanned = useCallback((item: DeferredDownload) =>
    sessionBannedByModelId.has(item.modelId) || Boolean(bannedModelIds?.has(item.modelId)) ||
    sessionBannedVersionIds.has(item.versionId) || Boolean(bannedVersionIds?.has(item.versionId)) ||
    sessionBanSet.has(item.modelId),
  [sessionBannedByModelId, sessionBannedVersionIds, bannedModelIds, bannedVersionIds, sessionBanSet])

  useEffect(() => window.api.onExclusionsRemoved(payload => {
    if (payload.kinds?.length && !payload.kinds.some(kind => kind === 'excludedVersion' || kind === 'bannedManual')) return
    if (payload.versionId) setSessionBannedVersionIds(previous => {
      if (!previous.has(payload.versionId!)) return previous
      const next = new Set(previous); next.delete(payload.versionId!); return next
    })
    else {
      setSessionBannedByModelId(previous => {
        if (!previous.has(payload.modelId)) return previous
        const next = new Map(previous); next.delete(payload.modelId); return next
      })
      setHiddenModelIds(previous => {
        if (!previous.has(payload.modelId)) return previous
        const next = new Set(previous); next.delete(payload.modelId); return next
      })
    }
  }), [])

  const sessionBannedList = useMemo(
    () =>
      sortDeferred([...sessionBannedByModelId.values()], pinFavoriteSet, deferredSort, sortAscending),
    [sessionBannedByModelId, pinFavoriteSet, deferredSort, sortAscending]
  )

  /** Active EA queue (not session-banned / hidden). */
  const activeDeferred = useMemo(
    () =>
      sortDeferred(
        visibleDeferred.filter(
          (d) => !hiddenModelIds.has(d.modelId) && !sessionBannedByModelId.has(d.modelId)
        ),
        pinFavoriteSet,
        deferredSort,
        sortAscending
      ),
    [visibleDeferred, hiddenModelIds, sessionBannedByModelId, pinFavoriteSet, deferredSort, sortAscending]
  )

  /** Harvest rows from disabled / non-matching Browse rules are hidden.
   *  Pause/ban styling is on the card — All includes paused EA rows. */
  const scopedDeferred = useMemo(
    () =>
      activeDeferred.filter((d) =>
        isDeferredVisibleInAwaitingTab(d, watchRules, eaFavoriteIds)
      ),
    [activeDeferred, watchRules, eaFavoriteIds]
  )

  const hiddenByRulesCount = useMemo(
    () =>
      activeDeferred.filter(
        (d) => !isDeferredVisibleInAwaitingTab(d, watchRules, eaFavoriteIds)
      ).length,
    [activeDeferred, watchRules, eaFavoriteIds]
  )

  const itemsForMainCounts = useMemo(() => {
    if (!modelTypeFilter) return scopedDeferred
    const want = modelTypeFilter.toUpperCase()
    return scopedDeferred.filter((d) => resolveDeferredModelType(d).toUpperCase() === want)
  }, [scopedDeferred, modelTypeFilter])

  const sessionPauseSet = useMemo(() => new Set(sessionPauseModelIds), [sessionPauseModelIds])
  const classifyPolicy = useCallback(
    (item: DeferredDownload) => {
      const temporaryAllowed = temporaryAllowedByModelId.has(item.modelId)
      const sessionBanned =
        !temporaryAllowed &&
        isDirectlyBanned(item)
      const bannedByTag =
        !temporaryAllowed &&
        !sessionBanned &&
        !tagSkipAllowIds.has(item.modelId) &&
        itemHasBannedTag(item, bannedTags)
      const pausedByTag =
        !temporaryAllowed &&
        !sessionBanned &&
        !bannedByTag &&
        !tagSkipAllowIds.has(item.modelId) &&
        itemHasPausedTag(item, hiddenTags, bannedTags)
      return { temporaryAllowed, sessionBanned, bannedByTag, pausedByTag }
    },
    [
      temporaryAllowedByModelId,
      isDirectlyBanned,
      tagSkipAllowIds,
      bannedTags,
      hiddenTags
    ]
  )

  // Hide banned / Hide paused act in every view except the ban / pause ones (Session bans, Session pause, Banned
  // by tag, Paused by tag), which list exactly those rows; Ban/pause review applies them itself. The sidebar counts of
  // the other views leave hidden rows out.
  const banPauseExcludedView =
    sideFilter.type === 'sessionBans' || sideFilter.type === 'sessionPause' || kindFilter !== 'all'
  const hiddenByBanPauseToggles = useCallback(
    (item: DeferredDownload) => {
      if (!hideBanned && !hidePaused) return false
      const c = classifyPolicy(item)
      return (hideBanned && (c.sessionBanned || c.bannedByTag)) || (hidePaused && c.pausedByTag)
    },
    [classifyPolicy, hideBanned, hidePaused]
  )
  const countedForMain = useMemo(
    () => itemsForMainCounts.filter((d) => !hiddenByBanPauseToggles(d)),
    [itemsForMainCounts, hiddenByBanPauseToggles]
  )
  const waitCount = useMemo(
    () => countedForMain.filter((d) => canWaitForDeferredUnlock(d)).length,
    [countedForMain]
  )
  // Key / login refusals have their own filter; No unlock date yet does not count them.
  const keyCount = useMemo(
    () => countedForMain.filter((d) => awaitingAccessGroup(d) === 'key').length,
    [countedForMain]
  )
  const buyCount = countedForMain.length - waitCount - keyCount
  const favoriteCount = useMemo(
    () => countedForMain.filter((d) => liveFavoriteSet.has(d.modelId)).length,
    [countedForMain, liveFavoriteSet]
  )
  const sessionNewCount = useMemo(() => {
    if (!sessionNewSnapIds.length) return 0
    const snap = new Set(sessionNewSnapIds)
    return scopedDeferred.filter((d) => snap.has(d.versionId) && !hiddenByBanPauseToggles(d)).length
  }, [scopedDeferred, sessionNewSnapIds, hiddenByBanPauseToggles])

  const bannedByTagCount = useMemo(() => {
    let n = 0
    for (const d of itemsForMainCounts) {
      if (classifyPolicy(d).bannedByTag) n++
    }
    return n
  }, [itemsForMainCounts, classifyPolicy])

  const pausedByTagCount = useMemo(() => {
    let n = 0
    for (const d of itemsForMainCounts) {
      if (classifyPolicy(d).pausedByTag) n++
    }
    return n
  }, [itemsForMainCounts, classifyPolicy])

  /** All sidebar count respects Hide banned / Hide paused (like Missing). */
  const allVisibleCount = countedForMain.length

  /** Ban / pause cards on EA that can be Mark seen (same store as Missing). */
  const canMarkDeferredSeen = useCallback(
    (item: DeferredDownload) => {
      if (temporaryAllowedByModelId.has(item.modelId)) return false
      const c = classifyPolicy(item)
      return (
        c.sessionBanned ||
        c.bannedByTag ||
        c.pausedByTag ||
        sessionPauseSet.has(item.modelId)
      )
    },
    [classifyPolicy, temporaryAllowedByModelId, sessionPauseSet]
  )

  const reviewableItems = useMemo(() => {
    const map = new Map<number, DeferredDownload>()
    for (const d of itemsForMainCounts) {
      if (canMarkDeferredSeen(d)) map.set(d.modelId, d)
    }
    for (const d of sessionBannedList) {
      if (!temporaryAllowedByModelId.has(d.modelId)) map.set(d.modelId, d)
    }
    return [...map.values()]
  }, [
    itemsForMainCounts,
    canMarkDeferredSeen,
    sessionBannedList,
    temporaryAllowedByModelId
  ])
  reviewPoolRef.current = reviewableItems

  const unseenBanCount = useMemo(() => {
    let n = 0
    for (const d of reviewableItems) {
      if (!banSeenByModelId[d.modelId]) n++
    }
    return n
  }, [reviewableItems, banSeenByModelId])

  const seenBanCount = useMemo(() => {
    let n = 0
    for (const d of reviewableItems) {
      if (banSeenByModelId[d.modelId]) n++
    }
    return n
  }, [reviewableItems, banSeenByModelId])

  const reviewableBanCount = unseenBanCount + seenBanCount

  const sessionPausePool = useMemo(
    () =>
      // Same meaning as Missing → Session pause: paused this session, still on EA list.
      activeDeferred.filter((d) => sessionPauseSet.has(d.modelId)),
    [activeDeferred, sessionPauseSet]
  )
  const sessionPauseCount = useMemo(() => {
    if (!modelTypeFilter) return sessionPausePool.length
    const want = modelTypeFilter.toUpperCase()
    return sessionPausePool.filter((d) => resolveDeferredModelType(d).toUpperCase() === want)
      .length
  }, [sessionPausePool, modelTypeFilter])
  /** Also surface live deferred rows that match session ban ids (Browse ban before purge). */
  const sessionBanLive = useMemo(
    () =>
      visibleDeferred.filter(
        (d) =>
          sessionBanSet.has(d.modelId) &&
          !sessionBannedByModelId.has(d.modelId) &&
          !hiddenModelIds.has(d.modelId)
      ),
    [visibleDeferred, sessionBanSet, sessionBannedByModelId, hiddenModelIds]
  )
  const sessionBanCount = useMemo(() => {
    const all = [...sessionBannedList, ...sessionBanLive]
    if (!modelTypeFilter) return all.length
    const want = modelTypeFilter.toUpperCase()
    return all.filter((d) => resolveDeferredModelType(d).toUpperCase() === want).length
  }, [sessionBannedList, sessionBanLive, modelTypeFilter])

  // Model types: global totals from active queue (don't shrink when a type is selected), without hidden rows.
  const typeCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const d of scopedDeferred) {
      if (hiddenByBanPauseToggles(d)) continue
      const mt = resolveDeferredModelType(d)
      map.set(mt, (map.get(mt) ?? 0) + 1)
    }
    // The picked type stays listed (0) when its rows are all hidden, so it can still be clicked off.
    if (modelTypeFilter && ![...map.keys()].some((k) => k.toLowerCase() === modelTypeFilter.toLowerCase())) {
      map.set(modelTypeFilter, 0)
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [scopedDeferred, hiddenByBanPauseToggles, modelTypeFilter])

  const baseModelCounts = useMemo(() => {
    const pool = modelTypeFilter ? itemsForMainCounts : scopedDeferred
    return aggregateBaseModelOptions(
      pool
        .filter((d) => {
          if (sideFilter.type === 'banPauseReview') {
            if (!canMarkDeferredSeen(d)) return false
            if (hideSeen && banSeenByModelId[d.modelId]) return false
            const c = classifyPolicy(d)
            if (hideBanned && (c.sessionBanned || c.bannedByTag)) return false
            if (hidePaused && c.pausedByTag) return false
            return true
          }
          const c = classifyPolicy(d)
          if (sideFilter.type === 'sessionBans') {
            return c.sessionBanned || sessionBanLive.some((x) => x.modelId === d.modelId)
          }
          if (sideFilter.type === 'sessionPause') {
            return c.pausedByTag || sessionPauseSet.has(d.modelId)
          }
          // All / other: Hide banned / Hide paused cards don't advertise base models (not in Banned / Paused by tag).
          return banPauseExcludedView || !hiddenByBanPauseToggles(d)
        })
        .map((d) => deferredBaseModelLabel(d, browseCards, inventoryByVersion))
    ).map((o) => [o.name, o.count] as [string, number])
  }, [
    scopedDeferred,
    itemsForMainCounts,
    modelTypeFilter,
    browseCards,
    inventoryByVersion,
    classifyPolicy,
    hideBanned,
    hidePaused,
    hideSeen,
    banSeenByModelId,
    sideFilter.type,
    canMarkDeferredSeen,
    sessionBanLive,
    sessionPauseSet,
    banPauseExcludedView,
    hiddenByBanPauseToggles
  ])

  useEffect(() => {
    if (sideFilter.type !== 'baseModel') return
    if (!baseModelCounts.some(([name]) => baseModelsMatch(name, sideFilter.name))) {
      setSideFilter({ type: 'all' })
    }
  }, [sideFilter, baseModelCounts])

  const filteredBaseModelCounts = useMemo(() => {
    const q = deferredSidebarSearch.trim().toLowerCase()
    if (!q) return baseModelCounts
    return baseModelCounts.filter(([name]) => name.toLowerCase().includes(q))
  }, [baseModelCounts, deferredSidebarSearch])

  const unlockDayCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const d of scopedDeferred) {
      if (!canWaitForDeferredUnlock(d) || hiddenByBanPauseToggles(d)) continue
      const day = unlockDayKey(d.earlyAccessEndsAt)
      if (!day) continue
      map.set(day, (map.get(day) ?? 0) + 1)
    }
    return map
  }, [scopedDeferred, hiddenByBanPauseToggles])

  const pickUnlockDay = useCallback((day: string) => {
    setUnlockDayFilter((prev) => (prev === day ? null : day))
  }, [])

  const ratingCounts = useMemo(() => {
    const fields = itemsForMainCounts.map((d) =>
      resolveDeferredNsfw(d, browseCards, inventoryByVersion)
    )
    return countModelsByRatingFilter(fields)
  }, [itemsForMainCounts, browseCards, inventoryByVersion])

  // The rows of the current view (side pick, model type, unlock day) before the hide toggles, rating and search.
  const viewRows = useMemo(() => {
    let list: DeferredDownload[]
    if (sideFilter.type === 'sessionBans') {
      const merged = new Map<number, DeferredDownload>()
      for (const d of sessionBannedList) merged.set(d.modelId, d)
      for (const d of sessionBanLive) merged.set(d.modelId, d)
      for (const d of temporaryAllowedByModelId.values()) {
        if (sessionBanSet.has(d.modelId) && !merged.has(d.modelId)) {
          merged.set(d.modelId, d)
        }
      }
      list = sortDeferred([...merged.values()], pinFavoriteSet, deferredSort, sortAscending)
    } else if (sideFilter.type === 'sessionNew') {
      const snap = sessionNewSnapshotRef.current
      list = scopedDeferred.filter((d) => snap.has(d.versionId))
      // Keep holds that were in the snapshot even if refresh dropped them briefly.
      for (const held of temporaryAllowedByModelId.values()) {
        if (snap.has(held.versionId) && !list.some((d) => d.modelId === held.modelId)) {
          list = [...list, held]
        }
      }
    } else if (sideFilter.type === 'sessionPause') {
      const merged = new Map<number, DeferredDownload>()
      for (const d of sessionPausePool) merged.set(d.modelId, d)
      for (const d of temporaryAllowedByModelId.values()) {
        if (!merged.has(d.modelId) && sessionPauseSet.has(d.modelId)) {
          merged.set(d.modelId, d)
        }
      }
      list = [...merged.values()]
    } else if (sideFilter.type === 'banPauseReview') {
      const merged = new Map<number, DeferredDownload>()
      for (const d of scopedDeferred) {
        if (canMarkDeferredSeen(d)) merged.set(d.modelId, d)
      }
      for (const d of sessionBannedList) {
        if (!temporaryAllowedByModelId.has(d.modelId)) merged.set(d.modelId, d)
      }
      for (const d of sessionBanLive) {
        if (!temporaryAllowedByModelId.has(d.modelId)) merged.set(d.modelId, d)
      }
      list = [...merged.values()]
    } else if (sideFilter.type === 'favorites') {
      list = scopedDeferred.filter((d) => liveFavoriteSet.has(d.modelId))
    } else if (sideFilter.type === 'wait') {
      list = scopedDeferred.filter((d) => canWaitForDeferredUnlock(d))
    } else if (sideFilter.type === 'buy') {
      list = scopedDeferred.filter((d) => awaitingAccessGroup(d) === 'buy')
    } else if (sideFilter.type === 'key') {
      list = scopedDeferred.filter((d) => awaitingAccessGroup(d) === 'key')
    } else if (sideFilter.type === 'baseModel') {
      list = scopedDeferred.filter((d) =>
        baseModelsMatch(deferredBaseModelLabel(d, browseCards, inventoryByVersion), sideFilter.name)
      )
    } else if (kindFilter === 'bannedByTag') {
      const merged = new Map<number, DeferredDownload>()
      for (const d of scopedDeferred) {
        const c = classifyPolicy(d)
        if (c.bannedByTag || temporaryHoldKindByModelId.get(d.modelId) === 'bannedByTag') {
          merged.set(d.modelId, d)
        }
      }
      for (const [id, held] of temporaryAllowedByModelId) {
        if (temporaryHoldKindByModelId.get(id) === 'bannedByTag' && !merged.has(id)) {
          merged.set(id, held)
        }
      }
      list = [...merged.values()]
    } else if (kindFilter === 'pausedByTag') {
      const merged = new Map<number, DeferredDownload>()
      for (const d of scopedDeferred) {
        const c = classifyPolicy(d)
        if (c.pausedByTag || temporaryHoldKindByModelId.get(d.modelId) === 'pausedByTag') {
          merged.set(d.modelId, d)
        }
      }
      for (const [id, held] of temporaryAllowedByModelId) {
        if (temporaryHoldKindByModelId.get(id) === 'pausedByTag' && !merged.has(id)) {
          merged.set(id, held)
        }
      }
      list = [...merged.values()]
    } else {
      list = scopedDeferred
      // Keep Allow/Unban holds visible on All until leave (even if refresh dropped them).
      if (temporaryAllowedByModelId.size) {
        const merged = new Map(list.map((d) => [d.modelId, d]))
        for (const [id, held] of temporaryAllowedByModelId) {
          if (!merged.has(id)) merged.set(id, held)
        }
        list = [...merged.values()]
      }
    }

    if (modelTypeFilter) {
      const want = modelTypeFilter.toUpperCase()
      list = list.filter((d) => resolveDeferredModelType(d).toUpperCase() === want)
    }
    if (unlockDayFilter) {
      list = list.filter((d) => unlockDayKey(d.earlyAccessEndsAt) === unlockDayFilter)
    }
    return list
  }, [
    sideFilter,
    kindFilter,
    modelTypeFilter,
    unlockDayFilter,
    scopedDeferred,
    sessionBannedList,
    sessionBanLive,
    sessionBanSet,
    sessionPausePool,
    sessionPauseSet,
    temporaryAllowedByModelId,
    temporaryHoldKindByModelId,
    liveFavoriteSet,
    pinFavoriteSet,
    deferredSort,
    sortAscending,
    browseCards,
    inventoryByVersion,
    classifyPolicy,
    canMarkDeferredSeen
  ])

  // Hide banned / Hide paused are usable (and highlighted) only where the current view, with its other filters
  // (rating, Hide seen; not the search text), has a row they would hide. In Session bans, Session pause, Banned /
  // Paused by tag they never apply.
  const hideTogglePool = useMemo(
    () =>
      viewRows.filter((d) => {
        if (hideSeen && banSeenByModelId[d.modelId] && (sideFilter.type === 'banPauseReview' || canMarkDeferredSeen(d))) {
          return false
        }
        return matchesRatingFilter(resolveDeferredNsfw(d, browseCards, inventoryByVersion), ratingFilter)
      }),
    [viewRows, hideSeen, banSeenByModelId, sideFilter.type, canMarkDeferredSeen, ratingFilter, browseCards, inventoryByVersion]
  )

  const headerToggleAvailability = useMemo(() => {
    const onBanReview = sideFilter.type === 'banPauseReview'
    const plainAll = sideFilter.type === 'all' && !modelTypeFilter
    let banned = 0
    let paused = 0
    if (!banPauseExcludedView) {
      for (const d of hideTogglePool) {
        const c = classifyPolicy(d)
        if (c.sessionBanned || c.bannedByTag) banned++
        else if (c.pausedByTag) paused++
      }
    }
    return {
      hideBanned: banned > 0,
      hidePaused: paused > 0,
      hideSeen: (onBanReview || plainAll) && seenBanCount > 0
    }
  }, [sideFilter.type, modelTypeFilter, banPauseExcludedView, hideTogglePool, classifyPolicy, seenBanCount])

  // An unavailable toggle is switched off in this view, only once the open's allowlist and ban-seen reads have
  // answered (before that availability is not known), and never reported to the stored prefs (they keep the user's
  // own choice). Hide banned / Hide paused are only disabled (shown off) where unavailable and keep the choice, so it
  // is back on the next view; an unavailable toggle has nothing to hide in its view.
  useEffect(() => {
    if (!openDataReady) return
    if (!headerToggleAvailability.hideSeen && hideSeen) setHideSeen(false)
  }, [openDataReady, headerToggleAvailability.hideSeen, hideSeen])

  // A hide toggle that is not available hides nothing (and Hide seen is switched off by an effect a render later),
  // so only an effective toggle counts — otherwise that switch-off sends the window back to page 1.
  const effectiveHideBanned = hideBanned && headerToggleAvailability.hideBanned
  const effectiveHidePaused = hidePaused && headerToggleAvailability.hidePaused
  const effectiveHideSeen = hideSeen && headerToggleAvailability.hideSeen

  const sorted = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase()
    let list = viewRows

    if (sideFilter.type === 'banPauseReview') {
      list = list.filter((d) => {
        // An active search shows its matches even when Hide seen is on (as every other view here).
        if (!q && hideSeen && banSeenByModelId[d.modelId]) return false
        const c = classifyPolicy(d)
        if (effectiveHideBanned && (c.sessionBanned || c.bannedByTag)) return false
        if (effectiveHidePaused && c.pausedByTag) return false
        return true
      })
    }

    // Hide banned / paused: every view but the ban / pause ones (Ban/pause review filters above). Search still
    // shows matches.
    if (!q && !banPauseExcludedView && sideFilter.type !== 'banPauseReview') {
      list = list.filter((d) => !hiddenByBanPauseToggles(d))
    }

    // Hide seen — any view except the Seen filter (like Missing).
    if (!q && hideSeen && sideFilter.type !== 'banPauseReview') {
      list = list.filter((d) => {
        if (!canMarkDeferredSeen(d)) return true
        return !banSeenByModelId[d.modelId]
      })
    }

    if (q) list = list.filter((d) => matchesSearch(d, q, t))

    if (ratingFilter !== 'all') {
      list = list.filter((d) =>
        matchesRatingFilter(resolveDeferredNsfw(d, browseCards, inventoryByVersion), ratingFilter)
      )
    }

    // Freeze first-seen order for this filter view so Allow / Unban / refresh cannot
    // shove a card to the top (sortDeferred would re-rank after onRefresh).
    const filterKey = [
      sideFilter.type === 'baseModel' ? `base:${sideFilter.name}` : sideFilter.type,
      kindFilter,
      modelTypeFilter ?? '',
      unlockDayFilter ?? '',
      ratingFilter,
      deferredSort,
      sortAscending ? 'asc' : 'desc'
    ].join('|')
    if (sessionOrderFilterKeyRef.current !== filterKey) {
      sessionOrderFilterKeyRef.current = filterKey
      sessionOrderRef.current = []
    }
    const order = sessionOrderRef.current
    const byId = new Map(list.map((d) => [d.modelId, d]))
    const seen = new Set(order)
    for (const d of list) {
      if (!seen.has(d.modelId)) {
        order.push(d.modelId)
        seen.add(d.modelId)
      }
    }
    const stable: DeferredDownload[] = []
    for (const id of order) {
      const item = byId.get(id)
      if (item) stable.push(item)
    }
    return stable
  }, [
    viewRows,
    deferredSearch,
    sideFilter,
    kindFilter,
    modelTypeFilter,
    unlockDayFilter,
    effectiveHideBanned,
    effectiveHidePaused,
    hideSeen,
    banPauseExcludedView,
    hiddenByBanPauseToggles,
    banSeenByModelId,
    deferredSort,
    sortAscending,
    ratingFilter,
    browseCards,
    inventoryByVersion,
    classifyPolicy,
    canMarkDeferredSeen,
    t
  ])

  const resultsResetKey = useMemo(
    () =>
      [
        sideFilter.type === 'baseModel' ? `base:${sideFilter.name}` : sideFilter.type,
        kindFilter,
        effectiveHideBanned ? 1 : 0,
        effectiveHidePaused ? 1 : 0,
        effectiveHideSeen ? 1 : 0,
        modelTypeFilter ?? '',
        unlockDayFilter ?? '',
        ratingFilter,
        deferredSort,
        sortAscending ? 'asc' : 'desc',
        deferredSearch.trim().toLowerCase(),
        displayMode,
        resultsPageSize
      ].join('|'),
    [
      sideFilter,
      kindFilter,
      effectiveHideBanned,
      effectiveHidePaused,
      effectiveHideSeen,
      modelTypeFilter,
      unlockDayFilter,
      ratingFilter,
      deferredSort,
      sortAscending,
      deferredSearch,
      displayMode,
      resultsPageSize
    ]
  )
  // Only this window of cards is mounted (and re-rendered by the 30 s tick). Buzz access
  // state lives in buzz-access-store, so a card that is unmounted and mounted again keeps it.
  // The pager page is kept for the session in the store (never stored; Preserve filters off: defaults).
  const resultsWindow = useResultsWindow(sorted, displayMode, resultsPageSize, resultsResetKey, {
    initialPage: view.page,
    onPageChange: (page) => view.setPage(page)
  })
  const visibleItems = resultsWindow.visible
  const { page: resultsPage, consumeUserPageNavigation, hasMoreLazy, expandLazy } = resultsWindow
  const resultsTopRef = useRef<HTMLDivElement>(null)
  const gridSentinelRef = useRef<HTMLDivElement>(null)
  // One card of the grid in the Tab order; arrows / Home / End move between cards.
  const cardGridRef = useRef<HTMLDivElement>(null)
  useCardRoving(cardGridRef)
  const pageScrollReadyRef = useRef(false)

  useEffect(() => {
    if (displayMode !== 'pages') {
      pageScrollReadyRef.current = false
      return
    }
    if (!pageScrollReadyRef.current) {
      pageScrollReadyRef.current = true
      consumeUserPageNavigation()
      return
    }
    // Only when the user clicked the pager — not filter resets / tab keep-alive.
    if (!consumeUserPageNavigation()) return
    scrollResultsAnchorIntoView(resultsTopRef.current)
  }, [resultsPage, displayMode, consumeUserPageNavigation])

  useEffect(() => {
    if (displayMode === 'pages' || !isActive) return
    const el = gridSentinelRef.current
    if (!el || !hasMoreLazy) return
    let scheduled = false
    const scrollRoot = document.querySelector('.content')
    const obs = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting || scheduled) return
        scheduled = true
        requestAnimationFrame(() => {
          scheduled = false
          startTransition(() => expandLazy())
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
    displayMode,
    hasMoreLazy,
    expandLazy,
    visibleItems.length,
    isActive
  ])

  const applySideFilter = useCallback(
    (next: SideFilter) => {
      setSideFilter(next)
      setKindFilter('all')
      if (next.type === 'banPauseReview') {
        const snapshot = new Set<number>()
        for (const d of reviewPoolRef.current) {
          if (!banSeenByModelIdRef.current[d.modelId]) snapshot.add(d.modelId)
        }
        unseenSnapshotRef.current = snapshot
        setHideSeen(true)
        setHideBanned(false)
        setHidePaused(false)
      }
    },
    []
  )

  const applyKindFilter = useCallback((next: KindFilter) => {
    setKindFilter(next)
    setSideFilter({ type: 'all' })
    setUnlockDayFilter(null)
    if (next === 'all') setModelTypeFilter(null)
  }, [])

  // The user's own hide choices are what the stored prefs keep.
  const onHideBannedChange = useCallback(
    (checked: boolean) => {
      setHideBanned(checked)
      view.set({ hideBanned: checked })
      if (checked && kindFilter === 'bannedByTag') setKindFilter('all')
    },
    [kindFilter, view]
  )

  const onHidePausedChange = useCallback(
    (checked: boolean) => {
      setHidePaused(checked)
      view.set({ hidePaused: checked })
      if (checked && kindFilter === 'pausedByTag') setKindFilter('all')
    },
    [kindFilter, view]
  )

  const onHideSeenChange = useCallback(
    (checked: boolean) => {
      setHideSeen(checked)
      view.set({ hideSeen: checked })
    },
    [view]
  )

  const applyModelTypeFilter = useCallback((name: string) => {
    setModelTypeFilter((prev) =>
      prev && prev.toLowerCase() === name.toLowerCase() ? null : name
    )
  }, [])

  const clearSideFilter = useCallback(() => {
    setSideFilter({ type: 'all' })
    setKindFilter('all')
  }, [])

  const sideFilterActive = useCallback(
    (f: SideFilter) => {
      if (f.type !== sideFilter.type) return false
      if (f.type === 'baseModel' && sideFilter.type === 'baseModel') {
        return baseModelsMatch(f.name, sideFilter.name)
      }
      return true
    },
    [sideFilter]
  )

  const openDetails = useCallback(
    (item: DeferredDownload) => {
      onOpenModelDetail?.({
        kind: 'browse',
        modelId: item.modelId,
        versionId: item.versionId,
        name: item.modelName,
        previewUrl: item.previewUrl,
        domain: domain === 'both' ? 'com' : domain,
        fromAwaitingAccess: true
      })
    },
    [onOpenModelDetail, domain]
  )

  const openTagInFolders = useCallback(
    (civitaiTag: string, item?: DeferredDownload) => {
      const trimmed = civitaiTag.trim()
      if (!trimmed) return
      if (fastTagMode) {
        if (item) {
          setQuickAssignTarget({
            item,
            initialTag: trimmed
          })
        }
        return
      }
      onOpenTagFolders?.(trimmed)
    },
    [fastTagMode, onOpenTagFolders]
  )

  const folderTagSuggestions = useMemo(() => {
    const names = new Set<string>()
    for (const rule of tagRules) {
      for (const n of parseTagRuleNames(rule.tagName)) {
        const tName = n.trim()
        if (tName) names.add(tName)
      }
      const sub = rule.subfolderName?.trim()
      if (sub) names.add(sub)
    }
    for (const tag of tagSuggestions) {
      if (tag.trim()) names.add(tag.trim())
    }
    return [...names].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
  }, [tagRules, tagSuggestions])

  const closeQuickAssign = useCallback(() => {
    setQuickAssignTarget(null)
  }, [])

  const assignFolderForDeferred = useCallback(
    (folderTag: string, linkedModelTags: string[]) => {
      if (!onSaveTagRules || !quickAssignTarget) return
      const tagName = folderTag.trim()
      if (!tagName) return
      setAssignBusy(true)
      setTagMessage('')
      void (async () => {
        try {
          let nextRules = tagRules
          if (linkedModelTags.length > 0) {
            nextRules = bindModelTagsToFolderRule(
              tagRules,
              tagName,
              linkedModelTags,
              newId
            )
          } else if (!findRuleForTag(tagName, tagRules)) {
            nextRules = [...tagRules, { id: newId(), tagName, folderPath: '' }]
          }
          if (nextRules !== tagRules) {
            await onSaveTagRules(nextRules)
          }
          setTagMessage(t('modelDetail.assignModelToTagDone', { tag: tagName }))
          setQuickAssignTarget(null)
          await onRefresh()
        } catch (err) {
          setTagMessage(err instanceof Error ? err.message : String(err))
        } finally {
          setAssignBusy(false)
        }
      })()
    },
    [onSaveTagRules, onRefresh, quickAssignTarget, tagRules, t]
  )

  const confirmBan = useCallback(async (item: DeferredDownload, wholeModel = false) => {
    if (!beginBusy(item.modelId)) return
    setContextMenu(null)
    if (!wholeModel && item.versionId > 0) {
      try {
        await window.api.excludeVersion({ modelId: item.modelId, versionId: item.versionId,
          modelName: item.modelName, versionName: item.versionName, baseModel: item.baseModel,
          previewUrl: item.previewUrl, modelType: item.modelType, tags: item.civitaiTags })
        setSessionBannedVersionIds(previous => new Set(previous).add(item.versionId))
        onBrowseModelBanned?.(item.modelId, { name: item.modelName, versionId: item.versionId,
          type: item.modelType, previewUrl: item.previewUrl })
        await onRefresh()
      } catch { /* Failed version ban leaves this card and its siblings unchanged. */ }
      finally { endBusy(item.modelId) }
      return
    }
    setHiddenModelIds((prev) => new Set(prev).add(item.modelId))
    setSessionBannedByModelId((prev) => {
      const next = new Map(prev)
      next.set(item.modelId, item)
      return next
    })
    onBrowseModelBanned?.(item.modelId, {
      name: item.modelName,
      type: item.modelType,
      previewUrl: item.previewUrl
    })
    try {
      await window.api.banModel(item.modelId, item.modelName, {
        modelName: item.modelName,
        versionId: item.versionId,
        previewUrl: item.previewUrl,
        modelType: item.modelType
      })
      await onRefresh()
    } catch {
      setHiddenModelIds((prev) => {
        const next = new Set(prev)
        next.delete(item.modelId)
        return next
      })
      setSessionBannedByModelId((prev) => {
        const next = new Map(prev)
        next.delete(item.modelId)
        return next
      })
    } finally {
      endBusy(item.modelId)
    }
  }, [beginBusy, endBusy, onBrowseModelBanned, onRefresh, setContextMenu])

  const requestBan = useCallback(
    (item: DeferredDownload) => {
      void requestBanScope({ modelId: item.modelId, modelName: item.modelName, versionId: item.versionId,
        versionName: item.versionName, baseModel: item.baseModel
      }, (scope, resolved) => confirmBan({ ...item, versionId: resolved.versionId ?? item.versionId }, scope === 'model'))
    },
    [requestBanScope, confirmBan]
  )

  const holdAllowedUntilLeave = useCallback(
    (item: DeferredDownload, kind: 'pausedByTag' | 'bannedByTag' | 'sessionBan') => {
      setTemporaryAllowedByModelId((prev) => {
        if (prev.get(item.modelId) === item) return prev
        const next = new Map(prev)
        next.set(item.modelId, item)
        return next
      })
      setTemporaryHoldKindByModelId((prev) => {
        if (prev.get(item.modelId) === kind) return prev
        const next = new Map(prev)
        next.set(item.modelId, kind)
        return next
      })
    },
    []
  )

  const unban = useCallback(
    async (item: DeferredDownload) => {
      if (!beginBusy(item.modelId)) return
      setTagMessage('')
      const wholeModel = sessionBannedByModelId.has(item.modelId) || Boolean(bannedModelIds?.has(item.modelId)) ||
        (sessionBanSet.has(item.modelId) && !sessionBannedVersionIds.has(item.versionId) && !bannedVersionIds?.has(item.versionId))
      try {
        const result = wholeModel
          ? await window.api.unbanModel(item.modelId)
          : await window.api.allowVersion({ modelId: item.modelId, versionId: item.versionId })
        if (wholeModel) {
          holdAllowedUntilLeave(item, 'sessionBan')
          setSessionBannedByModelId(previous => { const next = new Map(previous); next.delete(item.modelId); return next })
          setHiddenModelIds(previous => { const next = new Set(previous); next.delete(item.modelId); return next })
        } else setSessionBannedVersionIds(previous => { const next = new Set(previous); next.delete(item.versionId); return next })
        onBrowseModelUnbanned?.(item.modelId, wholeModel ? undefined : item.versionId)
        if (result && typeof result === 'object' && 'queued' in result && result.queued) {
          setTagMessage(t('missingTab.unbanQueued'))
        }
        await onRefresh()
      } catch (err) {
        setTemporaryAllowedByModelId((prev) => {
          const next = new Map(prev)
          next.delete(item.modelId)
          return next
        })
        setTemporaryHoldKindByModelId((prev) => {
          const next = new Map(prev)
          next.delete(item.modelId)
          return next
        })
        setTagMessage(ipcErrorText(t, locale, err))
      } finally {
        endBusy(item.modelId)
      }
    },
    [beginBusy, endBusy, holdAllowedUntilLeave, onBrowseModelUnbanned, onRefresh, t, locale,
      sessionBannedByModelId, sessionBannedVersionIds, bannedModelIds, bannedVersionIds, sessionBanSet]
  )

  // A key / login refusal is never checked automatically; Retry queues this one row again (deferred:retry).
  const retryKeyRow = useCallback(
    async (item: DeferredDownload) => {
      if (!beginBusy(item.modelId)) return
      try {
        await window.api.retryDeferred(item.versionId)
        await (onRefreshDeferredRef.current ?? onRefreshRef.current)()
      } catch {
        /* the row stays; Retry can be pressed again */
      } finally {
        endBusy(item.modelId)
      }
    },
    [beginBusy, endBusy]
  )

  const allowTagSkip = useCallback(
    async (item: DeferredDownload) => {
      if (!beginBusy(item.modelId)) return
      setTagMessage('')
      const holdKind = itemHasBannedTag(item, bannedTags) ? 'bannedByTag' : 'pausedByTag'
      holdAllowedUntilLeave(item, holdKind)
      setTagSkipAllowIds((prev) => {
        if (prev.has(item.modelId)) return prev
        const next = new Set(prev)
        next.add(item.modelId)
        return next
      })
      try {
        const result = await window.api.allowTagSkip(item.modelId, {
          versionId: item.versionId,
          modelName: item.modelName,
          modelType: item.modelType,
          baseModel: item.baseModel,
          previewUrl: item.previewUrl,
          tags: item.civitaiTags,
          sourceDomain: domain === 'both' ? 'com' : domain
        })
        if (result.queued) setTagMessage(t('missingTab.unbanQueued'))
        else setTagMessage(t('deferredTab.allowlistedWaiting'))
        await onRefresh()
      } catch (err) {
        setTemporaryAllowedByModelId((prev) => {
          const next = new Map(prev)
          next.delete(item.modelId)
          return next
        })
        setTemporaryHoldKindByModelId((prev) => {
          const next = new Map(prev)
          next.delete(item.modelId)
          return next
        })
        setTagSkipAllowIds((prev) => {
          const next = new Set(prev)
          next.delete(item.modelId)
          return next
        })
        setTagMessage(err instanceof Error ? err.message : String(err))
      } finally {
        endBusy(item.modelId)
      }
    },
    [bannedTags, beginBusy, endBusy, domain, holdAllowedUntilLeave, onRefresh, t]
  )

  if (!deferred.length && !hiddenModelIds.size && !sessionBannedByModelId.size) {
    return (
      <div className="panel status-tab-panel">
        {listLoading ? (
          <CardGridSkeleton />
        ) : (
          <EmptyState>{t('deferredTab.emptyLead', { max: MAX_AUTO_DEFERRED_ATTEMPTS })}</EmptyState>
        )}
        {banConfirmation}
      </div>
    )
  }

  // Keep chrome (sidebar Session pause/bans) even when All is empty.
  if (
    !scopedDeferred.length &&
    !sessionBannedByModelId.size &&
    !sessionBanLive.length &&
    !temporaryAllowedByModelId.size
  ) {
    return (
      <div className="panel status-tab-panel">
        <EmptyState>
          {hiddenByRulesCount > 0
            ? t('deferredTab.emptyHiddenByRules', { count: hiddenByRulesCount })
            : t('deferredTab.emptyAfterBan')}
        </EmptyState>
        {banConfirmation}
      </div>
    )
  }

  // In Mark-seen mode a card that can be marked shows a visible Mark seen button first (side-leave and S
  // stay); every other card keeps its usual action row.
  const withMarkSeenButton = (modelId: number | null, own: ReactNode): ReactNode =>
    modelId == null ? (
      own
    ) : (
      <>
        <button type="button" className="btn-sm" onClick={() => queueBanSeen(modelId)}>
          {t('deferredTab.markSeen')}
        </button>
        {own}
      </>
    )

  const hideToggle = (
    className: string,
    available: boolean,
    reviewHint: string,
    plainHint: string | undefined,
    checked: boolean,
    onChange: (checked: boolean) => void,
    label: string,
    highlighted: boolean
  ) => (
    <label
      className={`checkbox-field ${className}${highlighted ? ' is-filter-relevant' : ''}${
        !available ? ' is-unavailable' : ''
      }`}
      title={
        !available
          ? t('common.filterToggleEmpty')
          : sideFilter.type === 'banPauseReview'
            ? reviewHint
            : plainHint
      }
    >
      <input
        type="checkbox"
        // An unavailable toggle hides nothing, so it shows off (also before the auto switch-off).
        checked={checked && available}
        disabled={!available}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  )

  // The toolbar on PageToolbar (the existing classes and order) plus the sort direction.
  const toolbar = (
    <div className="gallery-panel-head library-panel-head">
      <PageToolbar
        className="library-results-title-row"
        search={{
          value: search,
          onChange: setSearch,
          placeholder: t('deferredTab.searchPlaceholder'),
          className: 'library-model-search'
        }}
        filters={
          <>
            {hideToggle(
              'missing-hide-banned',
              headerToggleAvailability.hideBanned,
              t('missingTab.hideBannedFilterHint'),
              undefined,
              hideBanned,
              onHideBannedChange,
              t('missingTab.hideBanned'),
              // A usable Hide banned / Hide paused is highlighted in every view (usable = the current view has a
              // row it would hide).
              headerToggleAvailability.hideBanned
            )}
            {hideToggle(
              'missing-hide-paused',
              headerToggleAvailability.hidePaused,
              t('missingTab.hidePausedFilterHint'),
              undefined,
              hidePaused,
              onHidePausedChange,
              t('missingTab.hidePaused'),
              headerToggleAvailability.hidePaused
            )}
            {hideToggle(
              'missing-hide-seen',
              headerToggleAvailability.hideSeen,
              t('missingTab.hideSeenFilterHint'),
              t('deferredTab.hideSeenHint'),
              hideSeen,
              onHideSeenChange,
              t('deferredTab.hideSeen'),
              // Highlighted in Ban/pause review only while usable (a seen row exists), as the others.
              sideFilter.type === 'banPauseReview' && headerToggleAvailability.hideSeen
            )}
          </>
        }
        modes={
          <>
            <button
              type="button"
              className={`btn-sm browse-ban-toggle ${markSeenMode ? 'browse-ban-toggle-on' : 'browse-ban-toggle-off'}`}
              onClick={() => setMarkSeenMode((v) => !v)}
              title={t('deferredTab.markSeenModeTitle')}
              aria-pressed={markSeenMode}
            >
              {markSeenMode ? t('deferredTab.markSeenModeOn') : t('deferredTab.markSeenModeOff')}
            </button>
            {onBanFunctionModeChange && (
              <button
                type="button"
                className={`btn-sm browse-ban-toggle ${banMode ? 'browse-ban-toggle-on' : 'browse-ban-toggle-off'}`}
                onClick={toggleBanMode}
                title={t('browse.banModeTitle')}
                aria-pressed={banMode}
              >
                {banMode ? t('browse.banModeOn') : t('browse.banModeOff')}
              </button>
            )}
          </>
        }
        controls={
          <select
            className={`browse-content-filter${ratingFilter !== 'all' ? ' filtered' : ''}`}
            value={ratingFilter}
            onChange={(e) => setRatingFilter(e.target.value as RatingFilter)}
            title={t('gallery.contentLabel')}
          >
            {RATING_FILTER_OPTIONS.map((opt) => (
              <option
                key={opt}
                value={opt}
                disabled={opt !== 'all' && opt !== ratingFilter && ratingCounts[opt] === 0}
              >
                {t(`gallery.ratingFilter.${opt}`)}
                {opt !== 'all' ? ` (${ratingCounts[opt]})` : ''}
              </option>
            ))}
          </select>
        }
        sort={{
          label: t('listSort.label'),
          className: 'library-sort',
          value: deferredSort,
          options: DEFERRED_SORT_OPTIONS.map((key) => ({
            value: key,
            label:
              key === 'recent'
                ? t('listSort.recentDeferred')
                : key === 'unlock'
                  ? t('listSort.unlock')
                  : key === 'folder'
                    ? t('listSort.folder')
                    : t(`listSort.${key}`)
          })),
          onChange: (value) => setDeferredSort(normalizeDeferredSort(value)),
          ascending: sortAscending,
          onToggleDirection: () => setSortAscending((v) => !v),
          directionLabel: t('listSort.sortDirToggle'),
          directionClassName: 'library-sort-dir'
        }}
        controlsEnd={
          !sidebarExpanded ? (
            <button
              type="button"
              className="tag-sidebar-rail-btn"
              aria-expanded={false}
              title={t('missingTab.expandSidebar')}
              onClick={() => setSidebarExpanded(true)}
            >
              «
            </button>
          ) : null
        }
      />
    </div>
  )

  return (
    <div className="panel status-tab-panel missing-tab-panel">
      {toolbar}
      {markSeenMode ? (
        <p className="muted status-inline-msg deferred-mark-seen-hint">
          {reviewableItems.length > 0
            ? t('deferredTab.markSeenHintOn')
            : t('deferredTab.markSeenHintEmpty')}
        </p>
      ) : null}
      <div className="gallery-layout missing-gallery-layout">
        <div className="gallery-body-row">
          <div className="gallery-main">
            <div className="gallery-panel">
              <div className="gallery-main-scroll missing-main-scroll">
                {hiddenByRulesCount > 0 ? (
                  <p className="muted status-inline-msg">{t('deferredTab.hiddenByRulesHint', { count: hiddenByRulesCount })}</p>
                ) : null}
                <div ref={resultsTopRef} className="results-page-anchor" aria-hidden />
                {listLoading && !deferred.length ? (
                  <CardGridSkeleton />
                ) : !sorted.length ? (
                  <EmptyState>{t('deferredTab.emptyFiltered')}</EmptyState>
                ) : (
                  <div ref={cardGridRef} className="gallery-grid status-card-grid">
                    {visibleItems.map((item) => {
                      const isEarlyAccess = item.failureKind === 'early_access'
                      const canWait = canWaitForDeferredUnlock(item)
                      const keyAccess = awaitingAccessGroup(item) === 'key'
                      const keyPageUrl = keyAccess ? modelPageUrl(domain, item.modelId, item.versionId) : ''
                      const autoRetry = shouldAutoRetryDeferred(item, hasApiKey)
                      const countdown =
                        item.earlyAccessEndsAt && canWait
                          ? formatCountdownTo(item.earlyAccessEndsAt)
                          : null
                      const waitingSoFar = formatWaitDuration(
                        item.deferredAt,
                        new Date().toISOString()
                      )
                      const favorited = liveFavoriteSet.has(item.modelId)
                      const temporaryAllowed = temporaryAllowedByModelId.has(item.modelId)
                      const sessionBanned =
                        !temporaryAllowed &&
                        isDirectlyBanned(item)
                      const bannedTagged =
                        !temporaryAllowed &&
                        !sessionBanned &&
                        !tagSkipAllowIds.has(item.modelId) &&
                        itemHasBannedTag(item, bannedTags)
                      const pausedTagged =
                        !temporaryAllowed &&
                        !sessionBanned &&
                        !bannedTagged &&
                        !tagSkipAllowIds.has(item.modelId) &&
                        itemHasPausedTag(item, hiddenTags, bannedTags)
                      const showUnban = sessionBanned
                      const showAllow = !sessionBanned && (pausedTagged || bannedTagged)
                      const isBanSeen =
                        !temporaryAllowed &&
                        canMarkDeferredSeen(item) &&
                        Boolean(banSeenByModelId[item.modelId])
                      const pendingSeen =
                        !temporaryAllowed &&
                        markSeenMode &&
                        canMarkDeferredSeen(item) &&
                        !banSeenByModelId[item.modelId]
                      const cardTags = expandCivitaiTagNames(item.civitaiTags)
                      const owned = inventoryByVersion.get(item.versionId)
                      // Manual lock wins; otherwise live priority (ignore stale deferred.routingTag).
                      const effectiveRoutingTag = (() => {
                        if (owned?.routingLocked) {
                          const locked = owned.routingTag?.trim() || ''
                          if (locked) return locked
                        }
                        const live = liveFolderRoutingTag(cardTags, tagRules)?.trim()
                        if (live) return live
                        const stored = item.routingTag?.trim() || ''
                        if (stored && !isUnsortedRoutingTag(stored) && findRuleForTag(stored, tagRules)) {
                          return stored
                        }
                        return ''
                      })()
                      const isManualLead = Boolean(owned?.routingLocked && owned.routingTag?.trim())
                      const folderLabel = shortCardFolderLabel(
                        effectiveRoutingTag || null,
                        owned?.baseModel || null,
                        tagRules,
                        loraFolder,
                        checkpointFolder,
                        isManualLead ? { outputFolder: owned?.outputFolder } : undefined
                      )
                      const assignedLeadLabel =
                        (folderLabel || effectiveRoutingTag || '').trim() || null
                      const tagRoleOpts = {
                        routingTag: effectiveRoutingTag,
                        folderLabel,
                        tagRules
                      }
                      const visibleTags = sortTagsByFolderRole(
                        (assignedLeadLabel
                          ? cardTags.filter((tag) => {
                              const role = cardTagFolderRole(tag, tagRoleOpts)
                              if (role === 'final') return false
                              return (
                                tag.trim().toLowerCase() !== assignedLeadLabel.toLowerCase()
                              )
                            })
                          : cardTags
                        ).filter((tag) => !tagVisibility.isHidden(tag)),
                        tagRoleOpts
                      )
                      const shownTags = visibleTags.slice(0, 6)
                      const overflowTags = visibleTags.slice(6)
                      const extraTagCount = overflowTags.length
                      const previewSource = deferredCardPreviewSource(
                        item,
                        inventoryByVersion,
                        browseCards[item.versionId]
                      )
                      const cardThumb = resolveModelCardThumb(
                        previewSource,
                        previewOverrides[item.versionId],
                        browseCards[item.versionId]
                      )
                      const videoAvailability = videoPreviewAvailabilityFor(
                        previewSource,
                        previewOverrides[item.versionId]
                      )
                      const browseCard = browseCards[item.versionId]
                      const nsfwFields = resolveDeferredNsfw(item, browseCards, inventoryByVersion)
                      const ratingInfo = describeNsfwRatingForCard(
                        nsfwFields.nsfw,
                        nsfwFields.nsfwLevel
                      )
                      return (
                        <StatusModelCard
                          key={item.versionId}
                          cardPage="earlyAccess"
                          cardFocus="roving"
                          cardActions={{
                            details: onOpenModelDetail ? () => openDetails(item) : undefined,
                            seen: pendingSeen ? () => queueBanSeen(item.modelId) : undefined
                          }}
                          className={[
                            temporaryAllowed
                              ? 'pending-card-temporary'
                              : sessionBanned || bannedTagged
                                ? 'missing-card-banned-manual'
                                : pausedTagged
                                  ? 'missing-card-paused-tag'
                                  : canWait
                                    ? 'deferred-access-wait'
                                    : keyAccess
                                      ? 'deferred-access-key'
                                      : 'deferred-access-buy',
                            favorited && !temporaryAllowed ? 'is-ea-favorite' : '',
                            isBanSeen ? 'is-ban-seen' : ''
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          dataBanSeenPending={pendingSeen ? item.modelId : undefined}
                          onPointerEnter={
                            pendingSeen ? (e) => armBanSeenOnEnter(item.modelId, e) : undefined
                          }
                          onPointerLeave={
                            pendingSeen
                              ? (e) => tryMarkBanSeenOnSideLeave(item.modelId, e)
                              : undefined
                          }
                          title={item.modelName}
                          badges={
                            <>
                              <RatingBadge rating={ratingInfo} className="gallery-card-rating" />
                              {item.failureKind !== 'early_access' ? (
                                <div className="deferred-kind">
                                  {deferredKindText(t, item.failureKind)}
                                </div>
                              ) : null}
                            </>
                          }
                          onContextMenu={(e) => openContextMenu(e, item)}
                          meta={
                            <ModelCardInfo
                              versionName={item.versionName}
                              versionSource={{
                                modelName: item.modelName,
                                versionName: item.versionName
                              }}
                              baseModel={deferredBaseModelLabel(
                                item,
                                browseCards,
                                inventoryByVersion
                              )}
                              modelType={resolveDeferredModelType(item)}
                              statusChips={
                                temporaryAllowed ? (
                                  <span className="missing-kind-badge">
                                    {t('missingTab.allowedBadge')}
                                  </span>
                                ) : sessionBanned ? (
                                  <span className="missing-kind-badge">
                                    {t('missingTab.kindBannedManual')}
                                  </span>
                                ) : bannedTagged ? (
                                  <span className="missing-kind-badge">
                                    {t('missingTab.kindBannedByTag')}
                                  </span>
                                ) : pausedTagged ? (
                                  <span className="missing-kind-badge">
                                    {t('missingTab.kindPausedByTag')}
                                  </span>
                                ) : null
                              }
                            >
                              <div className="muted status-card-detail">
                                v{item.versionId}
                              </div>
                              {assignedLeadLabel || shownTags.length > 0 || extraTagCount > 0 ? (
                                <div className="tag-row library-card-tags">
                                  {assignedLeadLabel ? (
                                    <button
                                      type="button"
                                      className={`tag-chip library-assign-chip ${
                                        isManualLead
                                          ? 'library-assign-chip-locked'
                                          : 'library-assign-chip-route'
                                      }`}
                                      title={
                                        isManualLead
                                          ? t('gallery.manualFolderHint', {
                                              folder: assignedLeadLabel
                                            })
                                          : t('gallery.folderAssignedTitle', {
                                              folder: assignedLeadLabel
                                            })
                                      }
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        openTagInFolders(
                                          effectiveRoutingTag || assignedLeadLabel,
                                          item
                                        )
                                      }}
                                    >
                                      {assignedLeadLabel}
                                    </button>
                                  ) : null}
                                  {shownTags.map((tag) => {
                                    const role = cardTagFolderRole(tag, tagRoleOpts)
                                    const banned = isPermanentlyBannedModelTag(tag, bannedTags)
                                    const paused = isPausedOnlyModelTag(
                                      tag,
                                      hiddenTags,
                                      bannedTags
                                    )
                                    const roleTitle =
                                      role === 'final'
                                        ? t('gallery.tagRoleFinalHint', { tag })
                                        : role === 'finalAlias'
                                          ? t('gallery.tagRoleFinalAliasHint', { tag })
                                          : role === 'mapped'
                                          ? effectiveRoutingTag
                                            ? t('gallery.tagRoleMappedHint', { tag })
                                            : t('gallery.tagRoleMappedPendingHint', { tag })
                                          : t('gallery.tagRoleUnmappedHint', { tag })
                                    const policyTitle = banned
                                      ? t('gallery.tagBlockedOnCardHint', { tag })
                                      : paused
                                        ? t('gallery.tagPausedOnCardHint', { tag })
                                        : null
                                    return (
                                      <button
                                        key={tag}
                                        type="button"
                                        className={`tag-chip ${cardTagFolderRoleClass(role)}${
                                          banned
                                            ? ' is-blocked-tag'
                                            : paused
                                              ? ' is-paused-tag'
                                              : ''
                                        }`}
                                        title={
                                          policyTitle
                                            ? `${policyTitle} · ${roleTitle}`
                                            : roleTitle
                                        }
                                        onClick={(e) => {
                                          e.stopPropagation()
                                          openTagInFolders(tag, item)
                                        }}
                                      >
                                        {tag}
                                      </button>
                                    )
                                  })}
                                  {extraTagCount > 0 ? (
                                    <MoreTagsChip
                                      tags={overflowTags}
                                      routingTag={effectiveRoutingTag}
                                      folderLabel={folderLabel}
                                      tagRules={tagRules}
                                      bannedTags={bannedTags}
                                      pausedTags={hiddenTags}
                                      onTagClick={(tag) => openTagInFolders(tag, item)}
                                    />
                                  ) : null}
                                </div>
                              ) : null}
                            </ModelCardInfo>
                          }
                          details={
                            <>
                              {isEarlyAccess ? (
                                // The clock / Buzz badge shows this sentence as its tooltip; the thumb is
                                // aria-hidden, so screen readers get it here without a visible line.
                                <span className="deferred-reason-sr">
                                  {canWait
                                    ? t('downloadReason.earlyAccessCanWait')
                                    : t('downloadReason.earlyAccessPaid')}
                                </span>
                              ) : (
                                <div className="deferred-reason">{downloadReasonText(t, item)}</div>
                              )}
                              {!isEarlyAccess && (
                                <div className="muted status-card-detail">
                                  {t('deferredTab.waiting', {
                                    duration: waitingSoFar,
                                    count: item.attemptCount
                                  })}
                                  {!autoRetry ? t('deferredTab.autoRetryPaused') : ''}
                                </div>
                              )}
                              {countdown && (
                                <div className="muted status-card-detail">
                                  {t('deferredTab.unlocksInShort', { countdown })}
                                </div>
                              )}
                              {item.additionalResourceCharge && (
                                <div className="muted status-card-detail">
                                  {t('deferredTab.extraBuzz')}
                                </div>
                              )}
                              {item.freeTrialLimit != null && item.freeTrialLimit > 0 && (
                                <div className="muted status-card-detail">
                                  {t('deferredTab.freeTrial', { count: item.freeTrialLimit })}
                                </div>
                              )}
                            </>
                          }
                          previewUrl={cardThumb.urls[0]}
                          previewUrls={cardThumb.urls}
                          previewUnavailable={cardThumb.unavailable}
                          videoUrl={cardThumb.videoUrl}
                          videoPreviews={browseVideoPreviews}
                          videoAvailability={videoAvailability}
                          videoFetch={previewSource}
                          previewLoading="lazy"
                          onPreviewAllFailed={() => markPreviewBroken(item.versionId)}
                          thumbBadges={
                            isEarlyAccess ? (
                              <span
                                className={`model-badge badge-ea-access badge-ea-icon ${
                                  canWait ? 'badge-early' : 'badge-paid'
                                }`}
                                title={
                                  canWait
                                    ? t('downloadReason.earlyAccessCanWait')
                                    : t('downloadReason.earlyAccessPaid')
                                }
                                aria-label={
                                  canWait
                                    ? t('deferredTab.badgeWait')
                                    : t('deferredTab.badgeBuy')
                                }
                              >
                                {canWait ? (
                                  <svg
                                    className="badge-ea-svg"
                                    viewBox="0 0 16 16"
                                    width="11"
                                    height="11"
                                    aria-hidden
                                  >
                                    <circle
                                      cx="8"
                                      cy="8"
                                      r="6.25"
                                      fill="none"
                                      stroke="currentColor"
                                      strokeWidth="1.4"
                                    />
                                    <path
                                      d="M8 4.75V8l2.35 1.4"
                                      fill="none"
                                      stroke="currentColor"
                                      strokeWidth="1.4"
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                    />
                                  </svg>
                                ) : (
                                  <svg
                                    className="badge-ea-svg"
                                    viewBox="0 0 16 16"
                                    width="11"
                                    height="11"
                                    aria-hidden
                                  >
                                    <path
                                      d="M8 2.5v11M10.6 5.2c0-1.15-1.1-1.85-2.6-1.85S5.4 4.05 5.4 5.15c0 1 .7 1.55 2.35 1.95l.55.15c1.85.5 2.7 1.2 2.7 2.45 0 1.35-1.2 2.2-2.95 2.2S5.2 10.9 5.2 9.55"
                                      fill="none"
                                      stroke="currentColor"
                                      strokeWidth="1.4"
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                    />
                                  </svg>
                                )}
                              </span>
                            ) : null
                          }
                          titleActions={
                            <>
                              {onToggleEaFavorite ? (
                                <CardFavoriteButton
                                  on={favorited}
                                  title={
                                    favorited
                                      ? t('deferredTab.favoriteOnHint')
                                      : t('deferredTab.favoriteOffHint')
                                  }
                                  onClick={() => onToggleEaFavorite(item.modelId)}
                                />
                              ) : null}
                              <CardDetailButton
                                title={t('gallery.modelDetails')}
                                onClick={() => openDetails(item)}
                              />
                              <CardWebButton
                                title={t('gallery.openOnCivitai')}
                                onClick={() =>
                                  void window.api.openExternal(
                                    modelPageUrl(domain, item.modelId, item.versionId)
                                  )
                                }
                              />
                              {banMode && !sessionBanned && !temporaryAllowed && (
                                <CardBanButton
                                  className="electron-no-drag"
                                  disabled={isBusy(item.modelId)}
                                  title={t('deferredTab.banHint')}
                                  onClick={() => requestBan(item)}
                                />
                              )}
                            </>
                          }
                          actions={withMarkSeenButton(
                            pendingSeen ? item.modelId : null,
                            temporaryAllowed ? null : showUnban || showAllow ? (
                              <>
                                {showUnban ? (
                                  <button
                                    type="button"
                                    className="btn-sm"
                                    disabled={isBusy(item.modelId)}
                                    onClick={() => void unban(item)}
                                    title={t('missingTab.unbanHint')}
                                  >
                                    {t('missingTab.unban')}
                                  </button>
                                ) : null}
                                {showAllow ? (
                                  <button
                                    type="button"
                                    className="btn-sm"
                                    disabled={isBusy(item.modelId)}
                                    onClick={() => void allowTagSkip(item)}
                                    title={t('missingTab.allowTagSkipHint')}
                                  >
                                    {t('missingTab.allow')}
                                  </button>
                                ) : null}
                              </>
                            ) : isEarlyAccess ? (
                              // The single-item access action; this tab has no bulk variant.
                              <BuzzAccessActions
                                request={{
                                  modelId: item.modelId,
                                  versionId: item.versionId,
                                  sourceDomain: domain === 'both' ? undefined : domain,
                                  modelName: item.modelName,
                                  versionName: item.versionName,
                                  previewUrl: item.previewUrl,
                                  routingTag: item.routingTag || undefined,
                                  modelType: item.modelType || undefined,
                                  baseModel: item.baseModel || undefined,
                                  civitaiTags: item.civitaiTags
                                }}
                                pageUrl={modelPageUrl(domain, item.modelId, item.versionId)}
                                earlyAccessEndsAt={canWait ? item.earlyAccessEndsAt : undefined}
                                civitaiUser={civitaiUsername}
                                onOpenSettings={onOpenSettings}
                                variant="card"
                              />
                            ) : keyAccess ? (
                              // The user checks the page on Civitai, then presses Retry (no automatic check).
                              <div className="deferred-key-actions">
                                <button
                                  type="button"
                                  className="deferred-key-link"
                                  title={t('deferredTab.keyLinkHint')}
                                  onClick={() => void window.api.openExternal(keyPageUrl)}
                                >
                                  {keyPageUrl.replace(/^https?:\/\//, '')}
                                </button>
                                <button
                                  type="button"
                                  className="btn-sm primary"
                                  disabled={isBusy(item.modelId)}
                                  title={t('deferredTab.keyRetryHint')}
                                  onClick={() => void retryKeyRow(item)}
                                >
                                  {t('deferredTab.keyRetry')}
                                </button>
                              </div>
                            ) : null
                          )}
                        />
                      )
                    })}
                  </div>
                )}
                <ResultsPager
                  mode={displayMode}
                  page={resultsWindow.page}
                  totalPages={resultsWindow.totalPages}
                  totalItems={resultsWindow.totalItems}
                  pageSize={resultsPageSize}
                  shownCount={visibleItems.length}
                  hasMoreLazy={resultsWindow.hasMoreLazy}
                  onPrev={resultsWindow.prevPage}
                  onNext={resultsWindow.nextPage}
                  onExpandLazy={resultsWindow.expandLazy}
                />
                {displayMode !== 'pages' && resultsWindow.hasMoreLazy ? (
                  <div ref={gridSentinelRef} className="browse-load-sentinel" />
                ) : null}
                {tagMessage ? <p className="muted status-inline-msg">{tagMessage}</p> : null}
              </div>
            </div>
          </div>

          {sidebarExpanded ? (
            <aside className="tag-sidebar">
              <div className="tag-sidebar-head">
                <div className="tag-sidebar-head-row">
                  <h3>{t('deferredTab.sidebarTitle')}</h3>
                  <button
                    type="button"
                    className="tag-sidebar-toggle"
                    aria-expanded
                    title={t('missingTab.collapseSidebar')}
                    onClick={() => setSidebarExpanded(false)}
                  >
                    »
                  </button>
                </div>
                <input
                  type="search"
                  className="sidebar-tag-search"
                  placeholder={t('gallery.sidebarBaseModelSearchPlaceholder')}
                  value={sidebarSearch}
                  onChange={(e) => setSidebarSearch(e.target.value)}
                  aria-label={t('gallery.sidebarBaseModelSearchPlaceholder')}
                />
              </div>
              <div className="tag-sidebar-scroll">
                <button
                  type="button"
                  className={`sidebar-tag ${
                    sideFilterActive({ type: 'all' }) &&
                    kindFilter === 'all' &&
                    !modelTypeFilter
                      ? 'active'
                      : ''
                  }`}
                  onClick={() => {
                    applySideFilter({ type: 'all' })
                    setKindFilter('all')
                    setModelTypeFilter(null)
                  }}
                >
                  <span className="tag-name">{t('missingTab.sidebarAll')}</span>
                  <span className="muted tag-count-inline">{allVisibleCount}</span>
                </button>
                {(sessionNewCount > 0 || sideFilter.type === 'sessionNew') && (
                  <button
                    type="button"
                    className={`sidebar-tag ${
                      sideFilterActive({ type: 'sessionNew' }) ? 'active' : ''
                    }`}
                    onClick={() => applySideFilter({ type: 'sessionNew' })}
                    title={t('deferredTab.filterSessionNewHint')}
                  >
                    <span className="tag-name">{t('deferredTab.filterSessionNew')}</span>
                    <span className="muted tag-count-inline">{sessionNewCount}</span>
                  </button>
                )}
                <button
                  type="button"
                  className={`sidebar-tag ${sideFilterActive({ type: 'wait' }) ? 'active' : ''}`}
                  onClick={() => applySideFilter({ type: 'wait' })}
                >
                  <span className="tag-name">{t('deferredTab.filterWait')}</span>
                  <span className="muted tag-count-inline">{waitCount}</span>
                </button>
                <button
                  type="button"
                  className={`sidebar-tag ${sideFilterActive({ type: 'buy' }) ? 'active' : ''}`}
                  onClick={() => applySideFilter({ type: 'buy' })}
                >
                  <span className="tag-name">{t('deferredTab.filterBuy')}</span>
                  <span className="muted tag-count-inline">{buyCount}</span>
                </button>
                {keyCount > 0 || sideFilter.type === 'key' ? (
                  <button
                    type="button"
                    className={`sidebar-tag ${sideFilterActive({ type: 'key' }) ? 'active' : ''}`}
                    onClick={() => applySideFilter({ type: 'key' })}
                    title={t('deferredTab.filterKeyHint')}
                  >
                    <span className="tag-name">{t('deferredTab.filterKey')}</span>
                    <span className="muted tag-count-inline">{keyCount}</span>
                  </button>
                ) : null}
                {favoriteCount > 0 || sideFilter.type === 'favorites' ? (
                  <button
                    type="button"
                    className={`sidebar-tag ${
                      sideFilterActive({ type: 'favorites' }) ? 'active' : ''
                    }`}
                    onClick={() => applySideFilter({ type: 'favorites' })}
                  >
                    <span className="tag-name">{t('deferredTab.filterFavorites')}</span>
                    <span className="muted tag-count-inline">{favoriteCount}</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  className={`sidebar-tag ${
                    sideFilterActive({ type: 'banPauseReview' }) ? 'active' : ''
                  }`}
                  onClick={() => applySideFilter({ type: 'banPauseReview' })}
                  title={t('missingTab.banPauseReviewHint')}
                >
                  <span className="tag-name">{t('missingTab.banPauseReview')}</span>
                  <span className="muted tag-count-inline">{reviewableBanCount}</span>
                </button>
                <button
                  type="button"
                  className={`sidebar-tag ${
                    sideFilterActive({ type: 'sessionBans' }) ? 'active' : ''
                  }`}
                  onClick={() => applySideFilter({ type: 'sessionBans' })}
                >
                  <span className="tag-name">{t('missingTab.sessionBans')}</span>
                  <span className="muted tag-count-inline">{sessionBanCount}</span>
                </button>
                <button
                  type="button"
                  className={`sidebar-tag ${
                    sideFilterActive({ type: 'sessionPause' }) ? 'active' : ''
                  }`}
                  onClick={() => applySideFilter({ type: 'sessionPause' })}
                >
                  <span className="tag-name">{t('missingTab.sessionPause')}</span>
                  <span className="muted tag-count-inline">{sessionPauseCount}</span>
                </button>
                <button
                  type="button"
                  className={`sidebar-tag ${
                    kindFilter === 'bannedByTag' && sideFilter.type === 'all' ? 'active' : ''
                  }`}
                  onClick={() => applyKindFilter('bannedByTag')}
                >
                  <span className="tag-name">{t('missingTab.filterBannedByTag')}</span>
                  <span className="muted tag-count-inline">{bannedByTagCount}</span>
                </button>
                <button
                  type="button"
                  className={`sidebar-tag ${
                    kindFilter === 'pausedByTag' && sideFilter.type === 'all' ? 'active' : ''
                  }`}
                  onClick={() => applyKindFilter('pausedByTag')}
                >
                  <span className="tag-name">{t('missingTab.filterPausedByTag')}</span>
                  <span className="muted tag-count-inline">{pausedByTagCount}</span>
                </button>

                {typeCounts.length > 0 ? (
                  <>
                    <h4 className="sidebar-section-title">{t('missingTab.sidebarTypes')}</h4>
                    {typeCounts.map(([name, count]) => (
                      <button
                        key={name}
                        type="button"
                        className={`sidebar-tag ${
                          modelTypeFilter &&
                          modelTypeFilter.toLowerCase() === name.toLowerCase()
                            ? 'active'
                            : ''
                        }`}
                        onClick={() => applyModelTypeFilter(name)}
                      >
                        <span className="tag-name">{name}</span>
                        <span className="muted tag-count-inline">{count}</span>
                      </button>
                    ))}
                  </>
                ) : null}

                {unlockDayCounts.size > 0 || unlockDayFilter ? (
                  <>
                    <h4 className="sidebar-section-title">{t('deferredTab.unlockCalendar')}</h4>
                    <p className="muted sidebar-hint sidebar-hint-compact">
                      {t('deferredTab.unlockCalendarHint')}
                    </p>
                    <SidebarDownloadCalendar
                      from={unlockDayFilter}
                      to={unlockDayFilter}
                      daysWithCounts={unlockDayCounts}
                      onPickDay={pickUnlockDay}
                      rangeHintKey="deferredTab.unlockCalendarRangeHint"
                    />
                  </>
                ) : null}

                {filteredBaseModelCounts.length > 0 ? (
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
                      <span className="sidebar-section-toggle-label">
                        {t('gallery.baseModels')}
                      </span>
                    </button>
                    {sectionOpen.baseModels &&
                      filteredBaseModelCounts.slice(0, 48).map(([name, count]) => (
                        <button
                          key={name}
                          type="button"
                          className={`sidebar-tag ${
                            sideFilterActive({ type: 'baseModel', name }) ? 'active' : ''
                          }`}
                          onClick={() => {
                            if (sideFilterActive({ type: 'baseModel', name })) {
                              clearSideFilter()
                            } else {
                              applySideFilter({ type: 'baseModel', name: baseModelLabel(name) })
                            }
                          }}
                        >
                          <span className="tag-name">{name}</span>
                          <span className="muted tag-count-inline">{count}</span>
                        </button>
                      ))}
                  </div>
                ) : null}
              </div>
            </aside>
          ) : null}
        </div>
      </div>

      {contextMenu && (
        <ContextMenuPortal
          open
          x={contextMenu.x}
          y={contextMenu.y}
          menuRef={contextMenuRef}
          onClose={() => setContextMenu(null)}
        >
          <div className="context-menu-title">{modelNameText(contextMenu.item.modelName, t)}</div>
          <button
            {...contextMenuButtonProps(() => {
              void window.api.openExternal(
                modelPageUrl(domain, contextMenu.item.modelId, contextMenu.item.versionId)
              )
            }, () => setContextMenu(null))}
          >
            {t('gallery.openOnCivitai')}
          </button>
          {onOpenModelDetail && (
            <button
              {...contextMenuButtonProps(() => {
                onOpenModelDetail({
                  kind: 'browse',
                  modelId: contextMenu.item.modelId,
                  versionId: contextMenu.item.versionId,
                  name: contextMenu.item.modelName,
                  previewUrl: contextMenu.item.previewUrl,
                  domain: domain === 'both' ? 'com' : domain,
                  fromAwaitingAccess: true
                })
              }, () => setContextMenu(null))}
            >
              {t('gallery.modelDetails')}
            </button>
          )}
          {onToggleEaFavorite && (
            <button
              {...contextMenuButtonProps(() => {
                onToggleEaFavorite(contextMenu.item.modelId)
              }, () => setContextMenu(null))}
            >
              {liveFavoriteSet.has(contextMenu.item.modelId)
                ? t('deferredTab.favoriteRemove')
                : t('deferredTab.favoriteAdd')}
            </button>
          )}
          <div className="context-menu-divider" />
          {!temporaryAllowedByModelId.has(contextMenu.item.modelId) &&
            canMarkDeferredSeen(contextMenu.item) &&
            (banSeenByModelId[contextMenu.item.modelId] ? (
              <button
                {...contextMenuButtonProps(() => {
                  void clearBanSeenMark(contextMenu.item.modelId)
                }, () => setContextMenu(null))}
              >
                {t('deferredTab.unmarkSeen')}
              </button>
            ) : (
              <button
                {...contextMenuButtonProps(() => {
                  queueBanSeen(contextMenu.item.modelId, { force: true })
                }, () => setContextMenu(null))}
              >
                {t('deferredTab.markSeen')}
              </button>
            ))}
          {!temporaryAllowedByModelId.has(contextMenu.item.modelId) &&
            isDirectlyBanned(contextMenu.item) && (
              <button
                {...contextMenuButtonProps(() => {
                  void unban(contextMenu.item)
                }, () => setContextMenu(null))}
              >
                {t('missingTab.unban')}
              </button>
            )}
          {!temporaryAllowedByModelId.has(contextMenu.item.modelId) &&
            !isDirectlyBanned(contextMenu.item) &&
            !tagSkipAllowIds.has(contextMenu.item.modelId) &&
            itemHasPausedTag(contextMenu.item, hiddenTags, bannedTags) && (
              <button
                {...contextMenuButtonProps(() => {
                  void allowTagSkip(contextMenu.item)
                }, () => setContextMenu(null))}
              >
                {t('missingTab.allow')}
              </button>
            )}
          {!temporaryAllowedByModelId.has(contextMenu.item.modelId) &&
            !isDirectlyBanned(contextMenu.item) && (
              <BanMenuRow target={{ modelId: contextMenu.item.modelId, modelName: contextMenu.item.modelName,
                versionId: contextMenu.item.versionId, baseModel: contextMenu.item.baseModel }}
                onDefault={() => requestBan(contextMenu.item)}
                onClose={() => setContextMenu(null)}
                onSelect={(scope, resolved) => confirmBan({ ...contextMenu.item,
                  versionId: resolved.versionId ?? contextMenu.item.versionId }, scope === 'model')} />
            )}
          <button className="context-menu-danger" {...contextMenuButtonProps(() => requestForget({
            modelId: contextMenu.item.modelId, versionId: contextMenu.item.versionId || undefined, modelName: contextMenu.item.modelName
          }), () => setContextMenu(null))}>{t('modelActions.forget')}</button>
        </ContextMenuPortal>
      )}

      {forgetConfirmation}
      {banConfirmation}

      {quickAssignTarget && onSaveTagRules ? (
        <AssignModelToTagModal
          key={`${quickAssignTarget.item.versionId}:${quickAssignTarget.initialTag ?? ''}`}
          modelName={quickAssignTarget.item.modelName}
          modelTags={expandCivitaiTagNames(quickAssignTarget.item.civitaiTags)}
          suggestions={folderTagSuggestions}
          initialQuery={quickAssignTarget.initialTag}
          initialScope="rules"
          disabled={assignBusy}
          busy={assignBusy}
          onClose={closeQuickAssign}
          onConfirm={(tag, linkedModelTags) =>
            assignFolderForDeferred(tag, linkedModelTags)
          }
        />
      ) : null}
      <FloatingMarkSeenToggle
        active={markSeenMode}
        label={t('deferredTab.markSeenModeOn')}
        title={t('deferredTab.markSeenModeTitle')}
        onTurnOff={() => setMarkSeenMode(false)}
      />
    </div>
  )
}
