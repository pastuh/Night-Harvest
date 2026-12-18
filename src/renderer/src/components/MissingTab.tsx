import { useForgetModel, useOnModelForgotten } from '../hooks/useForgetModel'
import { matchesSelection } from '../../../shared/model-actions'
import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, startTransition } from 'react'
import type { MouseEvent } from 'react'
import type {
  ExclusionKind,
  ExclusionReviewItem,
  InventoryRecord,
  MissingModelStatus,
  TagFolderRule
} from '../../../shared/types'
import {
  normalizeResultsDisplayMode,
  normalizeResultsPageSize,
  type ResultsDisplayMode,
  type ResultsPageSize
} from '../../../shared/results-display'
import { useI18n, type TranslateFn } from '../i18n/context'
import { ipcErrorText } from '../utils/ipc-error'
import { modelNameText } from '../utils/civitai-labels'
import { useResultsWindow } from '../hooks/useResultsWindow'
import { useBusyIds } from '../hooks/useBusyIds'
import { useQueueRoutingTags } from '../hooks/useDownloadQueue'
import { scrollResultsAnchorIntoView } from '../utils/scroll-results'
import {
  DEFAULT_MISSING_VIEW_PREFS,
  MISSING_SORT_OPTIONS,
  normalizeMissingSort,
  type MissingSort
} from '../view-prefs'
import { usePageView } from '../hooks/usePageView'
import { useCardContextMenu } from '../hooks/useCardContextMenu'
import { useMarkSeen } from '../hooks/useMarkSeen'
import { resetPageView } from '../utils/page-view-store'
import { PageToolbar } from './page/PageToolbar'
import { useCardRoving } from './card/useCardRoving'
import { compareOptionalCount } from '../list-sort'
import { StatusModelCard } from './StatusModelCard'
import { ModelCardInfo } from './ModelCardInfo'
import { ResultsPager } from './ResultsPager'
import { SidebarDownloadCalendar } from './SidebarDownloadCalendar'
import type { ModelDetailTarget } from './ModelDetailPage'
import { FloatingMarkSeenToggle } from './FloatingMarkSeenToggle'
import { ContextMenuPortal, contextMenuButtonProps } from '../utils/context-menu'
import { useModelCardPreviewOverrides, modelCardPreviewTrackKey } from '../hooks/useModelCardPreviewOverrides'
import { usePreviewViewportPriority } from '../hooks/usePreviewViewportPriority'
import {
  exclusionCardPreviewSource,
  resolveModelCardThumb,
  videoPreviewAvailabilityFor
} from '../utils/model-card-preview'
import { itemDayKey, localDayKey, shiftDayKey } from '../utils/local-day'
import { describeNsfwRatingForCard } from '../../../shared/nsfw-rating'
import { idMatchesListSearch, normalizeListSearch, textMatchesListSearch } from '../../../shared/list-search'
import {
  countModelsByRatingFilter,
  matchesRatingFilter,
  RATING_FILTER_OPTIONS,
  type RatingFilter
} from '../../../shared/rating-filter'
import {
  aggregateBaseModelOptions,
  baseModelLabel,
  baseModelsMatch
} from '../../../shared/base-model-label'
import {
  expandCivitaiTagNames,
  isPermanentlyBannedModelTag,
  isPausedOnlyModelTag,
  bindModelTagsToFolderRule,
  findRuleForTag,
  parseTagRuleNames,
  isUnsortedRoutingTag
} from '../../../shared/tag-routing'
import {
  cardTagFolderRole,
  cardTagFolderRoleClass,
  shortCardFolderLabel,
  sortTagsByFolderRole
} from './gallery-card-utils'
import { MoreTagsChip } from './MoreTagsChip'
import { forgottenPreviewPath, forgottenTitle, forgottenVersionLabel } from '../utils/forgotten-selection'
import { planRatingRead, settleRatingRead } from '../utils/missing-rating-reads'
import { useTagVisibility } from '../tag-visibility'
import { AssignModelToTagModal } from './AssignModelToTagModal'
import { CardGridSkeleton } from './ui/CardGridSkeleton'
import { EmptyState } from './ui/EmptyState'
import { RatingBadge } from './card/RatingBadge'
import { CardBanButton, CardDetailButton, CardWebButton } from './card/CardTitleActions'

type KindFilter = 'all' | ExclusionKind
type SortMode = MissingSort

/** Status / date / tag modes — mutually exclusive with each other (not with model type). */
type SideFilter =
  | { type: 'all' }
  | { type: 'banPauseReview' }
  | { type: 'sessionBanPause' }
  | { type: 'byDate'; day: string }
  | { type: 'byDateRange'; from: string; to: string }
  | { type: 'blockedTag'; tag: string }

interface Props {
  items: ExclusionReviewItem[]
  /** The first read of this list after startup has not answered yet (skeleton instead of an empty list). */
  listLoading?: boolean
  inventory?: InventoryRecord[]
  /** Browse pause / exclude tags */
  hiddenTags?: string[]
  /** Permanent ban-by-tag */
  bannedTags?: string[]
  /** Tag Folders rules — same chip role borders as Library. */
  tagRules?: TagFolderRule[]
  loraFolder?: string
  checkpointFolder?: string
  /** App session start (ms) — for session sidebar filters. */
  sessionStartedAt?: number
  /** Model IDs banned / tag-skipped during this app session (authoritative). */
  sessionBanModelIds?: number[]
  resultsDisplayMode?: ResultsDisplayMode
  resultsPageSize?: ResultsPageSize
  /** Preserve filters: on = the view comes back from the page view store; off = the page opens with its defaults. */
  preserveView?: boolean
  onRefresh: () => Promise<void>
  isActive?: boolean
  /**
   * Missing is the open tab, also under the model detail page or Tag Folders opened from it (isActive is false
   * there). Only opening and leaving the tab reset the view; Back from those returns to the same view. Default isActive.
   */
  isOpen?: boolean
  onOpenModelDetail?: (target: ModelDetailTarget) => void
  /** Open Tag Folders for a Civitai tag (same behavior as Browse / Library). */
  onOpenTagFolders?: (tag: string) => void
  /** Apply this Missing sidebar filter once when provided (e.g. from Browse Paused/Banned). */
  jumpSideFilter?: { type: 'sessionBanPause' } | null
  onJumpSideFilterConsumed?: () => void
  browseVideoPreviews?: boolean
  fastTagMode?: boolean
  onFastTagModeChange?: (enabled: boolean) => void
  tagSuggestions?: string[]
  onSaveTagRules?: (rules: TagFolderRule[]) => Promise<void>
}

function newId(): string {
  return crypto.randomUUID()
}

function canFastTagAllow(kind: ExclusionKind): boolean {
  return (
    kind === 'bannedManual' ||
    kind === 'bannedByTag' ||
    kind === 'pausedByTag' ||
    kind === 'excludedVersion'
  )
}

function exclusionItemKey(item: ExclusionReviewItem): string {
  return `${item.kind}:${item.modelId}:${item.versionId ?? 0}`
}

/** Normalize Civitai / inventory model types for Missing sidebar (same labels as Updates). */
function resolveExclusionModelType(
  item: ExclusionReviewItem,
  owned?: InventoryRecord
): string {
  const raw = (item.modelType || owned?.modelType || '').trim()
  const upper = raw.toUpperCase()
  if (upper === 'LORA' || upper === 'LORAS') return 'LoRA'
  if (upper === 'CHECKPOINT' || upper === 'CHECKPOINTS') return 'Checkpoint'
  if (upper === 'TEXTUALINVERSION' || upper === 'TEXTUAL INVERSION') return 'TextualInversion'
  if (upper === 'VAE') return 'VAE'
  if (upper === 'TEXENCODER' || upper === 'TEXTENCODER' || upper === 'TEXT ENCODER') {
    return 'Text Encoder'
  }
  if (raw) return raw

  const folder = (owned?.outputFolder || '').replace(/\\/g, '/').toLowerCase()
  if (folder.includes('/checkpoint')) return 'Checkpoint'
  if (folder.includes('/vae')) return 'VAE'
  if (folder.includes('/embedding') || folder.includes('/textual')) return 'TextualInversion'
  if (folder.includes('/textencoder') || folder.includes('/text-encoder') || folder.includes('/clip')) {
    return 'Text Encoder'
  }
  if (folder.includes('/lora')) return 'LoRA'
  // Match Updates: unknown / stub exclusions still land under LoRA so the sidebar stays useful.
  return 'LoRA'
}

function formatWhen(iso: string): string {
  try {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return iso
    return d.toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })
  } catch {
    return iso
  }
}

function isBannedKind(kind: ExclusionKind): boolean {
  return (
    kind === 'bannedManual' ||
    kind === 'bannedByTag' ||
    kind === 'pausedByTag' ||
    kind === 'excludedVersion'
  )
}

function isTagSkipKind(kind: ExclusionKind): boolean {
  return kind === 'bannedByTag' || kind === 'pausedByTag'
}

function isManualOrTagBanKind(kind: ExclusionKind): boolean {
  return kind === 'bannedManual' || kind === 'bannedByTag' || kind === 'excludedVersion'
}

/** Ban + pause stubs on Missing can be marked seen / hidden via Hide seen. */
function canMarkExclusionSeen(kind: ExclusionKind): boolean {
  return (
    kind === 'bannedManual' ||
    kind === 'bannedByTag' ||
    kind === 'pausedByTag' ||
    kind === 'excludedVersion'
  )
}

/** Token search — "blue fox" matches "Blue Fox 2 Sketch". */
function exclusionItemMatchesSearch(m: ExclusionReviewItem, query: string, t: TranslateFn): boolean {
  const q = normalizeListSearch(query)
  if (!q) return true
  if (idMatchesListSearch(q, m.modelId, m.versionId)) return true
  const haystack = [
    m.modelName,
    modelNameText(m.modelName, t),
    m.versionName ?? '',
    m.author ?? '',
    m.baseModel ?? '',
    m.modelType ?? '',
    m.blockedTag ?? '',
    ...(m.tags ?? [])
  ]
    .join(' ')
    .toLowerCase()
  return textMatchesListSearch(haystack, q)
}

export const MissingTab = memo(function MissingTab({
  items,
  listLoading = false,
  inventory = [],
  hiddenTags = [],
  bannedTags = [],
  tagRules = [],
  loraFolder = '',
  checkpointFolder = '',
  sessionStartedAt,
  sessionBanModelIds = [],
  resultsDisplayMode: resultsDisplayModeProp = 'autoAdvance',
  resultsPageSize: resultsPageSizeProp = 100,
  preserveView = false,
  onRefresh,
  isActive = false,
  isOpen: isOpenProp,
  onOpenModelDetail,
  onOpenTagFolders,
  jumpSideFilter = null,
  onJumpSideFilterConsumed,
  browseVideoPreviews = false,
  fastTagMode = false,
  onFastTagModeChange,
  tagSuggestions = [],
  onSaveTagRules
}: Props) {
  const { t, locale } = useI18n()
  const tagVisibility = useTagVisibility()
  const { requestForget, confirmation: forgetConfirmation } = useForgetModel()
  useOnModelForgotten(selection => {
    setTemporaryAllowedByKey(prev => new Map([...prev].filter(([, row]) => !matchesSelection(selection, row.modelId, row.versionId))))
  })
  const resultsPageSize = normalizeResultsPageSize(resultsPageSizeProp)
  const normalizedDisplayMode = normalizeResultsDisplayMode(resultsDisplayModeProp)
  const displayMode = normalizedDisplayMode === 'autoAdvance' ? 'lazy' : normalizedDisplayMode
  // The view lives in the page view store entry `missing` (as on Updates). Preserve filters
  // off: the page opens with its defaults (reset before the first read and at unmount; nobody follows the entry then:
  // App only while Preserve filters is on). The page keeps its view in local state (read once here) and reports it with
  // `set`, so a change renders this page once.
  const preserveViewRef = useRef(preserveView)
  preserveViewRef.current = preserveView
  useState(() => {
    if (!preserveView) resetPageView('missing')
  })
  const view = usePageView('missing', { live: false })
  const stored = view.prefs
  /** Forget still removes immediately; Allow/Unban stay until leaving the tab. */
  const [optimisticRemovedKeys, setOptimisticRemovedKeys] = useState(() => new Set<string>())
  /** Allowed/unbanned cards kept in-grid until Missing tab is left (no jump). */
  const [temporaryAllowedByKey, setTemporaryAllowedByKey] = useState(
    () => new Map<string, ExclusionReviewItem>()
  )
  /** Optimistic Acknowledge marks; Hide seen can hide these before the IPC list arrives. */
  const [sessionDimmedKeys, setSessionDimmedKeys] = useState(() => new Set<string>())
  /** Folder assigned via Fast tag / context menu — show until leaving Missing (no inventory yet). */
  const [sessionAssignedRoutingByKey, setSessionAssignedRoutingByKey] = useState(
    () => new Map<string, string>()
  )
  const [quickAssignTarget, setQuickAssignTarget] = useState<{
    item: ExclusionReviewItem
    initialTag?: string
  } | null>(null)
  const [assignBusy, setAssignBusy] = useState(false)
  // Only the routing tags of queued rows, not every byte-progress tick.
  const queueRoutingTags = useQueueRoutingTags()
  const queueRoutingByVersionId = useMemo(() => {
    const map = new Map<number, string>()
    for (const [versionId, tag] of queueRoutingTags) {
      if (!isUnsortedRoutingTag(tag)) map.set(versionId, tag)
    }
    return map
  }, [queueRoutingTags])
  const sessionOrderRef = useRef<string[]>([])
  const mainScrollRef = useRef<HTMLDivElement>(null)
  const savedScrollTopRef = useRef<number | null>(null)
  /** Display order for the current filter+sort (frozen after first paint). */
  const missingViewOrderRef = useRef<string[]>([])
  const missingOrderFilterKeyRef = useRef('')

  const workingItems = useMemo(() => {
    const byKey = new Map<string, ExclusionReviewItem>()
    for (const m of items) {
      const key = exclusionItemKey(m)
      if (optimisticRemovedKeys.has(key)) continue
      byKey.set(key, m.kind === 'missing' && sessionDimmedKeys.has(key) && !m.acknowledged
        ? { ...m, acknowledged: true }
        : m)
    }
    for (const [key, held] of temporaryAllowedByKey) {
      if (!byKey.has(key)) byKey.set(key, held)
    }
    const order = sessionOrderRef.current
    const seen = new Set(order)
    for (const key of byKey.keys()) {
      if (!seen.has(key)) {
        order.push(key)
        seen.add(key)
      }
    }
    const out: ExclusionReviewItem[] = []
    for (const key of order) {
      const item = byKey.get(key)
      if (item) out.push(item)
    }
    return out
  }, [items, optimisticRemovedKeys, temporaryAllowedByKey, sessionDimmedKeys])

  const localPreviewByModelId = useMemo(() => {
    const map = new Map<number, string>()
    for (const r of inventory) {
      if (r.modelId <= 0 || !r.previewPath?.trim()) continue
      if (!map.has(r.modelId)) map.set(r.modelId, r.previewPath)
    }
    return map
  }, [inventory])
  const ownedPrimaryByModel = useMemo(() => {
    const map = new Map<number, InventoryRecord>()
    for (const r of inventory) {
      if (r.modelId <= 0 || map.has(r.modelId)) continue
      map.set(r.modelId, r)
    }
    return map
  }, [inventory])

  /** Browse-cache nsfw for Missing cards (versionId → fields). */
  const [ratingByVersionId, setRatingByVersionId] = useState<
    Record<number, { nsfw?: boolean; nsfwLevel?: number }>
  >({})

  /** Version ids whose browse-card rating was read since the page opened (a list push does not read them again). */
  const ratingFetchedIdsRef = useRef(new Set<number>())
  useEffect(() => {
    if (!isActive) {
      // Leaving the page: the next visit reads the ratings again.
      ratingFetchedIdsRef.current = new Set()
      return
    }
    const ids = [
      ...new Set(
        workingItems
          .filter((m) => m.kind !== 'forgotten')
          .map((m) => m.versionId)
          .filter((id): id is number => typeof id === 'number' && id > 0)
      )
    ]
    const fetched = ratingFetchedIdsRef.current
    // An emptied list drops the ratings and the read ids together (returning rows are read again).
    const { reset, wanted } = planRatingRead(ids, fetched)
    if (reset) {
      setRatingByVersionId({})
      return
    }
    if (!wanted.length) return
    let cancelled = false
    let settled = false
    void window.api.getBrowseCardCache(wanted).then((cards) => {
      settled = true
      if (cancelled) return
      const next: Record<number, { nsfw?: boolean; nsfwLevel?: number }> = {}
      for (const [vid, card] of Object.entries(cards ?? {})) {
        const id = Number(vid)
        if (!id) continue
        next[id] = { nsfw: card.nsfw, nsfwLevel: card.nsfwLevel }
      }
      // Only the ids that got a card stay "read"; the others are asked again by the next run.
      settleRatingRead(wanted, Object.keys(next).map(Number), fetched)
      setRatingByVersionId((prev) => (Object.keys(next).length ? { ...prev, ...next } : prev))
    }).catch(() => {
      settled = true
      if (!cancelled) settleRatingRead(wanted, null, fetched)
    })
    return () => {
      cancelled = true
      // A read cut short by the next list push is asked again by the next run.
      if (!settled) settleRatingRead(wanted, null, fetched)
    }
  }, [isActive, workingItems])

  const resolveMissingNsfw = useCallback(
    (m: ExclusionReviewItem): { nsfw?: boolean; nsfwLevel?: number } => {
      const owned = ownedPrimaryByModel.get(m.modelId)
      const fromCache = m.versionId ? ratingByVersionId[m.versionId] : undefined
      return {
        nsfw: fromCache?.nsfw ?? owned?.isNsfw,
        nsfwLevel: fromCache?.nsfwLevel ?? owned?.nsfwLevel
      }
    },
    [ownedPrimaryByModel, ratingByVersionId]
  )

  const [kindFilter, setKindFilter] = useState<KindFilter>('all')
  // Session landing shows ban+pause rows; Hide seen keeps the inbox to unseen. With Preserve
  // filters on the stored Hide banned / Hide paused win over the landing; off = both off.
  const [hideBanned, setHideBanned] = useState(preserveView ? stored.hideBanned : false)
  const [hidePaused, setHidePaused] = useState(preserveView ? stored.hidePaused : false)
  const [hideSeen, setHideSeen] = useState(stored.hideSeen)
  const [markSeenMode, setMarkSeenMode] = useState(stored.markSeenMode)
  const [hideMissing, setHideMissing] = useState(stored.hideMissing)
  const [forgetFunctionMode, setForgetFunctionMode] = useState(false)
  const [ratingFilter, setRatingFilter] = useState<RatingFilter>(stored.ratingFilter)
  // The hide toggles are reported only where the user makes the choice (a checkbox, a
  // review pick in the sidebar), never the landing, a jump or the automatic switch-off of an unavailable toggle.
  const reportHide = useCallback(
    (patch: { hideBanned?: boolean; hidePaused?: boolean; hideSeen?: boolean; hideMissing?: boolean }) => view.set(patch),
    [view]
  )
  /** Land on this session's ban/pause inbox — All starts empty under Hide-* defaults. */
  const [sideFilter, setSideFilter] = useState<SideFilter>(() => ({ type: 'sessionBanPause' }))
  /** Forget decisions (IDs, kept names and local preview) are listed only under the Forgotten sidebar filter. */
  const showForgotten = kindFilter === 'forgotten'

  useEffect(() => {
    if (!jumpSideFilter) return
    setSideFilter(jumpSideFilter)
    setKindFilter('all')
    if (jumpSideFilter.type === 'sessionBanPause') {
      setHideBanned(false)
      setHidePaused(false)
      setHideSeen(true)
    }
    onJumpSideFilterConsumed?.()
  }, [jumpSideFilter, onJumpSideFilterConsumed])
  /** Stacks with kind + side filters (LoRA ∩ Session pause, etc.). */
  const [modelTypeFilter, setModelTypeFilter] = useState<string | null>(null)
  const [dateAnchor, setDateAnchor] = useState<string | null>(null)
  const [tagSearch, setTagSearch] = useState('')
  const [sortMode, setSortMode] = useState<SortMode>(stored.sortMode)
  // The direction is stored (additive `sortAscending`; false = the default order).
  const [sortAscending, setSortAscending] = useState(stored.sortAscending === true)
  const [search, setSearch] = useState(stored.search)
  // The deferred copy is what the page reports to the store (the list itself follows `search`, see `filtered`).
  const deferredSearch = useDeferredValue(search)
  // The typed value, stored at unmount when the deferred copy (the one reported) had not reached it yet.
  const searchRef = useRef(search)
  searchRef.current = search
  const [sidebarExpanded, setSidebarExpanded] = useState(stored.sidebarExpanded)
  const [sectionOpen, setSectionOpen] = useState({ policyTags: false })
  const [baseModelFilter, setBaseModelFilter] = useState<string | null>(stored.baseModelFilter)
  const { isBusy, begin: beginBusy, end: endBusy } = useBusyIds()
  const [message, setMessage] = useState<string | null>(null)
  const [banSeenByModelId, setBanSeenByModelId] = useState<Record<number, string>>({})
  const [banSeenCountByDay, setBanSeenCountByDay] = useState<Record<string, number>>({})
  const resultsTopRef = useRef<HTMLDivElement>(null)
  const gridSentinelRef = useRef<HTMLDivElement>(null)
  // One Tab stop for the card grid, arrows move it (as Updates / Early access / Incomplete).
  const cardGridRef = useRef<HTMLDivElement>(null)
  useCardRoving(cardGridRef)
  const pageScrollReadyRef = useRef(false)
  const isOpen = isOpenProp ?? isActive
  const wasOpenRef = useRef(false)
  const wasActiveRef = useRef(false)
  const onRefreshRef = useRef(onRefresh)
  onRefreshRef.current = onRefresh
  const banSeenByModelIdRef = useRef(banSeenByModelId)
  banSeenByModelIdRef.current = banSeenByModelId
  const sendBanSeen = useCallback((ids: number[]) => {
    const day = localDayKey()
    void window.api.markMissingBanSeen(ids, day).then((snap) => {
      const byId = snap.byModelId ?? {}
      banSeenByModelIdRef.current = byId
      setBanSeenByModelId(byId)
      setBanSeenCountByDay(snap.countByDay ?? {})
    })
  }, [])
  const isBanSeen = useCallback((modelId: number) => Boolean(banSeenByModelIdRef.current[modelId]), [])
  // Optimistic UI — green border immediately; counts refresh on flush.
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
      setBanSeenCountByDay(snap.countByDay ?? {})
    } catch {
      /* keep optimistic clear */
    }
  }, [unqueueBanSeen])

  const itemsRef = useRef(workingItems)
  itemsRef.current = workingItems
  /** Model IDs that were unseen when the user entered ban/pause review —
   *  kept for Mark-seen UX notes; Hide seen alone decides visibility now. */
  const unseenSnapshotRef = useRef<Set<number>>(new Set())
  const { menu: contextMenu, setMenu: setContextMenu, menuRef: contextMenuRef, open: openCardMenu } =
    useCardContextMenu<{ item: ExclusionReviewItem }>()
  const openContextMenu = useCallback(
    (e: MouseEvent, item: ExclusionReviewItem) => openCardMenu(e, { item }),
    [openCardMenu]
  )

  const isExclusionSeen = useCallback((item: ExclusionReviewItem) =>
    item.kind === 'missing'
      ? Boolean(item.acknowledged)
      : canMarkExclusionSeen(item.kind) && Boolean(banSeenByModelId[item.modelId]),
  [banSeenByModelId])

  // Drop optimistic hides once the server list no longer contains those cards.
  useEffect(() => {
    setOptimisticRemovedKeys((prev) => {
      if (!prev.size) return prev
      const present = new Set(items.map(exclusionItemKey))
      let changed = false
      const next = new Set<string>()
      for (const key of prev) {
        if (present.has(key)) next.add(key)
        else changed = true
      }
      return changed ? next : prev
    })
  }, [items])

  useLayoutEffect(() => {
    if (savedScrollTopRef.current == null) return
    const el = mainScrollRef.current
    if (el) el.scrollTop = savedScrollTopRef.current
    savedScrollTopRef.current = null
  }, [workingItems])

  const rememberScrollAndHide = useCallback((item: ExclusionReviewItem) => {
    savedScrollTopRef.current = mainScrollRef.current?.scrollTop ?? null
    const key = exclusionItemKey(item)
    setOptimisticRemovedKeys((prev) => {
      if (prev.has(key)) return prev
      const next = new Set(prev)
      next.add(key)
      return next
    })
  }, [])

  const undoOptimisticHide = useCallback((item: ExclusionReviewItem) => {
    const key = exclusionItemKey(item)
    setOptimisticRemovedKeys((prev) => {
      if (!prev.has(key)) return prev
      const next = new Set(prev)
      next.delete(key)
      return next
    })
  }, [])

  const holdAllowedUntilLeave = useCallback((item: ExclusionReviewItem) => {
    const key = exclusionItemKey(item)
    setTemporaryAllowedByKey((prev) => {
      if (prev.get(key) === item) return prev
      const next = new Map(prev)
      next.set(key, item)
      return next
    })
  }, [])

  // Refresh only when the tab becomes active — not whenever onRefresh identity changes
  // (inline App callbacks would otherwise cause a fetch→setState→re-render loop).
  useEffect(() => {
    const justOpened = isOpen && !wasOpenRef.current
    const regained = isActive && !wasActiveRef.current
    wasOpenRef.current = isOpen
    wasActiveRef.current = isActive
    if (!isOpen) {
      // Leaving Missing clears temporary Allowed cards and session order.
      setTemporaryAllowedByKey(new Map())
      setOptimisticRemovedKeys(new Set())
      setSessionDimmedKeys(new Set())
      setSessionAssignedRoutingByKey(new Map())
      sessionOrderRef.current = []
      missingViewOrderRef.current = []
      missingOrderFilterKeyRef.current = ''
      return
    }
    // Back from the model detail page (or Tag Folders) over Missing reads the list again; the view stays.
    if (regained && !justOpened) {
      void onRefreshRef.current()
      // A card armed before the ℹ click must not be marked seen by the first pointer move after Back.
      disarmBanSeen()
      return
    }
    if (!justOpened) return
    void onRefreshRef.current()
    // Jump-open — jump effect already applied the filter; don't overwrite it.
    const openedViaJump = Boolean(jumpSideFilter)
    if (!openedViaJump) {
      // Default: this session's ban/pause (not empty All under Hide-* toggles).
      setSideFilter({ type: 'sessionBanPause' })
      setModelTypeFilter(null)
      setKindFilter('all')
      setDateAnchor(null)
      // With Preserve filters on the view as the user left it stays (the stored hide toggles win over the
      // landing); off = the landing with the defaults.
      if (!preserveViewRef.current) {
        setHideBanned(false)
        setHidePaused(false)
        setHideSeen(DEFAULT_MISSING_VIEW_PREFS.hideSeen)
        setMarkSeenMode(DEFAULT_MISSING_VIEW_PREFS.markSeenMode)
        setHideMissing(DEFAULT_MISSING_VIEW_PREFS.hideMissing)
        setRatingFilter(DEFAULT_MISSING_VIEW_PREFS.ratingFilter)
      }
    }
    disarmBanSeen()
    // No one-time wipe here: a new localStorage origin (file:// after `npm run app`) would run it again and delete
    // every mark.
    void window.api.getMissingBanSeen().then((snap) => {
      const byId = snap.byModelId ?? {}
      banSeenByModelIdRef.current = byId
      setBanSeenByModelId(byId)
      setBanSeenCountByDay(snap.countByDay ?? {})
    })
  }, [isOpen, isActive, jumpSideFilter, disarmBanSeen])

  // Keep Seen marks aligned with cards still on Missing (ban/pause/exclude only).
  // Only when the tab opens — not after every Allow (that re-rendered the whole grid).
  useEffect(() => {
    if (!isActive) return
    if (typeof window.api.pruneMissingBanSeen !== 'function') return
    const keep = [
      ...new Set(
        items.filter((m) => canMarkExclusionSeen(m.kind) && m.modelId > 0).map((m) => m.modelId)
      )
    ]
    const keepSet = new Set(keep)
    const hasStale = Object.keys(banSeenByModelIdRef.current).some((id) => !keepSet.has(Number(id)))
    if (!hasStale) return
    let cancelled = false
    void window.api.pruneMissingBanSeen(keep).then((snap) => {
      if (cancelled) return
      const byId = snap.byModelId ?? {}
      banSeenByModelIdRef.current = byId
      setBanSeenByModelId(byId)
      setBanSeenCountByDay(snap.countByDay ?? {})
    })
    return () => {
      cancelled = true
    }
    // intentionally only when Missing becomes active
    // eslint-disable-next-line react-hooks/exhaustive-deps -- prune on open, not each Allow
  }, [isActive])

  // Reported: the view as the user left it (each key compared by value, so a rating change alone is stored too).
  // The hide toggles and the base model are reported where the user changes them (reportHide, chooseBaseModel).
  // The deferred search, so App (which follows the entry while Preserve filters is on) does not render per keystroke.
  useEffect(() => {
    view.set({
      markSeenMode,
      showForgotten,
      sortMode,
      sortAscending,
      ratingFilter,
      search: deferredSearch,
      sidebarExpanded
    })
  }, [
    view,
    markSeenMode,
    showForgotten,
    sortMode,
    sortAscending,
    ratingFilter,
    deferredSearch,
    sidebarExpanded
  ])
  useEffect(
    () => () => {
      // Preserve filters off: the entry ends with the page (a later switch to on starts from the defaults).
      if (!preserveViewRef.current) resetPageView('missing')
      // The last typed value is stored even when the page goes before the deferred copy caught up.
      else view.set({ search: searchRef.current })
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- unmount only; `view` (live: false) keeps its identity
    []
  )

  const sessionBanSet = useMemo(() => new Set(sessionBanModelIds), [sessionBanModelIds])

  const matchesModelTypeFilter = useCallback(
    (m: ExclusionReviewItem) => {
      if (!modelTypeFilter) return true
      const mt = resolveExclusionModelType(m, ownedPrimaryByModel.get(m.modelId))
      return mt.toUpperCase() === modelTypeFilter.toUpperCase()
    },
    [modelTypeFilter, ownedPrimaryByModel]
  )

  const exclusionBaseModel = useCallback(
    (m: ExclusionReviewItem) =>
      m.baseModel?.trim() ||
      ownedPrimaryByModel.get(m.modelId)?.baseModel?.trim() ||
      '',
    [ownedPrimaryByModel]
  )

  /** Main sidebar counts follow model type; Model types section keeps global totals. */
  const itemsForMainCounts = useMemo(
    () => (modelTypeFilter ? workingItems.filter(matchesModelTypeFilter) : workingItems),
    [workingItems, modelTypeFilter, matchesModelTypeFilter]
  )

  const counts = useMemo(() => {
    let missing = 0
    let missingUnseen = 0
    let bannedManual = 0
    let bannedByTag = 0
    let pausedByTag = 0
    let forgotten = 0
    let excludedVersion = 0
    for (const m of itemsForMainCounts) {
      if (m.kind === 'missing') {
        missing++
        if (!m.acknowledged) missingUnseen++
      }
      else if (m.kind === 'bannedManual') bannedManual++
      else if (m.kind === 'pausedByTag') pausedByTag++
      else if (m.kind === 'bannedByTag') bannedByTag++
      else if (m.kind === 'excludedVersion') excludedVersion++
    }
    // Forgotten rows carry no model type, so the Model types pick does not narrow them.
    for (const m of workingItems) if (m.kind === 'forgotten') forgotten++
    return {
      missing,
      missingUnseen,
      bannedManual,
      bannedByTag,
      pausedByTag,
      forgotten,
      excludedVersion,
      all: itemsForMainCounts.filter((m) => m.kind !== 'forgotten').length
    }
  }, [itemsForMainCounts, workingItems])

  const isInSession = useCallback(
    (m: ExclusionReviewItem) => {
      if (sessionBanSet.has(m.modelId)) return true
      if (sessionStartedAt == null) return false
      const ts = Date.parse(m.at)
      return Number.isFinite(ts) && ts >= sessionStartedAt
    },
    [sessionBanSet, sessionStartedAt]
  )

  const isSessionBan = useCallback(
    (m: ExclusionReviewItem) => isManualOrTagBanKind(m.kind) && isInSession(m),
    [isInSession]
  )

  const isSessionPause = useCallback(
    (m: ExclusionReviewItem) => m.kind === 'pausedByTag' && isInSession(m),
    [isInSession]
  )

  const sessionBanCount = useMemo(
    () => itemsForMainCounts.filter((m) => isSessionBan(m)).length,
    [itemsForMainCounts, isSessionBan]
  )

  const sessionPauseCount = useMemo(
    () => itemsForMainCounts.filter((m) => isSessionPause(m)).length,
    [itemsForMainCounts, isSessionPause]
  )

  const sessionBanPauseCount = sessionBanCount + sessionPauseCount

  const filterAllCount = useMemo(() => {
    let n = 0
    for (const m of itemsForMainCounts) {
      if (m.kind === 'forgotten') continue
      if (m.kind === 'missing') {
        if (!hideMissing) n++
        continue
      }
      if (m.kind === 'pausedByTag') {
        if (!hidePaused) n++
      } else if (!hideBanned) n++
    }
    return n
  }, [itemsForMainCounts, hideBanned, hidePaused, hideMissing])

  const blockedTagCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const tag of bannedTags) {
      const name = tag.trim()
      if (name) map.set(name, 0)
    }
    for (const tag of hiddenTags) {
      const name = tag.trim()
      if (name && !map.has(name)) map.set(name, 0)
    }
    for (const m of itemsForMainCounts) {
      if (!isTagSkipKind(m.kind)) continue
      const tag = (m.blockedTag || '').trim()
      if (!tag) continue
      map.set(tag, (map.get(tag) ?? 0) + 1)
    }
    return [...map.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  }, [itemsForMainCounts, bannedTags, hiddenTags])

  const filteredBlockedTags = useMemo(() => {
    const q = tagSearch.trim().toLowerCase()
    if (!q) return blockedTagCounts
    return blockedTagCounts.filter((t) => t.name.toLowerCase().includes(q))
  }, [blockedTagCounts, tagSearch])

  const banCountByDay = useMemo(() => {
    const map = new Map<string, number>()
    for (const m of itemsForMainCounts) {
      if (!isManualOrTagBanKind(m.kind)) continue
      const day = itemDayKey(m.at)
      if (!day) continue
      map.set(day, (map.get(day) ?? 0) + 1)
    }
    return map
  }, [itemsForMainCounts])

  const unseenBanCount = useMemo(() => {
    let n = 0
    for (const m of itemsForMainCounts) {
      if (!canMarkExclusionSeen(m.kind)) continue
      if (!banSeenByModelId[m.modelId]) n++
    }
    return n
  }, [itemsForMainCounts, banSeenByModelId])

  /** Current ban/pause/exclude cards marked seen — not 404 Missing, not stale DB leftovers. */
  const seenBanCount = useMemo(() => {
    let n = 0
    for (const m of itemsForMainCounts) {
      if (!canMarkExclusionSeen(m.kind)) continue
      if (banSeenByModelId[m.modelId]) n++
    }
    return n
  }, [itemsForMainCounts, banSeenByModelId])

  const reviewableBanCount = unseenBanCount + seenBanCount

  const banDayCounts = useMemo(
    () => [...banCountByDay.entries()].sort((a, b) => b[0].localeCompare(a[0])),
    [banCountByDay]
  )

  const calendarFrom =
    sideFilter.type === 'byDate'
      ? sideFilter.day
      : sideFilter.type === 'byDateRange'
        ? sideFilter.from
        : null
  const calendarTo =
    sideFilter.type === 'byDate'
      ? sideFilter.day
      : sideFilter.type === 'byDateRange'
        ? sideFilter.to
        : null

  const selectedDateBanCount = useMemo(() => {
    if (!calendarFrom || !calendarTo) return null
    const from = calendarFrom <= calendarTo ? calendarFrom : calendarTo
    const to = calendarFrom <= calendarTo ? calendarTo : calendarFrom
    let n = 0
    for (const [day, count] of banCountByDay) {
      if (day >= from && day <= to) n += count
    }
    return n
  }, [calendarFrom, calendarTo, banCountByDay])

  const clearSideFilter = useCallback(() => {
    setSideFilter({ type: 'all' })
    setDateAnchor(null)
  }, [])

  const applySideFilter = useCallback((next: SideFilter) => {
    setSideFilter(next)
    setKindFilter('all')
    // Keep modelTypeFilter — status/date/tag stacks with Model types.
    if (next.type !== 'byDate' && next.type !== 'byDateRange') {
      setDateAnchor(null)
    }
    if (next.type === 'banPauseReview') {
      const snapshot = new Set<number>()
      for (const m of itemsRef.current) {
        if (canMarkExclusionSeen(m.kind) && !banSeenByModelIdRef.current[m.modelId]) {
          snapshot.add(m.modelId)
        }
      }
      unseenSnapshotRef.current = snapshot
      // Inbox: Hide seen on; show all ban+pause kinds until user toggles Hide banned/paused.
      setHideSeen(true)
      setHideBanned(false)
      setHidePaused(false)
      reportHide({ hideSeen: true, hideBanned: false, hidePaused: false })
    }
    if (next.type === 'sessionBanPause') {
      setHideBanned(false)
      setHidePaused(false)
      setHideSeen(true)
      reportHide({ hideSeen: true, hideBanned: false, hidePaused: false })
    }
  }, [reportHide])

  const applyKindFilter = useCallback((next: KindFilter) => {
    setKindFilter(next)
    setSideFilter({ type: 'all' })
    setDateAnchor(null)
    // Keep modelTypeFilter — kind stacks with Model types. All resets type too.
    if (next === 'all') {
      setModelTypeFilter(null)
    }
  }, [])

  const applyModelTypeFilter = useCallback((name: string) => {
    setModelTypeFilter((prev) =>
      prev && prev.toLowerCase() === name.toLowerCase() ? null : name
    )
  }, [])

  const onHideBannedChange = useCallback((checked: boolean) => {
    setHideBanned(checked)
    reportHide({ hideBanned: checked })
    if (
      checked &&
      (kindFilter === 'bannedManual' ||
        kindFilter === 'bannedByTag' ||
        kindFilter === 'excludedVersion')
    ) {
      setKindFilter('all')
    }
  }, [kindFilter, reportHide])

  const onHidePausedChange = useCallback((checked: boolean) => {
    setHidePaused(checked)
    reportHide({ hidePaused: checked })
    if (checked && kindFilter === 'pausedByTag') {
      setKindFilter('all')
    }
  }, [kindFilter, reportHide])
  const onHideSeenChange = (checked: boolean) => {
    setHideSeen(checked)
    reportHide({ hideSeen: checked })
  }
  const onHideMissingChange = (checked: boolean) => {
    setHideMissing(checked)
    reportHide({ hideMissing: checked })
  }

  const applyDatePreset = useCallback(
    (next: Extract<SideFilter, { type: 'byDate' } | { type: 'byDateRange' }>) => {
      setDateAnchor(null)
      applySideFilter(next)
    },
    [applySideFilter]
  )

  /** Calendar filters bans by bannedAt day (not seen). Second click extends to a range. */
  const applyCalendarDay = useCallback(
    (day: string) => {
      if (dateAnchor == null) {
        setDateAnchor(day)
        applySideFilter({ type: 'byDate', day })
        return
      }
      const from = dateAnchor <= day ? dateAnchor : day
      const to = dateAnchor <= day ? day : dateAnchor
      setDateAnchor(null)
      if (from === to) applySideFilter({ type: 'byDate', day: from })
      else applySideFilter({ type: 'byDateRange', from, to })
    },
    [applySideFilter, dateAnchor]
  )

  const sideFilterActive = useCallback(
    (f: SideFilter) => {
      if (f.type !== sideFilter.type) return false
      if (
        f.type === 'all' ||
        f.type === 'banPauseReview' ||
        f.type === 'sessionBanPause'
      ) {
        return true
      }
      if (f.type === 'byDate' && sideFilter.type === 'byDate') return sideFilter.day === f.day
      if (f.type === 'byDateRange' && sideFilter.type === 'byDateRange') {
        return sideFilter.from === f.from && sideFilter.to === f.to
      }
      if (f.type === 'blockedTag' && sideFilter.type === 'blockedTag') {
        return sideFilter.tag.toLowerCase() === f.tag.toLowerCase()
      }
      return false
    },
    [sideFilter]
  )

  const modelTypeFilterActive = useCallback(
    (name: string) =>
      Boolean(modelTypeFilter && modelTypeFilter.toLowerCase() === name.toLowerCase()),
    [modelTypeFilter]
  )

  // Model types: always global totals (don't shrink when a type or status is selected).
  const typeCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const m of workingItems) {
      // Forgotten rows have no model type (they keep only names and a local preview); they are not part of the type
      // totals.
      if (m.kind === 'forgotten') continue
      const mt = resolveExclusionModelType(m, ownedPrimaryByModel.get(m.modelId))
      map.set(mt, (map.get(mt) ?? 0) + 1)
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [workingItems, ownedPrimaryByModel])

  const baseModelOptions = useMemo(() => {
    // On All: respect Hide banned/paused/missing so we don't advertise bases only on hidden cards.
    // On Ban/pause review / Session / kind picks: list bases from those cards (Hide toggles
    // don't empty this section while you review bans).
    const reviewMode =
      sideFilter.type === 'banPauseReview' ||
      sideFilter.type === 'sessionBanPause' ||
      sideFilter.type === 'byDate' ||
      sideFilter.type === 'byDateRange' ||
      sideFilter.type === 'blockedTag' ||
      kindFilter === 'bannedManual' ||
      kindFilter === 'bannedByTag' ||
      kindFilter === 'excludedVersion' ||
      kindFilter === 'pausedByTag'

    const labels: string[] = []
    for (const m of workingItems) {
      // Forgotten rows have no base model (only names and a local preview are kept).
      if (m.kind === 'forgotten') continue
      if (hideSeen && isExclusionSeen(m) && !temporaryAllowedByKey.has(exclusionItemKey(m))) continue

      if (sideFilter.type === 'banPauseReview') {
        if (!canMarkExclusionSeen(m.kind)) continue
        if (hideBanned && isManualOrTagBanKind(m.kind)) continue
        if (hidePaused && m.kind === 'pausedByTag') continue
      } else if (sideFilter.type === 'sessionBanPause') {
        if (!isSessionBan(m) && !isSessionPause(m)) continue
        if (hideBanned && isSessionBan(m)) continue
        if (hidePaused && isSessionPause(m)) continue
      } else if (sideFilter.type === 'byDate' || sideFilter.type === 'byDateRange') {
        if (!isBannedKind(m.kind)) continue
      } else if (sideFilter.type === 'blockedTag') {
        if (!isTagSkipKind(m.kind)) continue
      } else if (kindFilter !== 'all') {
        if (m.kind !== kindFilter) continue
      } else if (!reviewMode) {
        // As the list, the hide toggles act only on plain All (no type / base model pick); the choice is
        // not switched off elsewhere, so a picked base model stays listed.
        const plain = !modelTypeFilter && !baseModelFilter
        if (
          plain &&
          hideBanned &&
          (m.kind === 'bannedManual' ||
            m.kind === 'bannedByTag' ||
            m.kind === 'excludedVersion')
        ) {
          continue
        }
        if (plain && hidePaused && m.kind === 'pausedByTag') continue
        if (hideMissing && m.kind === 'missing') continue
      }

      const bm = exclusionBaseModel(m)
      if (bm) labels.push(bm)
    }
    return aggregateBaseModelOptions(labels)
  }, [
    workingItems,
    hideBanned,
    hidePaused,
    hideMissing,
    modelTypeFilter,
    baseModelFilter,
    hideSeen,
    kindFilter,
    sideFilter,
    isSessionBan,
    isSessionPause,
    exclusionBaseModel,
    isExclusionSeen,
    temporaryAllowedByKey
  ])

  // The base model is reported where the user picks it. The drop below (the current view lists no such base
  // model, e.g. a session inbox after a restart) stays in the view, so the stored choice comes back where it applies.
  const chooseBaseModel = (name: string) => {
    const next = baseModelFilter && baseModelsMatch(baseModelFilter, name) ? null : baseModelLabel(name)
    setBaseModelFilter(next)
    view.set({ baseModelFilter: next })
  }
  useEffect(() => {
    if (!baseModelFilter) return
    // A stored base model is judged once the list has answered, not against the empty first read.
    if (listLoading && !items.length) return
    if (!baseModelOptions.some((o) => baseModelsMatch(o.name, baseModelFilter))) {
      setBaseModelFilter(null)
    }
  }, [baseModelFilter, baseModelOptions, listLoading, items.length])

  // One row's place in the current view; hb / hp are the Hide banned / Hide paused in force (the pool for their
  // availability passes neither); hs is the Hide seen in force (the pool for its highlight passes false).
  const matchesView = useCallback(
    (m: ExclusionReviewItem, q: string, hb: boolean, hp: boolean, hs: boolean) => {
      // Forget decisions: only under the Forgotten filter (also after Unforget, until leaving Missing).
      // They carry no type, base model or rating, so those picks do not apply.
      if (m.kind === 'forgotten') {
        if (kindFilter !== 'forgotten' || sideFilter.type !== 'all') return false
        return q ? exclusionItemMatchesSearch(m, q, t) : true
      }
      const itemKey = exclusionItemKey(m)
      const heldAllowed = temporaryAllowedByKey.has(itemKey)

      // Allowed/Unban hold: stay visible (dimmed) until leaving Missing — never yank via Hide toggles.
      if (heldAllowed) {
        if (!matchesModelTypeFilter(m)) return false
        if (baseModelFilter && !baseModelsMatch(exclusionBaseModel(m), baseModelFilter)) {
          return false
        }
        if (!matchesRatingFilter(resolveMissingNsfw(m), ratingFilter)) return false
        if (q) return exclusionItemMatchesSearch(m, q, t)
        return true
      }

      // An active search shows its matches even when Hide seen is on (as Hide banned / Missing below, and Browse).
      if (!q && hs && isExclusionSeen(m)) return false

      // Sidebar exclusive modes win over Hide banned / kind toolbar.
      if (sideFilter.type === 'banPauseReview') {
        // Ban/pause/exclude review — never 404 Missing.
        if (!canMarkExclusionSeen(m.kind)) return false
        // Hide seen ON = inbox (unseen only). OFF = include already-seen cards.
        if (hb && isManualOrTagBanKind(m.kind)) return false
        if (hp && m.kind === 'pausedByTag') return false
      } else if (sideFilter.type === 'sessionBanPause') {
        if (!isSessionBan(m) && !isSessionPause(m)) return false
        if (hb && isSessionBan(m)) return false
        if (hp && isSessionPause(m)) return false
      } else if (sideFilter.type === 'byDate') {
        if (!isBannedKind(m.kind)) return false
        if (itemDayKey(m.at) !== sideFilter.day) return false
      } else if (sideFilter.type === 'byDateRange') {
        if (!isBannedKind(m.kind)) return false
        const day = itemDayKey(m.at)
        if (!day) return false
        const from = sideFilter.from <= sideFilter.to ? sideFilter.from : sideFilter.to
        const to = sideFilter.from <= sideFilter.to ? sideFilter.to : sideFilter.from
        if (day < from || day > to) return false
      } else if (sideFilter.type === 'blockedTag') {
        // Same universe as sidebar policy-tag counts: skip-by-tag rows for this tag only.
        if (!isTagSkipKind(m.kind)) return false
        if ((m.blockedTag || '').toLowerCase() !== sideFilter.tag.toLowerCase()) return false
      } else {
        // all — kind filter
        if (kindFilter !== 'all' && m.kind !== kindFilter) return false
      }

      // Model type stacks with any kind / status / date / tag filter.
      if (!matchesModelTypeFilter(m)) return false

      if (baseModelFilter && !baseModelsMatch(exclusionBaseModel(m), baseModelFilter)) {
        return false
      }

      if (!matchesRatingFilter(resolveMissingNsfw(m), ratingFilter)) {
        return false
      }

      // Hide banned / paused apply only on the plain All view (no kind/side/type pick).
      // Active search shows matches even when Hide banned / Missing is on.
      if (!q) {
        if (kindFilter === 'all' && sideFilter.type === 'all' && !modelTypeFilter && !baseModelFilter) {
          if (
            hb &&
            (m.kind === 'bannedManual' || m.kind === 'bannedByTag' || m.kind === 'excludedVersion')
          ) {
            return false
          }
          if (hp && m.kind === 'pausedByTag') return false
        }
        // Hide Missing (404) unless a kind / model-type sidebar pick is active.
        if (
          hideMissing &&
          m.kind === 'missing' &&
          kindFilter === 'all' &&
          sideFilter.type === 'all' &&
          !modelTypeFilter &&
          !baseModelFilter
        ) {
          return false
        }

        return true
      }
      return exclusionItemMatchesSearch(m, q, t)
    },
    [
      kindFilter,
      hideMissing,
      sideFilter,
      modelTypeFilter,
      baseModelFilter,
      matchesModelTypeFilter,
      exclusionBaseModel,
      resolveMissingNsfw,
      ratingFilter,
      isSessionBan,
      isSessionPause,
      isExclusionSeen,
      temporaryAllowedByKey,
      t
    ]
  )

  /**
   * Counts for header toggles in the current sidebar mode — ignore Hide-* themselves
   * so empty categories show as disabled checkboxes (no guessing). Hide banned / Hide paused count the
   * rows of the current view with its other filters (base model, rating, Hide seen; not the search text); a held
   * Allow / Unban card is never hidden, so it does not count.
   */
  const headerToggleAvailability = useMemo(() => {
    const plainAll =
      sideFilter.type === 'all' && kindFilter === 'all' && !modelTypeFilter && !baseModelFilter
    const hideBanPauseApplies =
      sideFilter.type === 'banPauseReview' ||
      sideFilter.type === 'sessionBanPause' ||
      plainAll
    const hideMissingApplies = plainAll

    let banned = 0
    let paused = 0
    let missing = 0
    let forgotten = 0

    for (const m of itemsForMainCounts) {
      if (m.kind === 'forgotten') forgotten++
      if (m.kind === 'missing') missing++
    }
    if (hideBanPauseApplies) {
      for (const m of workingItems) {
        if (temporaryAllowedByKey.has(exclusionItemKey(m))) continue
        if (!matchesView(m, '', false, false, hideSeen)) continue
        if (isManualOrTagBanKind(m.kind)) banned++
        else if (m.kind === 'pausedByTag') paused++
      }
    }

    return {
      hideBanned: banned > 0,
      hidePaused: paused > 0,
      hideMissing: hideMissingApplies && missing > 0,
      showForgotten: forgotten > 0 || showForgotten
    }
  }, [
    itemsForMainCounts,
    workingItems,
    matchesView,
    hideSeen,
    temporaryAllowedByKey,
    sideFilter.type,
    kindFilter,
    modelTypeFilter,
    baseModelFilter,
    showForgotten
  ])

  // Hide Missing is cleared in the view when N/A (the stored choice stays, reportHide),
  // only once the list has answered. Hide banned / Hide paused keep the choice where unavailable (as on
  // Early access); an unavailable one shows off and hides nothing (effective* below).
  useEffect(() => {
    if (listLoading && !items.length) return
    if (!headerToggleAvailability.hideMissing && hideMissing) setHideMissing(false)
  }, [listLoading, items.length, headerToggleAvailability.hideMissing, hideMissing])

  // The effective hide toggles (an unavailable one hides nothing), so their automatic switch-off
  // does not reset a restored pager page.
  const effectiveHideBanned = hideBanned && headerToggleAvailability.hideBanned
  const effectiveHidePaused = hidePaused && headerToggleAvailability.hidePaused
  const effectiveHideMissing = hideMissing && headerToggleAvailability.hideMissing

  // Hide seen is highlighted in any view only while the view, with its other filters (not the
  // search text or Hide seen itself), has a seen card it would hide; a held Allow / Unban card is never hidden.
  const hideSeenHighlighted = useMemo(
    () =>
      workingItems.some(
        (m) =>
          m.kind !== 'forgotten' &&
          isExclusionSeen(m) &&
          !temporaryAllowedByKey.has(exclusionItemKey(m)) &&
          matchesView(m, '', effectiveHideBanned, effectiveHidePaused, false)
      ),
    [workingItems, isExclusionSeen, temporaryAllowedByKey, matchesView, effectiveHideBanned, effectiveHidePaused]
  )

  // The empty All's "hidden" note and Show button count only what a usable toggle hides.
  const hiddenByDefaultCount = useMemo(() => {
    let n = 0
    for (const m of itemsForMainCounts) {
      if (m.kind === 'forgotten' || m.kind === 'missing') continue
      if (m.kind === 'pausedByTag') {
        if (effectiveHidePaused) n++
      } else if (effectiveHideBanned) n++
    }
    return n
  }, [itemsForMainCounts, effectiveHideBanned, effectiveHidePaused])

  const filtered = useMemo(() => {
    // The list follows the typed search, not its deferred copy: while the copy lags, the unfiltered view (with other
    // pages' excluded versions) would show under a typed search for a render.
    const q = search.trim().toLowerCase()
    let list = workingItems.filter((m) => matchesView(m, q, effectiveHideBanned, effectiveHidePaused, hideSeen))
    list = [...list]
    // First paint of a filter+sort: apply sortMode. Later: freeze that order so
    // Allow / Acknowledge / refresh cannot reshuffle cards mid-review.
    const filterKey = [
      kindFilter,
      sideFilter.type === 'blockedTag'
          ? `tag:${sideFilter.tag}`
          : sideFilter.type === 'byDate'
            ? `day:${sideFilter.day}`
            : sideFilter.type === 'byDateRange'
              ? `range:${sideFilter.from}:${sideFilter.to}`
              : sideFilter.type,
      modelTypeFilter ?? '',
      baseModelFilter ?? '',
      ratingFilter,
      sortMode,
      sortAscending ? 'asc' : 'desc'
    ].join('|')
    const isNewView = missingOrderFilterKeyRef.current !== filterKey
    if (isNewView) {
      missingOrderFilterKeyRef.current = filterKey
      missingViewOrderRef.current = []
      const ackRank = (m: ExclusionReviewItem) =>
        m.kind === 'bannedManual' ? 1 : m.acknowledged ? 1 : 0
      if (sortMode === 'name') {
        list.sort(
          (a, b) =>
            ackRank(a) - ackRank(b) ||
            a.modelName.localeCompare(b.modelName) ||
            (b.hitCount ?? 0) - (a.hitCount ?? 0)
        )
      } else if (sortMode === 'hits') {
        list.sort(
          (a, b) =>
            ackRank(a) - ackRank(b) ||
            (b.hitCount ?? 0) - (a.hitCount ?? 0) ||
            new Date(b.at).getTime() - new Date(a.at).getTime()
        )
      } else if (sortMode === 'downloads') {
        list.sort(
          (a, b) =>
            ackRank(a) - ackRank(b) ||
            compareOptionalCount(a.downloadCount, b.downloadCount) ||
            a.modelName.localeCompare(b.modelName)
        )
      } else if (sortMode === 'likes') {
        list.sort(
          (a, b) =>
            ackRank(a) - ackRank(b) ||
            compareOptionalCount(a.thumbsUpCount, b.thumbsUpCount) ||
            a.modelName.localeCompare(b.modelName)
        )
      } else {
        list.sort(
          (a, b) =>
            ackRank(a) - ackRank(b) ||
            new Date(b.at).getTime() - new Date(a.at).getTime()
        )
      }
      if (sortAscending) {
        list.reverse()
        list.sort((a, b) => ackRank(a) - ackRank(b))
      }
    }
    const viewOrder = missingViewOrderRef.current
    const byKey = new Map(list.map((m) => [exclusionItemKey(m), m]))
    const seenKeys = new Set(viewOrder)
    for (const m of list) {
      const key = exclusionItemKey(m)
      if (!seenKeys.has(key)) {
        viewOrder.push(key)
        seenKeys.add(key)
      }
    }
    const stable: ExclusionReviewItem[] = []
    for (const key of viewOrder) {
      const item = byKey.get(key)
      if (item) stable.push(item)
    }
    return stable
  }, [
    workingItems,
    matchesView,
    effectiveHideBanned,
    effectiveHidePaused,
    hideSeen,
    kindFilter,
    sideFilter,
    modelTypeFilter,
    baseModelFilter,
    ratingFilter,
    search,
    sortMode,
    sortAscending,
    sessionDimmedKeys
  ])

  const ratingCounts = useMemo(() => {
    const fields = workingItems.filter((m) => m.kind !== 'forgotten').map((m) => resolveMissingNsfw(m))
    return countModelsByRatingFilter(fields)
  }, [workingItems, resolveMissingNsfw])

  const resultsResetKey = useMemo(
    () =>
      [
        kindFilter,
        effectiveHideBanned ? 1 : 0,
        effectiveHidePaused ? 1 : 0,
        hideSeen ? 1 : 0,
        effectiveHideMissing ? 1 : 0,
        sideFilter.type,
        sideFilter.type === 'byDate'
          ? sideFilter.day
          : sideFilter.type === 'byDateRange'
            ? `${sideFilter.from}:${sideFilter.to}`
            : sideFilter.type === 'blockedTag'
              ? sideFilter.tag
              : '',
        modelTypeFilter ?? '',
        baseModelFilter ?? '',
        ratingFilter,
        sortMode,
        search.trim().toLowerCase(),
        displayMode,
        resultsPageSize
      ].join('|'),
    [
      kindFilter,
      effectiveHideBanned,
      effectiveHidePaused,
      hideSeen,
      effectiveHideMissing,
      sideFilter,
      modelTypeFilter,
      baseModelFilter,
      ratingFilter,
      sortMode,
      search,
      displayMode,
      resultsPageSize
    ]
  )

  // The pager page is kept for the session (page view store; reset with the entry when Preserve filters is
  // off). Every open lands on the session inbox (side, kind and type filters are not stored), so only a page
  // of that landing view is kept; any other view keeps page 1, never another view's page.
  const landingView = sideFilter.type === 'sessionBanPause' && kindFilter === 'all' && !modelTypeFilter
  const resultsWindow = useResultsWindow(filtered, displayMode, resultsPageSize, resultsResetKey, {
    initialPage: view.page,
    onPageChange: (page) => view.setPage(landingView ? page : 1)
  })
  const visibleItems = resultsWindow.visible

  // Forgotten cards show only their kept local preview copy: never resolve a preview or video for them (no Civitai requests).
  const previewSources = useMemo(
    () =>
      visibleItems.filter((item) => item.kind !== 'forgotten').map((item) =>
        exclusionCardPreviewSource(item, {
          localPreviewPath: localPreviewByModelId.get(item.modelId),
          owned: ownedPrimaryByModel.get(item.modelId)
        })
      ),
    [visibleItems, localPreviewByModelId, ownedPrimaryByModel]
  )

  const previewWatchKey = useMemo(
    () => visibleItems.filter((item) => item.kind !== 'forgotten').map((item) => `${item.modelId}:${item.versionId ?? 0}`).join(','),
    [visibleItems]
  )
  const previewViewport = usePreviewViewportPriority(mainScrollRef, isActive, previewWatchKey)

  const { overrides: previewOverrides, browseCards, markPreviewBroken } =
    useModelCardPreviewOverrides(previewSources, {
      enabled: isActive,
      contentFilter: 'all',
      fetchVideo: browseVideoPreviews,
      priorityVersionIdsRef: previewViewport.idsRef,
      priorityEpoch: previewViewport.epoch
    })

  useEffect(() => {
    if (displayMode !== 'pages') {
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
  }, [resultsWindow.page, displayMode, resultsWindow.consumeUserPageNavigation])

  useEffect(() => {
    if (displayMode === 'pages' || !isActive) return
    const el = gridSentinelRef.current
    if (!el || !resultsWindow.hasMoreLazy) return
    let scheduled = false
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
    displayMode,
    resultsWindow.hasMoreLazy,
    resultsWindow.expandLazy,
    visibleItems.length,
    isActive
  ])

  const acknowledge = useCallback(
    async (item: ExclusionReviewItem) => {
      if (item.kind !== 'missing') return
      if (!beginBusy(item.modelId)) return
      // With Hide seen off the card stays dimmed in its current position.
      setSessionDimmedKeys((prev) => {
        const key = exclusionItemKey(item)
        if (prev.has(key)) return prev
        const next = new Set(prev)
        next.add(key)
        return next
      })
      try {
        await window.api.acknowledgeMissing(item.modelId)
        // exclusions:list updates the same card in place — keep scroll / no full refresh.
      } catch (err) {
        setSessionDimmedKeys((prev) => {
          const next = new Set(prev)
          next.delete(exclusionItemKey(item))
          return next
        })
        setMessage(err instanceof Error ? err.message : String(err))
      } finally {
        endBusy(item.modelId)
      }
    },
    [beginBusy, endBusy]
  )

  const unban = useCallback(
    async (modelId: number) => {
      const item =
        workingItems.find((m) => m.modelId === modelId && m.kind === 'bannedManual') ??
        items.find((m) => m.modelId === modelId && m.kind === 'bannedManual')
      if (!beginBusy(modelId)) return
      setMessage(null)
      // Sync hold before API — startTransition caused a remove→reappear flicker.
      if (item) holdAllowedUntilLeave(item)
      try {
        const result = await window.api.unbanModel(modelId)
        if (result && typeof result === 'object' && 'queued' in result && result.queued) {
          setMessage(t('missingTab.unbanQueued'))
        }
      } catch (err) {
        if (item) {
          setTemporaryAllowedByKey((prev) => {
            const next = new Map(prev)
            next.delete(exclusionItemKey(item))
            return next
          })
        }
        setMessage(ipcErrorText(t, locale, err))
      } finally {
        endBusy(modelId)
      }
    },
    [items, workingItems, beginBusy, endBusy, holdAllowedUntilLeave, t, locale]
  )

  const allowExcludedVersion = useCallback(
    async (item: ExclusionReviewItem) => {
      const versionId = item.versionId
      if (!versionId || versionId <= 0 || item.modelId <= 0) return
      if (!beginBusy(item.modelId)) return
      setMessage(null)
      holdAllowedUntilLeave(item)
      try {
        if (typeof window.api.allowVersion === 'function') {
          await window.api.allowVersion({ modelId: item.modelId, versionId })
        }
        setMessage(t('gallery.unbanned', { name: item.versionName || modelNameText(item.modelName, t) }))
      } catch (err) {
        setTemporaryAllowedByKey((prev) => {
          const next = new Map(prev)
          next.delete(exclusionItemKey(item))
          return next
        })
        setMessage(ipcErrorText(t, locale, err))
      } finally {
        endBusy(item.modelId)
      }
    },
    [beginBusy, endBusy, holdAllowedUntilLeave, t, locale]
  )

  const allowTagSkip = useCallback(
    async (modelId: number) => {
      const item =
        workingItems.find((m) => m.modelId === modelId && isTagSkipKind(m.kind)) ??
        items.find((m) => m.modelId === modelId && isTagSkipKind(m.kind))
      if (!beginBusy(modelId)) return
      setMessage(null)
      if (item) holdAllowedUntilLeave(item)
      try {
        const result = await window.api.allowTagSkip(modelId)
        if (result.queued) setMessage(t('missingTab.unbanQueued'))
      } catch (err) {
        if (item) {
          setTemporaryAllowedByKey((prev) => {
            const next = new Map(prev)
            next.delete(exclusionItemKey(item))
            return next
          })
        }
        setMessage(err instanceof Error ? err.message : String(err))
      } finally {
        endBusy(modelId)
      }
    },
    [items, workingItems, beginBusy, endBusy, holdAllowedUntilLeave, t]
  )

  /** Lift a Forget decision only; deleted files are not restored and nothing is queued. */
  const unforget = useCallback(
    async (item: ExclusionReviewItem) => {
      if (item.kind !== 'forgotten' || item.modelId <= 0) return
      const name = forgottenTitle(item, t)
      const version = forgottenVersionLabel(item) ?? null
      if (!beginBusy(item.modelId)) return
      setMessage(null)
      // Same hold as Unban: the card stays (dimmed) until leaving Missing.
      holdAllowedUntilLeave(item)
      const undoHold = () =>
        setTemporaryAllowedByKey((prev) => {
          const next = new Map(prev)
          next.delete(exclusionItemKey(item))
          return next
        })
      try {
        // An absent versionId is the whole model; never send versionId: undefined/null.
        const result = await window.api.unforget(
          item.versionId != null && item.versionId > 0
            ? { modelId: item.modelId, versionId: item.versionId }
            : { modelId: item.modelId }
        )
        if (result?.unforgotten) {
          setMessage(version
            ? t('missingTab.unforgotVersionMsg', { version, name })
            : t('missingTab.unforgotMsg', { name }))
        } else {
          undoHold()
          setMessage(t('missingTab.unforgetNoChange'))
        }
      } catch (err) {
        undoHold()
        // Never show the raw IPC error text; a running Forget gets its own hint.
        const raw = err instanceof Error ? err.message : String(err)
        setMessage(/in progress/i.test(raw) ? t('missingTab.unforgetBusy') : t('missingTab.unforgetFailed'))
      } finally {
        endBusy(item.modelId)
      }
    },
    [beginBusy, endBusy, holdAllowedUntilLeave, t]
  )

  const forget = (item: ExclusionReviewItem) => requestForget({
    modelId: item.modelId, versionId: item.versionId && item.versionId > 0 ? item.versionId : undefined,
    modelName: item.modelName, versionName: item.versionName
  })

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

  const openTagInFolders = useCallback(
    (civitaiTag: string, item?: ExclusionReviewItem) => {
      const trimmed = civitaiTag.trim()
      if (!trimmed) return
      if (fastTagMode && item && canFastTagAllow(item.kind) && onSaveTagRules) {
        setQuickAssignTarget({ item, initialTag: trimmed })
        return
      }
      if (onOpenTagFolders) {
        onOpenTagFolders(trimmed)
        return
      }
      applySideFilter({ type: 'blockedTag', tag: trimmed })
    },
    [fastTagMode, onOpenTagFolders, onSaveTagRules, applySideFilter]
  )

  const closeQuickAssign = useCallback(() => {
    setQuickAssignTarget(null)
  }, [])

  const allowItemWithRouting = useCallback(
    async (item: ExclusionReviewItem, routingTag: string) => {
      const tag = routingTag.trim()
      const stub = {
        versionId: item.versionId,
        modelName: item.modelName,
        modelType: item.modelType,
        baseModel: item.baseModel,
        author: item.author,
        previewUrl: item.previewUrl,
        tags: item.tags,
        sourceDomain: item.sourceDomain,
        routingTag: tag || undefined
      }
      let result: { queued?: boolean } | undefined
      if (item.kind === 'bannedManual') {
        result = await window.api.unbanModel(item.modelId, stub)
      } else if (isTagSkipKind(item.kind)) {
        result = await window.api.allowTagSkip(item.modelId, stub)
      } else if (item.kind === 'excludedVersion') {
        const versionId = item.versionId
        if (!versionId || versionId <= 0) return
        if (typeof window.api.allowVersion === 'function') {
          await window.api.allowVersion({ modelId: item.modelId, versionId })
        }
        if (tag) {
          await window.api.enqueueDownload(
            {
              modelId: item.modelId,
              versionId,
              routingTag: tag,
              sourceDomain: item.sourceDomain
            },
            {
              modelName: item.modelName,
              modelType: item.modelType,
              author: item.author,
              previewUrl: item.previewUrl,
              civitaiTags: item.tags,
              routingTag: tag,
              manual: true
            }
          )
          result = { queued: true }
        }
      }
      // Belt-and-suspenders: pin folder on the queue row (covers Unsorted race / existing rows).
      const versionId = item.versionId
      if (tag && versionId && versionId > 0) {
        await window.api.setDownloadRouting(versionId, tag)
      }
      return result
    },
    []
  )

  const assignFolderForMissing = useCallback(
    (folderTag: string, linkedModelTags: string[]) => {
      if (!onSaveTagRules || !quickAssignTarget) return
      const tagName = folderTag.trim()
      if (!tagName) return
      const { item } = quickAssignTarget
      setAssignBusy(true)
      setMessage(null)
      holdAllowedUntilLeave(item)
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
          const ownedIds = inventory
            .filter((r) => r.modelId === item.modelId && r.modelId > 0)
            .map((r) => r.versionId)
          if (ownedIds.length > 0) {
            await window.api.assignTag(ownedIds, tagName, { lockRouting: true })
          }
          if (canFastTagAllow(item.kind)) {
            const result = await allowItemWithRouting(item, tagName)
            if (
              result &&
              typeof result === 'object' &&
              'queued' in result &&
              result.queued
            ) {
              setMessage(t('missingTab.unbanQueued'))
            } else {
              setMessage(t('missingTab.fastTagAllowDone', { tag: tagName }))
            }
          } else {
            setMessage(t('modelDetail.assignModelToTagDone', { tag: tagName }))
          }
          setSessionAssignedRoutingByKey((prev) => {
            const next = new Map(prev)
            next.set(exclusionItemKey(item), tagName)
            return next
          })
          setQuickAssignTarget(null)
        } catch (err) {
          setTemporaryAllowedByKey((prev) => {
            const next = new Map(prev)
            next.delete(exclusionItemKey(item))
            return next
          })
          setMessage(ipcErrorText(t, locale, err))
        } finally {
          setAssignBusy(false)
        }
      })()
    },
    [
      onSaveTagRules,
      quickAssignTarget,
      tagRules,
      inventory,
      holdAllowedUntilLeave,
      allowItemWithRouting,
      t,
      locale
    ]
  )

  const openDetails = useCallback(
    (item: ExclusionReviewItem) => {
      const owned = inventory.filter((r) => r.modelId === item.modelId && r.modelId > 0)
      const sessionRouting =
        sessionAssignedRoutingByKey.get(exclusionItemKey(item))?.trim() ||
        (item.versionId ? queueRoutingByVersionId.get(item.versionId) : undefined)
      // Prefer the exact version from this Missing row when it is still in the library.
      const matchingOwned =
        item.versionId && item.versionId > 0
          ? owned.find((r) => r.versionId === item.versionId)
          : undefined
      if (matchingOwned) {
        onOpenModelDetail?.({
          kind: 'library',
          record: sessionRouting
            ? { ...matchingOwned, routingTag: sessionRouting, routingLocked: true }
            : matchingOwned,
          siblingRecords: owned,
          domain: item.sourceDomain
        })
        return
      }
      // Banned / excluded version is gone from disk (or never owned) — open THAT version via
      // browse detail. Do not fall back to a sibling owned version (wrong Version ID).
      if (item.versionId && item.versionId > 0) {
        onOpenModelDetail?.({
          kind: 'browse',
          modelId: item.modelId,
          versionId: item.versionId,
          name: item.modelName,
          previewUrl: item.previewUrl,
          domain: item.sourceDomain,
          preferredRoutingTag: sessionRouting
        })
        return
      }
      // No version on the exclusion stub — library sibling is the best local fallback.
      if (owned.length > 0) {
        const preferred = owned[0]!
        onOpenModelDetail?.({
          kind: 'library',
          record: sessionRouting
            ? { ...preferred, routingTag: sessionRouting, routingLocked: true }
            : preferred,
          siblingRecords: owned,
          domain: item.sourceDomain
        })
        return
      }
      onOpenModelDetail?.({
        kind: 'browse',
        modelId: item.modelId,
        versionId: 0,
        name: item.modelName,
        previewUrl: item.previewUrl,
        domain: item.sourceDomain,
        preferredRoutingTag: sessionRouting
      })
    },
    [inventory, onOpenModelDetail, sessionAssignedRoutingByKey, queueRoutingByVersionId]
  )

  const kindLabel = (kind: ExclusionKind): string => {
    if (kind === 'bannedManual') return t('missingTab.kindBannedManual')
    if (kind === 'bannedByTag') return t('missingTab.kindBannedByTag')
    if (kind === 'pausedByTag') return t('missingTab.kindPausedByTag')
    if (kind === 'forgotten') return t('missingTab.kindForgotten')
    if (kind === 'excludedVersion') return t('missingTab.kindExcludedVersion')
    return t('missingTab.kindMissing')
  }

  const hideSeenRelevant =
    sideFilter.type === 'banPauseReview' || sideFilter.type === 'sessionBanPause'
  const hideBannedRelevant =
    sideFilter.type === 'banPauseReview' || sideFilter.type === 'sessionBanPause'
  const hidePausedRelevant =
    sideFilter.type === 'banPauseReview' || sideFilter.type === 'sessionBanPause'
  // A usable Hide banned / Hide paused is highlighted in every view, as in Ban/pause review; usable =
  // the current view has a row it would hide.
  const hideBannedHighlighted = headerToggleAvailability.hideBanned
  const hidePausedHighlighted = headerToggleAvailability.hidePaused

  // The toolbar on PageToolbar (the page's classes and order, and its direction button).
  const toolbar = (
    <div className="gallery-panel-head library-panel-head">
      <PageToolbar
        className="library-results-title-row"
        search={{
          value: search,
          onChange: setSearch,
          placeholder: t('missingTab.searchPlaceholder'),
          className: 'library-model-search'
        }}
        filters={
          <>
            <label
              className={`checkbox-field missing-hide-banned${
                hideBannedHighlighted ? ' is-filter-relevant' : ''
              }${!headerToggleAvailability.hideBanned ? ' is-unavailable' : ''}`}
              title={
                !headerToggleAvailability.hideBanned
                  ? t('common.filterToggleEmpty')
                  : hideBannedRelevant
                    ? t('missingTab.hideBannedFilterHint')
                    : undefined
              }
            >
              {/* An unavailable toggle hides nothing, so it shows off (also before the auto switch-off). */}
              <input
                type="checkbox"
                checked={effectiveHideBanned}
                disabled={!headerToggleAvailability.hideBanned}
                onChange={(e) => onHideBannedChange(e.target.checked)}
              />
              {t('missingTab.hideBanned')}
            </label>
            <label
              className={`checkbox-field missing-hide-paused${
                hidePausedHighlighted ? ' is-filter-relevant' : ''
              }${!headerToggleAvailability.hidePaused ? ' is-unavailable' : ''}`}
              title={
                !headerToggleAvailability.hidePaused
                  ? t('common.filterToggleEmpty')
                  : hidePausedRelevant
                    ? t('missingTab.hidePausedFilterHint')
                    : undefined
              }
            >
              <input
                type="checkbox"
                checked={effectiveHidePaused}
                disabled={!headerToggleAvailability.hidePaused}
                onChange={(e) => onHidePausedChange(e.target.checked)}
              />
              {t('missingTab.hidePaused')}
            </label>
            <label
              className={`checkbox-field missing-hide-missing${
                !headerToggleAvailability.hideMissing ? ' is-unavailable' : ''
              }`}
              title={
                !headerToggleAvailability.hideMissing
                  ? t('common.filterToggleEmpty')
                  : t('missingTab.hideMissingHint')
              }
            >
              <input
                type="checkbox"
                checked={effectiveHideMissing}
                disabled={!headerToggleAvailability.hideMissing}
                onChange={(e) => onHideMissingChange(e.target.checked)}
              />
              {t('missingTab.hideMissing')}
            </label>
            <label
              className={`checkbox-field missing-hide-seen${
                hideSeenHighlighted ? ' is-filter-relevant' : ''
              }`}
              title={
                hideSeenRelevant
                    ? t('missingTab.hideSeenFilterHint')
                    : t('missingTab.hideSeenHint')
              }
            >
              <input
                type="checkbox"
                checked={hideSeen}
                onChange={(e) => onHideSeenChange(e.target.checked)}
              />
              {t('missingTab.hideSeen')}
            </label>
          </>
        }
        modes={
          <>
            <button
              type="button"
              className={`btn-sm browse-ban-toggle ${markSeenMode ? 'browse-ban-toggle-on' : 'browse-ban-toggle-off'}`}
              onClick={() => setMarkSeenMode((v) => !v)}
              title={t('missingTab.markSeenModeTitle')}
              aria-pressed={markSeenMode}
            >
              {markSeenMode ? t('missingTab.markSeenModeOn') : t('missingTab.markSeenModeOff')}
            </button>
            <button
              type="button"
              className={`btn-sm browse-ban-toggle ${forgetFunctionMode ? 'browse-ban-toggle-on' : 'browse-ban-toggle-off'}`}
              onClick={() => setForgetFunctionMode((v) => !v)}
              title={t('missingTab.forgetModeTitle')}
              aria-pressed={forgetFunctionMode}
            >
              {forgetFunctionMode ? t('missingTab.forgetModeOn') : t('missingTab.forgetModeOff')}
            </button>
            {onFastTagModeChange ? (
              <button
                type="button"
                className={`btn-sm browse-ban-toggle ${fastTagMode ? 'browse-ban-toggle-on' : 'browse-ban-toggle-off'}`}
                onClick={() => onFastTagModeChange(!fastTagMode)}
                title={t('missingTab.fastTagModeTitle')}
                aria-pressed={fastTagMode}
              >
                {fastTagMode ? t('gallery.fastTagModeOn') : t('gallery.fastTagModeOff')}
              </button>
            ) : null}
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
          title: sortMode === 'recent' ? t('listSort.recentHintMissing') : undefined,
          selectClassName: sortMode !== 'recent' ? 'filtered' : undefined,
          selectTitle: t('listSort.label'),
          value: sortMode,
          options: MISSING_SORT_OPTIONS.map((key) => ({ value: key, label: t(`listSort.${key}`) })),
          onChange: (value) => setSortMode(normalizeMissingSort(value)),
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

  const cardGrid = (
    <>
      <p className="muted missing-tab-message" role="status" aria-live="polite">{message || '\u00a0'}</p>
      {listLoading && !items.length ? (
        <CardGridSkeleton />
      ) : !filtered.length ? (
        <EmptyState>
          {items.length === 0
            ? t('missingTab.emptyLead')
            : hideMissing &&
                kindFilter === 'all' &&
                sideFilter.type === 'all' &&
                !modelTypeFilter &&
                counts.missing > 0 &&
                counts.bannedManual +
                  counts.bannedByTag +
                  counts.pausedByTag +
                  counts.excludedVersion ===
                  0
              ? t('missingTab.emptyHiddenMissing', { missing: counts.missing })
              : (effectiveHideBanned || effectiveHidePaused) &&
                  kindFilter === 'all' &&
                  sideFilter.type === 'all' &&
                  !modelTypeFilter &&
                  counts.missing === 0 &&
                  hiddenByDefaultCount > 0
                ? t('missingTab.emptyHiddenBanned', {
                    banned: hiddenByDefaultCount
                  })
                : t('missingTab.emptyFiltered')}
        </EmptyState>
      ) : (
        <>
          <div ref={resultsTopRef} className="results-page-anchor" aria-hidden />
          <div ref={cardGridRef} className="gallery-grid status-card-grid">
            {visibleItems.map((item) => {
            const itemKey = exclusionItemKey(item)
            const temporaryAllowed = temporaryAllowedByKey.has(itemKey)
            if (item.kind === 'forgotten') {
              // The kept name, version name and local preview copy only (main never sends a link): no preview
              // fetch, details, Civitai link, context menu or Forget.
              const forgottenVersion = forgottenVersionLabel(item)
              return (
                <StatusModelCard
                  key={itemKey}
                  cardPage="missing"
                  cardFocus="roving"
                  preserveHeight={temporaryAllowed}
                  className={temporaryAllowed ? 'pending-card-temporary' : 'missing-card-forgotten'}
                  title={forgottenTitle(item, t)}
                  previewUrl={forgottenPreviewPath(item)}
                  previewUnavailable={!forgottenPreviewPath(item)}
                  meta={
                    <ModelCardInfo
                      statusChips={
                        <span className="missing-kind-badge">
                          {temporaryAllowed ? t('missingTab.allowedBadge') : kindLabel(item.kind)}
                        </span>
                      }
                    >
                      <div className="muted status-card-detail">
                        {forgottenVersion
                          ? t('missingTab.forgottenVersion', { version: forgottenVersion })
                          : t('missingTab.forgottenWholeModel')}
                      </div>
                      <div className="muted status-card-detail">
                        {t('missingTab.whenLine', { when: formatWhen(item.at) })}
                      </div>
                    </ModelCardInfo>
                  }
                  actions={
                    temporaryAllowed ? null : (
                      <button
                        type="button"
                        className="btn-sm"
                        disabled={isBusy(item.modelId)}
                        onClick={() => void unforget(item)}
                        title={t('missingTab.unforgetHint')}
                      >
                        {t('missingTab.unforget')}
                      </button>
                    )
                  }
                />
              )
            }
            const sessionDimmed = sessionDimmedKeys.has(itemKey)
            const status: MissingModelStatus | undefined = item.status
            const isBanSeen =
              !temporaryAllowed &&
              isExclusionSeen(item)
            const pendingSeen =
              !temporaryAllowed &&
              markSeenMode &&
              canMarkExclusionSeen(item.kind) &&
              !banSeenByModelId[item.modelId]
            const cardClass = [
              temporaryAllowed || sessionDimmed
                ? 'pending-card-temporary'
                : item.kind === 'missing'
                ? status === 'unavailable'
                  ? 'missing-card-unavailable'
                  : 'missing-card-suspect'
                : item.kind === 'bannedManual' || item.kind === 'excludedVersion'
                  ? 'missing-card-banned-manual'
                  : item.kind === 'pausedByTag'
                    ? 'missing-card-paused-tag'
                    : 'missing-card-banned-tag',
              item.fromEarlyAccess ? 'is-from-early-access' : '',
              !temporaryAllowed &&
              !sessionDimmed &&
              item.kind !== 'bannedManual' &&
              item.kind !== 'excludedVersion' &&
              item.acknowledged
                ? 'is-acknowledged'
                : !temporaryAllowed &&
                    !sessionDimmed &&
                    item.kind !== 'bannedManual' &&
                    item.kind !== 'excludedVersion'
                  ? 'is-new-missing'
                  : '',
              isBanSeen ? 'is-ban-seen' : ''
            ]
              .filter(Boolean)
              .join(' ')
            const owned = ownedPrimaryByModel.get(item.modelId)
            const sessionRouting = sessionAssignedRoutingByKey.get(itemKey)?.trim()
            const queueRouting =
              item.versionId && item.versionId > 0
                ? queueRoutingByVersionId.get(item.versionId)
                : undefined
            const effectiveRouting =
              sessionRouting ||
              owned?.routingTag?.trim() ||
              queueRouting ||
              ''
            const folderLabel = shortCardFolderLabel(
              effectiveRouting || undefined,
              owned?.baseModel || item.baseModel,
              tagRules,
              loraFolder,
              checkpointFolder,
              { outputFolder: owned?.outputFolder }
            )
            const assignedLeadLabel = (folderLabel || effectiveRouting || '').trim() || null
            const isManualLead = Boolean(owned?.routingLocked || sessionRouting)
            const tagRoleOpts = {
              routingTag: effectiveRouting || undefined,
              folderLabel,
              tagRules
            }
            const cardTags = expandCivitaiTagNames(item.tags)
            const visibleTags = sortTagsByFolderRole(
              (assignedLeadLabel
                ? cardTags.filter((tag) => {
                    const role = cardTagFolderRole(tag, tagRoleOpts)
                    if (role === 'final') return false
                    return tag.trim().toLowerCase() !== assignedLeadLabel.toLowerCase()
                  })
                : cardTags
              ).filter((tag) => !tagVisibility.isHidden(tag)),
              tagRoleOpts
            )
            const shownTags = visibleTags.slice(0, 8)
            const overflowTags = visibleTags.slice(8)
            const extraTagCount = overflowTags.length
            const versionId = item.versionId ?? owned?.versionId ?? 0
            const previewTrackKey = modelCardPreviewTrackKey({
              modelId: item.modelId,
              versionId
            })
            const browseCard = versionId > 0 ? browseCards[versionId] : undefined
            const versionLabel =
              (item.versionName ?? '').trim() ||
              (browseCard?.versionName ?? '').trim() ||
              (owned?.versionName ?? '').trim() ||
              (versionId > 0 ? `v${versionId}` : '')
            const showKindChip =
              temporaryAllowed ||
              item.kind === 'missing' ||
              item.kind === 'bannedManual' ||
              item.kind === 'excludedVersion'
            const previewSource = exclusionCardPreviewSource(item, {
              localPreviewPath: localPreviewByModelId.get(item.modelId),
              owned,
              browseCard
            })
            const cardThumb = resolveModelCardThumb(
              previewSource,
              previewTrackKey !== 0 ? previewOverrides[previewTrackKey] : undefined,
              browseCard
            )
            const videoAvailability = videoPreviewAvailabilityFor(
              previewSource,
              previewTrackKey !== 0 ? previewOverrides[previewTrackKey] : undefined
            )
            const nsfwFields = resolveMissingNsfw(item)
            const ratingInfo = describeNsfwRatingForCard(
              nsfwFields.nsfw ?? browseCard?.nsfw ?? owned?.isNsfw,
              nsfwFields.nsfwLevel ?? browseCard?.nsfwLevel ?? owned?.nsfwLevel
            )
            return (
              <StatusModelCard
                key={`${item.kind}:${item.modelId}:${item.versionId ?? 0}`}
                preserveHeight={temporaryAllowed || sessionDimmed}
                className={cardClass}
                dataBanSeenPending={pendingSeen ? item.modelId : undefined}
                onPointerEnter={
                  pendingSeen ? (e) => armBanSeenOnEnter(item.modelId, e) : undefined
                }
                onPointerLeave={
                  pendingSeen
                    ? (e) => tryMarkBanSeenOnSideLeave(item.modelId, e)
                    : undefined
                }
                onContextMenu={(e) => openContextMenu(e, item)}
                title={item.modelName}
                badges={
                  ratingInfo ? <RatingBadge rating={ratingInfo} className="gallery-card-rating" /> : undefined
                }
                previewUrl={cardThumb.urls[0]}
                previewUrls={cardThumb.urls}
                previewUnavailable={cardThumb.unavailable}
                videoUrl={cardThumb.videoUrl}
                videoPreviews={browseVideoPreviews}
                videoAvailability={videoAvailability}
                videoFetch={previewSource}
                previewVersionId={previewTrackKey !== 0 ? previewTrackKey : undefined}
                previewLoading={
                  previewTrackKey === 0 || previewViewport.ids.has(previewTrackKey)
                    ? 'eager'
                    : 'lazy'
                }
                onPreviewAllFailed={
                  previewTrackKey !== 0
                    ? () => markPreviewBroken(previewTrackKey)
                    : undefined
                }
                cardPage="missing"
                cardFocus="roving"
                cardActions={{
                  details: onOpenModelDetail ? () => openDetails(item) : undefined,
                  seen: pendingSeen ? () => queueBanSeen(item.modelId) : undefined
                }}
                titleActions={
                  <>
                    {onOpenModelDetail && (
                      <CardDetailButton
                        title={t('gallery.modelDetails')}
                        onClick={(e) => {
                          e.stopPropagation()
                          openDetails(item)
                        }}
                      />
                    )}
                    {item.pageUrl ? (
                      <CardWebButton
                        title={t('gallery.openOnCivitai')}
                        onClick={(e) => {
                          e.stopPropagation()
                          void window.api.openExternal(item.pageUrl!)
                        }}
                      />
                    ) : null}
                    {!temporaryAllowed && forgetFunctionMode ? (
                      <CardBanButton
                        className="electron-no-drag"
                        disabled={isBusy(item.modelId)}
                        onClick={(e) => {
                          e.stopPropagation()
                          forget(item)
                        }}
                        title={t('missingTab.forgetHint')}
                        ariaLabel={t('modelActions.forget')}
                      />
                    ) : null}
                  </>
                }
                meta={
                  <ModelCardInfo
                    baseModel={item.baseModel}
                    modelType={item.modelType}
                    downloadCount={item.downloadCount}
                    thumbsUpCount={item.thumbsUpCount}
                    authorLine={item.author || undefined}
                    versionName={versionLabel || undefined}
                    versionSource={{
                      modelName: item.modelName,
                      versionName: versionLabel || undefined,
                      baseModel: item.baseModel
                    }}
                    statusChips={
                      temporaryAllowed ? (
                        <span className="missing-kind-badge">{t('missingTab.allowedBadge')}</span>
                      ) : showKindChip ? (
                        <span className="missing-kind-badge">{kindLabel(item.kind)}</span>
                      ) : undefined
                    }
                  >
                    {item.kind === 'missing' && !temporaryAllowed ? (
                      <>
                        <div className="muted status-card-detail">
                          ID #{item.modelId}
                          {item.versionId ? ` · v${item.versionId}` : ''}
                          {item.sourceDomain ? ` · ${item.sourceDomain}` : ''}
                          {item.hitCount != null ? ` · ×${item.hitCount}` : ''}
                        </div>
                        <div className="muted status-card-detail">
                          {t('missingTab.whenLine', { when: formatWhen(item.at) })}
                        </div>
                      </>
                    ) : (
                      <>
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
                                      owned?.routingTag || assignedLeadLabel,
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
                              const paused = isPausedOnlyModelTag(tag, hiddenTags, bannedTags)
                              const roleTitle =
                                role === 'final'
                                  ? t('gallery.tagRoleFinalHint', { tag })
                                  : role === 'finalAlias'
                                    ? t('gallery.tagRoleFinalAliasHint', { tag })
                                    : role === 'mapped'
                                    ? owned?.routingTag?.trim()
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
                                routingTag={owned?.routingTag}
                                folderLabel={folderLabel}
                                tagRules={tagRules}
                                bannedTags={bannedTags}
                                pausedTags={hiddenTags}
                                onTagClick={(tag) => openTagInFolders(tag, item)}
                              />
                            ) : null}
                          </div>
                        ) : null}
                      </>
                    )}
                  </ModelCardInfo>
                }
                actions={
                  temporaryAllowed ? null : (
                  <>
                    {/* In Mark-seen mode a card that can be marked shows a visible Mark seen button
                        first (side-leave, S and the menu item stay). */}
                    {pendingSeen ? (
                      <button type="button" className="btn-sm" onClick={() => queueBanSeen(item.modelId)}>
                        {t('missingTab.markSeen')}
                      </button>
                    ) : null}
                    {item.kind === 'bannedManual' ? (
                      <button
                        type="button"
                        className="btn-sm"
                        disabled={isBusy(item.modelId)}
                        onClick={() => void unban(item.modelId)}
                        title={t('missingTab.unbanHint')}
                      >
                        {t('missingTab.unban')}
                      </button>
                    ) : null}
                    {item.kind === 'excludedVersion' ? (
                      <button
                        type="button"
                        className="btn-sm"
                        disabled={isBusy(item.modelId)}
                        onClick={() => void allowExcludedVersion(item)}
                        title={t('modelActions.banHint')}
                      >
                        {t('modelActions.unban')}
                      </button>
                    ) : null}
                    {isTagSkipKind(item.kind) ? (
                      <button
                        type="button"
                        className="btn-sm"
                        disabled={isBusy(item.modelId)}
                        onClick={() => void allowTagSkip(item.modelId)}
                        title={t('missingTab.allowTagSkipHint')}
                      >
                        {t('missingTab.allow')}
                      </button>
                    ) : null}
                    {item.kind === 'missing' && !item.acknowledged ? (
                      <button
                        type="button"
                        className="btn-sm primary"
                        disabled={isBusy(item.modelId)}
                        onClick={() => void acknowledge(item)}
                        title={t('missingTab.confirmHint')}
                      >
                        {t('missingTab.confirm')}
                      </button>
                    ) : null}
                  </>
                  )
                }
              />
            )
          })}
          </div>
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
        </>
      )}
      {effectiveHideBanned &&
      effectiveHidePaused &&
      sideFilter.type === 'all' &&
      kindFilter === 'all' &&
      !modelTypeFilter &&
      hiddenByDefaultCount > 0 &&
      !filtered.length ? (
        <button
          type="button"
          className="btn-sm"
          onClick={() => {
            setHideBanned(false)
            setHidePaused(false)
            reportHide({ hideBanned: false, hidePaused: false })
          }}
        >
          {t('missingTab.showBanned')}
        </button>
      ) : null}
    </>
  )

  return (
    <div className="panel status-tab-panel missing-tab-panel">
      {toolbar}
      <div className="gallery-layout missing-gallery-layout">
        <div className="gallery-body-row">
          <div className="gallery-main">
            <div className="gallery-panel">
              <div ref={mainScrollRef} className="gallery-main-scroll missing-main-scroll">
                {cardGrid}
              </div>
            </div>
          </div>

          {sidebarExpanded ? (
          <aside className="tag-sidebar">
          <div className="tag-sidebar-head">
            <div className="tag-sidebar-head-row">
              <h3>
                {t('missingTab.sidebarTitle')}
                <span className="muted tag-count-inline" title={t('missingTab.banReviewHint')}>
                  {t('missingTab.banReviewSummary', {
                    unseen: unseenBanCount,
                    seen: seenBanCount,
                    total: reviewableBanCount
                  })}
                </span>
              </h3>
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
          </div>

          <div className="tag-sidebar-scroll">
            <button
              type="button"
              className={`sidebar-tag ${
                sideFilter.type === 'all' && kindFilter === 'all' && !modelTypeFilter ? 'active' : ''
              }`}
              onClick={() => applyKindFilter('all')}
            >
              <span className="tag-name">{t('missingTab.sidebarAll')}</span>
              <span className="muted tag-count-inline">
                {sideFilter.type === 'all' && kindFilter === 'all' && !modelTypeFilter
                  ? filterAllCount
                  : counts.all}
              </span>
            </button>

            <button
              type="button"
              className={`sidebar-tag ${
                kindFilter === 'missing' && sideFilter.type === 'all' ? 'active' : ''
              }`}
              onClick={() => applyKindFilter('missing')}
              title={t('missingTab.missingCountHint', {
                total: counts.missing,
                unseen: counts.missingUnseen,
                seen: counts.missing - counts.missingUnseen
              })}
            >
              <span className="tag-name">{t('missingTab.filterMissing')}</span>
              <span className="muted tag-count-inline">{counts.missing}</span>
            </button>

            <button
              type="button"
              className={`sidebar-tag ${sideFilterActive({ type: 'banPauseReview' }) ? 'active' : ''}`}
              onClick={() => applySideFilter({ type: 'banPauseReview' })}
              title={t('missingTab.banPauseReviewHint')}
            >
              <span className="tag-name">{t('missingTab.banPauseReview')}</span>
              <span className="muted tag-count-inline">{reviewableBanCount}</span>
            </button>

            <button
              type="button"
              className={`sidebar-tag ${sideFilterActive({ type: 'sessionBanPause' }) ? 'active' : ''}`}
              onClick={() => applySideFilter({ type: 'sessionBanPause' })}
              title={t('missingTab.sessionBanPauseHint')}
            >
              <span className="tag-name">{t('missingTab.sessionBanPause')}</span>
              <span className="muted tag-count-inline">{sessionBanPauseCount}</span>
            </button>

            <button
              type="button"
              className={`sidebar-tag ${
                kindFilter === 'bannedManual' && sideFilter.type === 'all' ? 'active' : ''
              }`}
              onClick={() => applyKindFilter('bannedManual')}
            >
              <span className="tag-name">{t('missingTab.filterBannedManual')}</span>
              <span className="muted tag-count-inline">{counts.bannedManual}</span>
            </button>
            <button
              type="button"
              className={`sidebar-tag ${
                kindFilter === 'excludedVersion' && sideFilter.type === 'all' ? 'active' : ''
              }`}
              onClick={() => applyKindFilter('excludedVersion')}
            >
              <span className="tag-name">{t('missingTab.filterExcludedVersion')}</span>
              <span className="muted tag-count-inline">{counts.excludedVersion}</span>
            </button>
            <button
              type="button"
              className={`sidebar-tag ${
                kindFilter === 'bannedByTag' && sideFilter.type === 'all' ? 'active' : ''
              }`}
              onClick={() => applyKindFilter('bannedByTag')}
            >
              <span className="tag-name">{t('missingTab.filterBannedByTag')}</span>
              <span className="muted tag-count-inline">{counts.bannedByTag}</span>
            </button>
            <button
              type="button"
              className={`sidebar-tag ${
                kindFilter === 'pausedByTag' && sideFilter.type === 'all' ? 'active' : ''
              }`}
              onClick={() => applyKindFilter('pausedByTag')}
            >
              <span className="tag-name">{t('missingTab.filterPausedByTag')}</span>
              <span className="muted tag-count-inline">{counts.pausedByTag}</span>
            </button>
            <button
              type="button"
              className={`sidebar-tag ${
                kindFilter === 'forgotten' && sideFilter.type === 'all' ? 'active' : ''
              }`}
              onClick={() => applyKindFilter('forgotten')}
              title={t('missingTab.filterForgottenHint')}
            >
              <span className="tag-name">{t('missingTab.filterForgotten')}</span>
              <span className="muted tag-count-inline">{counts.forgotten}</span>
            </button>
            {typeCounts.length > 0 ? (
              <>
                <h4 className="sidebar-section-title">{t('missingTab.sidebarTypes')}</h4>
                {typeCounts.map(([name, count]) => (
                  <button
                    key={name}
                    type="button"
                    className={`sidebar-tag ${modelTypeFilterActive(name) ? 'active' : ''}`}
                    onClick={() => applyModelTypeFilter(name)}
                  >
                    <span className="tag-name">{name}</span>
                    <span className="muted tag-count-inline">{count}</span>
                  </button>
                ))}
              </>
            ) : null}

            {baseModelOptions.length > 0 ? (
              <>
                <h4 className="sidebar-section-title">{t('gallery.baseModels')}</h4>
                {baseModelOptions.slice(0, 40).map(({ name, count }) => (
                  <button
                    key={name}
                    type="button"
                    className={`sidebar-tag ${
                      baseModelFilter && baseModelsMatch(baseModelFilter, name) ? 'active' : ''
                    }`}
                    onClick={() => chooseBaseModel(name)}
                  >
                    <span className="tag-name">{name}</span>
                    <span className="muted tag-count-inline">{count}</span>
                  </button>
                ))}
              </>
            ) : null}

            {banDayCounts.length > 0 && (
              <>
                <h4 className="sidebar-section-title">{t('missingTab.bannedByDate')}</h4>
                <div className="sidebar-date-presets">
                  <button
                    type="button"
                    className={`btn-sm ${
                      sideFilterActive({ type: 'byDate', day: localDayKey() }) ? 'primary' : ''
                    }`}
                    onClick={() => applyDatePreset({ type: 'byDate', day: localDayKey() })}
                  >
                    {t('missingTab.bannedToday')}
                  </button>
                  <button
                    type="button"
                    className={`btn-sm ${
                      sideFilterActive({
                        type: 'byDate',
                        day: shiftDayKey(localDayKey(), -1)
                      })
                        ? 'primary'
                        : ''
                    }`}
                    onClick={() =>
                      applyDatePreset({
                        type: 'byDate',
                        day: shiftDayKey(localDayKey(), -1)
                      })
                    }
                  >
                    {t('missingTab.bannedYesterday')}
                  </button>
                  <button
                    type="button"
                    className={`btn-sm ${
                      sideFilter.type === 'byDateRange' &&
                      sideFilter.from === shiftDayKey(localDayKey(), -6) &&
                      sideFilter.to === localDayKey()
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
                    {t('missingTab.bannedLast7Days')}
                  </button>
                </div>
                <SidebarDownloadCalendar
                  from={calendarFrom}
                  to={calendarTo}
                  daysWithCounts={banCountByDay}
                  onPickDay={applyCalendarDay}
                  rangeHintKey="missingTab.calendarRangeHint"
                />
                {selectedDateBanCount != null ? (
                  <p className="sidebar-date-download-count muted">
                    {t('missingTab.bansInSelection', { count: selectedDateBanCount })}
                  </p>
                ) : null}
              </>
            )}

            <div className="sidebar-collapsible">
              <button
                type="button"
                className="sidebar-section-toggle"
                aria-expanded={sectionOpen.policyTags}
                onClick={() =>
                  setSectionOpen((s) => ({ ...s, policyTags: !s.policyTags }))
                }
              >
                <span className="sidebar-section-chevron" aria-hidden>
                  {sectionOpen.policyTags ? '▼' : '▶'}
                </span>
                <span className="sidebar-section-toggle-label">
                  {t('missingTab.policyTagsSection')}
                </span>
              </button>
              {sectionOpen.policyTags ? (
                <>
                  <p className="muted sidebar-hint sidebar-hint-compact">
                    {t('missingTab.policyTagsHint')}
                  </p>
                  <input
                    type="search"
                    className="sidebar-tag-search"
                    value={tagSearch}
                    onChange={(e) => setTagSearch(e.target.value)}
                    placeholder={t('missingTab.blockedTagsSearch')}
                    aria-label={t('missingTab.blockedTagsSearch')}
                  />
                  {filteredBlockedTags.map(({ name, count }) => (
                    <button
                      key={name}
                      type="button"
                      className={`sidebar-tag ${
                        sideFilterActive({ type: 'blockedTag', tag: name }) ? 'active' : ''
                      }`}
                      title={t('missingTab.blockedTagFilter', { tag: name })}
                      onClick={() => {
                        if (sideFilterActive({ type: 'blockedTag', tag: name })) {
                          clearSideFilter()
                        } else {
                          applySideFilter({ type: 'blockedTag', tag: name })
                        }
                      }}
                    >
                      <span className="tag-name">{name}</span>
                      <span className="muted tag-count-inline">{count}</span>
                    </button>
                  ))}
                  {!filteredBlockedTags.length ? (
                    <p className="muted sidebar-hint sidebar-hint-compact">
                      {t('missingTab.blockedTagsEmpty')}
                    </p>
                  ) : null}
                </>
              ) : null}
            </div>
          </div>
        </aside>
        ) : null}
        </div>
      </div>
      {contextMenu && contextMenu.item.kind !== 'forgotten' && (
        <ContextMenuPortal
          open
          x={contextMenu.x}
          y={contextMenu.y}
          menuRef={contextMenuRef}
          onClose={() => setContextMenu(null)}
        >
          <div className="context-menu-title">{modelNameText(contextMenu.item.modelName, t)}</div>
          {contextMenu.item.pageUrl && (
            <button
              {...contextMenuButtonProps(() => {
                void window.api.openExternal(contextMenu.item.pageUrl!)
              }, () => setContextMenu(null))}
            >
              {t('missingTab.openCivitai')}
            </button>
          )}
          {onOpenModelDetail && (
            <button {...contextMenuButtonProps(() => openDetails(contextMenu.item), () => setContextMenu(null))}>
              {t('gallery.modelDetails')}
            </button>
          )}
          {onSaveTagRules &&
            canFastTagAllow(contextMenu.item.kind) &&
            !temporaryAllowedByKey.has(exclusionItemKey(contextMenu.item)) && (
              <button
                {...contextMenuButtonProps(() => {
                  setQuickAssignTarget({ item: contextMenu.item })
                }, () => setContextMenu(null))}
              >
                {t('gallery.assignFolderByTag')}
              </button>
            )}
          {canMarkExclusionSeen(contextMenu.item.kind) &&
            (banSeenByModelId[contextMenu.item.modelId] ? (
              <button
                {...contextMenuButtonProps(() => {
                  void clearBanSeenMark(contextMenu.item.modelId)
                }, () => setContextMenu(null))}
              >
                {t('missingTab.unmarkSeen')}
              </button>
            ) : (
              <button
                {...contextMenuButtonProps(() => {
                  queueBanSeen(contextMenu.item.modelId, { force: true })
                }, () => setContextMenu(null))}
              >
                {t('missingTab.markSeen')}
              </button>
            ))}
          {contextMenu.item.kind === 'bannedManual' && (
            <button
              {...contextMenuButtonProps(() => {
                void unban(contextMenu.item.modelId)
              }, () => setContextMenu(null))}
            >
              {t('missingTab.unban')}
            </button>
          )}
          {contextMenu.item.kind === 'excludedVersion' && (
            <button
              {...contextMenuButtonProps(() => {
                void allowExcludedVersion(contextMenu.item)
              }, () => setContextMenu(null))}
            >
              {t('modelActions.unban')}
            </button>
          )}
          {isTagSkipKind(contextMenu.item.kind) && (
            <button
              {...contextMenuButtonProps(() => {
                void allowTagSkip(contextMenu.item.modelId)
              }, () => setContextMenu(null))}
            >
              {t('missingTab.allow')}
            </button>
          )}
          {contextMenu.item.kind === 'missing' && !contextMenu.item.acknowledged && (
            <button
              {...contextMenuButtonProps(() => {
                void acknowledge(contextMenu.item)
              }, () => setContextMenu(null))}
            >
              {t('missingTab.confirm')}
            </button>
          )}
          {(
            <button className="context-menu-danger" {...contextMenuButtonProps(() => {
              void forget(contextMenu.item)
            }, () => setContextMenu(null))}>
              {t('missingTab.forget')}
            </button>
          )}
        </ContextMenuPortal>
      )}
      {forgetConfirmation}
      {quickAssignTarget && onSaveTagRules ? (
        <AssignModelToTagModal
          key={`${exclusionItemKey(quickAssignTarget.item)}:${quickAssignTarget.initialTag ?? ''}:${quickAssignTarget.initialTag ? 'rules' : 'model'}`}
          modelName={quickAssignTarget.item.modelName}
          modelTags={expandCivitaiTagNames(quickAssignTarget.item.tags)}
          suggestions={folderTagSuggestions}
          initialQuery={quickAssignTarget.initialTag}
          initialScope={quickAssignTarget.initialTag ? 'rules' : 'model'}
          disabled={assignBusy}
          busy={assignBusy}
          confirmBusyLabel={t('missingTab.fastTagAllowBusy')}
          onClose={closeQuickAssign}
          onConfirm={(tag, linkedModelTags) =>
            assignFolderForMissing(tag, linkedModelTags)
          }
        />
      ) : null}
      <FloatingMarkSeenToggle
        active={markSeenMode}
        label={t('missingTab.markSeenModeOn')}
        title={t('missingTab.markSeenModeTitle')}
        onTurnOff={() => setMarkSeenMode(false)}
      />
    </div>
  )
})
