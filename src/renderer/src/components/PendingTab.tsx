import { useForgetModel, useOnModelForgotten } from '../hooks/useForgetModel'
import { useBanScope } from '../hooks/useBanScope'
import { BanMenuRow } from './BanMenuRow'
import { matchesSelection } from '../../../shared/model-actions'
import {
  useEffect,
  useMemo,
  useState,
  memo,
  useCallback,
  useRef,
  useDeferredValue,
  startTransition
} from 'react'
import type {
  DownloadQueueItem,
  InventoryRecord,
  LibraryVersionScanProgress,
  PendingVersion,
  TagFolderRule
} from '../../../shared/types'
import {
  RATING_FILTER_OPTIONS,
  matchesRatingFilter,
  type RatingFilter
} from '../../../shared/rating-filter'
import { describeNsfwRatingForCard } from '../../../shared/nsfw-rating'
import { getModelPageUrl } from '../../../shared/utils'
import { idMatchesListSearch, textMatchesListSearch } from '../../../shared/list-search'
import {
  expandCivitaiTagNames,
  isPermanentlyBannedModelTag,
  isPausedOnlyModelTag,
  bindModelTagsToFolderRule,
  findRuleForTag,
  parseTagRuleNames,
  liveFolderRoutingTag,
  isUnsortedRoutingTag
} from '../../../shared/tag-routing'
import { useI18n } from '../i18n/context'
import { ipcErrorText } from '../utils/ipc-error'
import { modelNameText } from '../utils/civitai-labels'
import type { ModelDetailTarget } from './ModelDetailModal'
import { StatusModelCard } from './StatusModelCard'
import { usePreviewViewportPriority } from '../hooks/usePreviewViewportPriority'
import { ModelCardInfo } from './ModelCardInfo'
import { FloatingMarkSeenToggle } from './FloatingMarkSeenToggle'
import { AssignModelToTagModal } from './AssignModelToTagModal'
import { ContextMenuPortal, contextMenuButtonProps } from '../utils/context-menu'
import { useModelCardPreviewOverrides } from '../hooks/useModelCardPreviewOverrides'
import { useQueuedMembership } from '../hooks/useDownloadQueue'
import {
  pendingCardPreviewSource,
  resolveModelCardThumb,
  videoPreviewAvailabilityFor
} from '../utils/model-card-preview'
import {
  PENDING_SORT_OPTIONS,
  normalizePendingSort,
  type PendingSort,
  type PendingSideFilter
} from '../view-prefs'
import { usePageView } from '../hooks/usePageView'
import { useCardContextMenu } from '../hooks/useCardContextMenu'
import { useMarkSeen } from '../hooks/useMarkSeen'
import { resetPageView } from '../utils/page-view-store'
import { PageToolbar } from './page/PageToolbar'
import { useCardRoving } from './card/useCardRoving'
import { compareOptionalCount } from '../list-sort'
import {
  aggregateBaseModelOptions,
  baseModelLabel,
  baseModelsMatch
} from '../../../shared/base-model-label'
import { useResultsWindow } from '../hooks/useResultsWindow'
import {
  getAutoUpdateModelsState,
  refreshAutoUpdateModels,
  setAutoUpdateModelLocal,
  useAutoUpdateModels,
  type AutoUpdateModel
} from '../hooks/useAutoUpdateModels'
import {
  alwaysUpdateModelRows,
  isInDownloadPipeline,
  newestOwnedByModel,
  withTurnedOffModels
} from '../utils/pending-always-update'
import { ResultsPager } from './ResultsPager'
import { MoreTagsChip } from './MoreTagsChip'
import { useTagVisibility } from '../tag-visibility'
import {
  cardTagFolderRole,
  cardTagFolderRoleClass,
  shortCardFolderLabel,
  sortTagsByFolderRole
} from './gallery-card-utils'
import { CardGridSkeleton } from './ui/CardGridSkeleton'
import { EmptyState } from './ui/EmptyState'
import { RatingBadge } from './card/RatingBadge'
import { CardBanButton, CardDetailButton, CardWebButton } from './card/CardTitleActions'
import { AlwaysUpdateThumbIcon } from './card/AlwaysUpdateThumbIcon'

function localDayKey(d = new Date()): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

type DisplayRow = { item: PendingVersion; temporary?: boolean }
const NO_BAN_IDS = new Set<number>()

interface Props {
  pending: PendingVersion[]
  /** The first read of this list after startup has not answered yet (skeleton instead of an empty list). */
  listLoading?: boolean
  bannedModelIds?: ReadonlySet<number>
  bannedVersionIds?: ReadonlySet<number>
  /** Library records of the models with a current offer (App filters them). */
  inventory: InventoryRecord[]
  /** The whole library — the Always update view shows the owned version of a model without an offer. */
  libraryInventory?: InventoryRecord[]
  versionScanProgress: LibraryVersionScanProgress | null
  versionScanning: boolean
  inventoryModelCount: number
  resultsDisplayMode?: string
  resultsPageSize?: number
  /** Preserve filters: on = the view comes back from the page view store; off = the page opens with its defaults. */
  preserveView?: boolean
  onQueueRefresh?: () => Promise<void>
  onLibraryRefresh?: () => Promise<void>
  onScanLibrary: () => Promise<void>
  onOpenInLibrary?: (modelId: number, modelName: string) => void
  onOpenModelDetail?: (target: ModelDetailTarget) => void
  onPendingRemoved?: (versionId: number) => void
  onPendingModelRemoved?: (modelId: number) => void
  /** Optimistic patch for Skip/Forget flags before IPC emit arrives. */
  onPendingPatched?: (versionId: number, patch: Partial<PendingVersion>) => void
  onBrowseModelBanned?: (
    modelId: number,
    stub: {
      name: string
      versionId?: number
      baseModel?: string
      creator?: string
      previewUrl?: string
    }
  ) => void
  banFunctionMode?: boolean
  onBanFunctionModeChange?: (enabled: boolean) => void
  isActive?: boolean
  browseVideoPreviews?: boolean
  /** Keep just-handled cards dimmed in place until leaving Updates (default on). */
  showTemporaryUpdates?: boolean
  /** Tab badge — if > 0 open Unseen, else All models. */
  badgeCount?: number
  /** Tag Folders rules — same chip role borders as Library. */
  tagRules?: TagFolderRule[]
  loraFolder?: string
  checkpointFolder?: string
  /** Permanent ban-by-tag list (purple chip mark). */
  bannedTags?: string[]
  /** Browse exclude / pause tags (amber chip mark). */
  pausedTags?: string[]
  fastTagMode?: boolean
  tagSuggestions?: string[]
  onSaveTagRules?: (rules: TagFolderRule[]) => Promise<void>
  onOpenTagFolders?: (tag: string) => void
}

function newId(): string {
  return crypto.randomUUID()
}

function resolveModelType(
  item: PendingVersion,
  owned: InventoryRecord | undefined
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

  const folder = (owned?.outputFolder || item.existingFolder || '').replace(/\\/g, '/').toLowerCase()
  if (folder.includes('/checkpoint')) return 'Checkpoint'
  if (folder.includes('/vae')) return 'VAE'
  if (folder.includes('/embedding') || folder.includes('/textual')) return 'TextualInversion'
  if (folder.includes('/textencoder') || folder.includes('/text-encoder') || folder.includes('/clip')) {
    return 'Text Encoder'
  }
  if (folder.includes('/lora')) return 'LoRA'
  // Most Updates offers are for owned LoRAs when type metadata is missing.
  return 'LoRA'
}

/** An Always update model without a current offer shows its owned library version in the card body. */
function ownedAsOfferBody(
  modelId: number,
  modelName: string,
  owned: InventoryRecord | undefined
): PendingVersion {
  return {
    modelId,
    modelName,
    versionId: owned && owned.versionId > 0 ? owned.versionId : 0,
    versionName: owned?.versionName ?? '',
    baseModel: owned?.baseModel ?? '',
    author: owned?.author ?? '',
    existingFolder: owned?.outputFolder ?? '',
    modelType: owned?.modelType,
    nsfw: owned?.isNsfw,
    nsfwLevel: owned?.nsfwLevel,
    civitaiTags: owned?.civitaiTags,
    downloadCount: owned?.downloadCount,
    thumbsUpCount: owned?.thumbsUpCount
  }
}

function resolvePendingBaseModel(
  item: PendingVersion,
  owned?: InventoryRecord
): string {
  return (item.baseModel || owned?.baseModel || '').trim() || '—'
}

function resolveNsfw(
  item: PendingVersion,
  owned: InventoryRecord | undefined
): { nsfw?: boolean; nsfwLevel?: number } {
  return {
    nsfw: item.nsfw ?? owned?.isNsfw,
    nsfwLevel: item.nsfwLevel ?? owned?.nsfwLevel
  }
}

function isOwnedPendingOffer(
  item: PendingVersion,
  ownedByModel: Map<number, InventoryRecord[]>
): boolean {
  return (
    !item.skipped &&
    !item.forgotten &&
    Boolean(ownedByModel.get(item.modelId)?.some((r) => r.versionId === item.versionId))
  )
}

export const PendingTab = memo(function PendingTab({
  pending,
  listLoading = false,
  bannedModelIds = NO_BAN_IDS,
  bannedVersionIds = NO_BAN_IDS,
  inventory,
  libraryInventory,
  versionScanProgress,
  versionScanning,
  inventoryModelCount,
  resultsDisplayMode = 'lazy',
  resultsPageSize = 100,
  preserveView = false,
  onQueueRefresh,
  onLibraryRefresh,
  onScanLibrary,
  onOpenInLibrary,
  onOpenModelDetail,
  onPendingRemoved,
  onPendingModelRemoved,
  onPendingPatched,
  onBrowseModelBanned,
  banFunctionMode = false,
  onBanFunctionModeChange,
  isActive = true,
  browseVideoPreviews = false,
  showTemporaryUpdates = true,
  badgeCount,
  tagRules = [],
  loraFolder = '',
  checkpointFolder = '',
  bannedTags = [],
  pausedTags = [],
  fastTagMode = false,
  tagSuggestions = [],
  onSaveTagRules,
  onOpenTagFolders
}: Props) {
  const { t, locale } = useI18n()
  const tagVisibility = useTagVisibility()
  const { requestForget, confirmation: forgetConfirmation } = useForgetModel()
  useOnModelForgotten(selection => {
    if (selection.versionId == null) setHiddenModelIds(prev => { const next = new Set(prev); next.delete(selection.modelId); return next })
    const ids = new Set([...(selection.removedVersionIds ?? []), ...(selection.versionId == null ? [] : [selection.versionId])])
    for (const [id, row] of tempHoldRef.current.snaps) {
      if (matchesSelection(selection, row.modelId, row.versionId)) {
        tempHoldRef.current.snaps.delete(id)
        tempHoldRef.current.everActive.delete(id)
        ids.add(id)
      }
    }
    tempHoldRef.current.order = tempHoldRef.current.order.filter(id => !ids.has(id))
    setHiddenVersionIds(prev => new Set([...prev].filter(id => !ids.has(id))))
  })
  // Queue membership / status / pause only, not every byte-progress tick.
  const { items: queueItems, paused: queuePaused } = useQueuedMembership()
  const queueByVersionId = useMemo(() => {
    const map = new Map<number, DownloadQueueItem>()
    for (const item of queueItems) {
      if (item.status !== 'queued' && item.status !== 'downloading' && item.status !== 'failed') {
        continue
      }
      if (item.versionId > 0) map.set(item.versionId, item)
    }
    return map
  }, [queueItems])
  /** Versions in the download strip (queued / downloading / done). */
  const pipelineVersionIds = useMemo(() => {
    const ids = new Set<number>()
    for (const item of queueItems) {
      if (item.versionId > 0 && isInDownloadPipeline(item.status)) ids.add(item.versionId)
    }
    return ids
  }, [queueItems])
  // Shared with Library; App re-reads it whenever the Updates list changes.
  const { models: autoUpdateModels, ids: autoUpdateModelIds } = useAutoUpdateModels()
  useEffect(() => {
    if (!getAutoUpdateModelsState().loaded) void refreshAutoUpdateModels()
  }, [])
  /** Models turned on from a card on this visit: their cards settle (Done) in place instead of vanishing. */
  const [autoUpdateTurnedOnHere, setAutoUpdateTurnedOnHere] = useState<ReadonlySet<number>>(() => new Set())
  const [autoUpdateBusyIds, setAutoUpdateBusyIds] = useState<ReadonlySet<number>>(() => new Set())
  /** Models turned off in the Always update view keep their card, dimmed, until the view is left. */
  const [autoUpdateTurnedOffHere, setAutoUpdateTurnedOffHere] = useState<ReadonlyMap<number, AutoUpdateModel>>(
    () => new Map()
  )
  // As on Early access, the view lives in the page view store entry `pending`. Preserve filters off: the page opens
  // with its defaults (reset before the first read and at unmount; nobody follows the entry then: App only while
  // Preserve filters is on). The page keeps its view in local state (read once here) and reports it with `set`, so a
  // change renders this page once.
  const preserveViewRef = useRef(preserveView)
  preserveViewRef.current = preserveView
  useState(() => {
    if (!preserveView) resetPageView('pending')
  })
  const view = usePageView('pending', { live: false })
  const stored = view.prefs
  // Badge on tab → Unseen; no badge → All (ignore preserved Unseen/Skipped/Forgotten).
  const openUnseen = (badgeCount ?? 0) > 0
  const initialSideFilter: PendingSideFilter = openUnseen
    ? { type: 'unseen' }
    : stored.sideFilter.type === 'baseModel'
      ? stored.sideFilter
      : { type: 'all' }
  const [hiddenModelIds, setHiddenModelIds] = useState<Set<number>>(() => new Set())
  /** Version-scoped Ban hide — does not hide sibling update offers for the same model. */
  const [hiddenVersionIds, setHiddenVersionIds] = useState<Set<number>>(() => new Set())
  const [busyVersionIds, setBusyVersionIds] = useState<Set<number>>(() => new Set())
  /** Versions confirmed (Download) this visit — stay visible before queue map catches up. */
  const [sessionConfirmedIds, setSessionConfirmedIds] = useState(() => new Set<number>())
  /**
   * Versions skipped on this visit stay in their slot, dimmed, with Unskip, until the user leaves
   * Updates (the page unmounts, which drops this set); then Show skipped decides. They count as skipped.
   */
  const [skipHeldIds, setSkipHeldIds] = useState(() => new Set<number>())
  const holdSkip = (versionId: number, held: boolean) => {
    setSkipHeldIds((prev) => {
      if (prev.has(versionId) === held) return prev
      const next = new Set(prev)
      if (held) next.add(versionId)
      else next.delete(versionId)
      return next
    })
  }
  const { requestBan: requestBanScope, confirmation: banConfirmation } = useBanScope()
  const [banMode, setBanMode] = useState(Boolean(banFunctionMode))
  const [forgetFunctionMode, setForgetFunctionMode] = useState(false)
  // The Unseen opening forces Show skipped on only with Preserve filters off (the default view); with it on the
  // stored value wins.
  const [showSkipped, setShowSkipped] = useState(openUnseen && !preserveView ? true : stored.showSkipped)
  const [hideSeen, setHideSeen] = useState(stored.hideSeen)
  const [hideConfirmed, setHideConfirmed] = useState(stored.hideConfirmed)
  const [markSeenMode, setMarkSeenMode] = useState(stored.markSeenMode)
  const [showForgotten, setShowForgotten] = useState(false)
  const [sortMode, setSortMode] = useState<PendingSort>(stored.sortMode)
  // Sort direction (false = the default order: oldest detected / A→Z / most first).
  const [sortAscending, setSortAscending] = useState(stored.sortAscending === true)
  const [ratingFilter, setRatingFilter] = useState<RatingFilter>(stored.ratingFilter)
  // The tab-badge view (Unseen) opens without the saved search, as it opens without the saved side filter.
  const [search, setSearch] = useState(openUnseen ? '' : stored.search)
  const deferredSearch = useDeferredValue(search)
  // The typed value, stored at unmount when the deferred copy (the one reported) had not reached it yet.
  const searchRef = useRef(search)
  searchRef.current = search
  // The badge view's empty search is not reported (the saved one stays) until the user types.
  const badgeSearchRef = useRef(openUnseen)
  const [sideFilter, setSideFilter] = useState<PendingSideFilter>(initialSideFilter)
  // The tab-badge view (Unseen at the open) is one-shot: while it shows, the side filter is not reported, so the stored
  // one stays (as Early access). Any side filter the user picks (a new object) is reported.
  const badgeSideFilterRef = useRef<PendingSideFilter | null>(openUnseen ? sideFilter : null)
  const [modelTypeFilter, setModelTypeFilter] = useState<string | null>(stored.modelTypeFilter)
  const [sidebarExpanded, setSidebarExpanded] = useState(stored.sidebarExpanded)
  const [sidebarSearch, setSidebarSearch] = useState('')
  const deferredSidebarSearch = useDeferredValue(sidebarSearch)
  const [sectionOpen, setSectionOpen] = useState({ baseModels: true })
  const [pendingSeenByVersionId, setPendingSeenByVersionId] = useState<Record<number, string>>({})
  /** The open's seen read answered: Hide seen's availability is known (as on Early access). */
  const [seenReady, setSeenReady] = useState(false)
  const pendingSeenRef = useRef(pendingSeenByVersionId)
  pendingSeenRef.current = pendingSeenByVersionId
  const markSeenModeRef = useRef(markSeenMode)
  markSeenModeRef.current = markSeenMode
  /** Unseen sidebar: keep cards visible after mark until Hide seen (like Missing). */
  const unseenSnapshotRef = useRef<Set<number>>(new Set())
  const { menu: contextMenu, setMenu: setContextMenu, menuRef: contextMenuRef, open: openCardMenu } =
    useCardContextMenu<{ modelId: number; modelName: string; versionId: number; row: DisplayRow }>({ stopPropagation: true })
  const openContextMenu = useCallback((e: React.MouseEvent, row: DisplayRow) => openCardMenu(e, {
    modelId: row.item.modelId,
    modelName: row.item.modelName,
    versionId: row.item.versionId,
    row
  }), [openCardMenu])
  const isBanned = useCallback((item: PendingVersion) =>
    hiddenModelIds.has(item.modelId) || bannedModelIds.has(item.modelId) ||
    hiddenVersionIds.has(item.versionId) || bannedVersionIds.has(item.versionId),
  [hiddenModelIds, hiddenVersionIds, bannedModelIds, bannedVersionIds])
  const previewGridRef = useRef<HTMLDivElement>(null)
  const displayMode = resultsDisplayMode === 'autoAdvance' ? 'lazy' : resultsDisplayMode

  useEffect(() => {
    setBanMode(Boolean(banFunctionMode))
  }, [banFunctionMode])

  useEffect(() => {
    if (typeof window.api.getPendingSeen !== 'function') {
      setSeenReady(true)
      if (openUnseen) {
        const snap = new Set<number>()
        for (const p of pending) {
          if (p.skipped || p.forgotten) continue
          snap.add(p.versionId)
        }
        unseenSnapshotRef.current = snap
      }
      return
    }
    void window.api.getPendingSeen().then((snap) => {
      const byId = snap.byVersionId ?? {}
      setPendingSeenByVersionId(byId)
      setSeenReady(true)
      if (!openUnseen) return
      const unseen = new Set<number>()
      for (const p of pending) {
        if (p.skipped || p.forgotten) continue
        if (!byId[p.versionId]) unseen.add(p.versionId)
      }
      unseenSnapshotRef.current = unseen
    })
    // Mount-only focus from tab badge; pending list at open time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Reported: the view as the user left it. Not reported: Hide seen / Hide confirmed (the user's own choice is reported
  // where it is made, never the automatic switch-off of an unavailable toggle) and the side filter of the tab-badge
  // view. The deferred search is reported, so App (which follows the entry while Preserve filters is on) does not
  // render per keystroke.
  useEffect(() => {
    const badgeView = badgeSideFilterRef.current !== null && sideFilter === badgeSideFilterRef.current
    if (badgeSearchRef.current && deferredSearch !== '') badgeSearchRef.current = false
    view.set({
      markSeenMode,
      showForgotten,
      showSkipped,
      sortMode,
      sortAscending,
      ratingFilter,
      ...(badgeSearchRef.current ? {} : { search: deferredSearch }),
      ...(badgeView ? {} : { sideFilter }),
      modelTypeFilter,
      sidebarExpanded
    })
  }, [
    view,
    markSeenMode,
    showForgotten,
    showSkipped,
    sortMode,
    sortAscending,
    ratingFilter,
    deferredSearch,
    sideFilter,
    modelTypeFilter,
    sidebarExpanded
  ])
  useEffect(
    () => () => {
      // Preserve filters off: the entry ends with the page (a later switch to on starts from the defaults).
      if (!preserveViewRef.current) resetPageView('pending')
      // The last typed value is stored even when the page goes before the deferred copy caught up (not the badge
      // view's untouched empty search).
      else if (!badgeSearchRef.current || searchRef.current !== '') view.set({ search: searchRef.current })
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- unmount only; `view` (live: false) keeps its identity
    []
  )

  const toggleBanMode = useCallback(() => {
    const next = !banMode
    setBanMode(next)
    if (next) setForgetFunctionMode(false)
    onBanFunctionModeChange?.(next)
  }, [banMode, onBanFunctionModeChange])

  const ownedByModel = useMemo(() => {
    const map = new Map<number, InventoryRecord[]>()
    for (const r of inventory) {
      if (r.modelId <= 0) continue
      const list = map.get(r.modelId) ?? []
      list.push(r)
      map.set(r.modelId, list)
    }
    return map
  }, [inventory])

  const ownedPrimaryByModel = useMemo(() => {
    const map = new Map<number, InventoryRecord>()
    for (const [id, list] of ownedByModel) {
      map.set(id, list[0]!)
    }
    return map
  }, [ownedByModel])

  /** Session hold for Show temporary — updated synchronously in baseRows (no post-paint lag). */
  const tempHoldRef = useRef<{
    order: number[]
    snaps: Map<number, PendingVersion>
    everActive: Set<number>
  }>({ order: [], snaps: new Map(), everActive: new Set() })
  /** The sort mode and direction the hold order was last sorted by ('' = not yet). */
  const holdSortKeyRef = useRef('')

  useEffect(() => window.api.onExclusionsRemoved(payload => {
    if (payload.kinds?.length && !payload.kinds.some(kind => kind === 'excludedVersion' || kind === 'bannedManual')) return
    if (!payload.versionId) setHiddenModelIds(previous => {
      if (!previous.has(payload.modelId)) return previous
      const next = new Set(previous); next.delete(payload.modelId); return next
    })
    setHiddenVersionIds(previous => {
      const next = new Set(previous)
      if (payload.versionId) next.delete(payload.versionId)
      else for (const [id, row] of tempHoldRef.current.snaps) {
        if (row.modelId === payload.modelId) next.delete(id)
      }
      return next.size === previous.size ? previous : next
    })
  }), [])

  useEffect(() => {
    if (showTemporaryUpdates) return
    tempHoldRef.current = { order: [], snaps: new Map(), everActive: new Set() }
    holdSortKeyRef.current = ''
  }, [showTemporaryUpdates])

  // Note: PendingTab unmounts when leaving Updates, which resets tempHoldRef.
  // Do not clear on isActive=false (model detail overlay) — that would drop Done holds.

  const [quickAssignTarget, setQuickAssignTarget] = useState<{
    item: PendingVersion
    owned?: InventoryRecord
    initialTag?: string
  } | null>(null)
  const [assignBusy, setAssignBusy] = useState(false)
  const [assignMessage, setAssignMessage] = useState('')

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
    (civitaiTag: string, item?: PendingVersion, owned?: InventoryRecord) => {
      const trimmed = civitaiTag.trim()
      if (!trimmed) return
      if (fastTagMode) {
        if (item) {
          setQuickAssignTarget({
            item,
            owned,
            initialTag: trimmed
          })
        }
        return
      }
      onOpenTagFolders?.(trimmed)
    },
    [fastTagMode, onOpenTagFolders]
  )

  const closeQuickAssign = useCallback(() => {
    setQuickAssignTarget(null)
  }, [])

  const assignFolderForPending = useCallback(
    (folderTag: string, linkedModelTags: string[]) => {
      if (!onSaveTagRules || !quickAssignTarget) return
      const tagName = folderTag.trim()
      if (!tagName) return
      const { item, owned } = quickAssignTarget
      setAssignBusy(true)
      setAssignMessage('')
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
          const ownedIds = (ownedByModel.get(item.modelId) ?? []).map((r) => r.versionId)
          if (ownedIds.length > 0) {
            await window.api.assignTag(ownedIds, tagName, { lockRouting: true })
            await onLibraryRefresh?.()
          }
          setAssignMessage(t('modelDetail.assignModelToTagDone', { tag: tagName }))
          setQuickAssignTarget(null)
        } catch (err) {
          setAssignMessage(err instanceof Error ? err.message : String(err))
        } finally {
          setAssignBusy(false)
        }
      })()
    },
    [onSaveTagRules, onLibraryRefresh, quickAssignTarget, tagRules, ownedByModel, t]
  )

  useEffect(() => {
    const stale = pending.filter(
      (p) =>
        !p.skipped &&
        !p.forgotten &&
        ownedByModel.get(p.modelId)?.some((r) => r.versionId === p.versionId)
    )
    for (const p of stale) {
      void window.api.dismissPending(p.versionId)
    }
  }, [pending, ownedByModel])

  const markBusy = (versionId: number, busy: boolean) => {
    setBusyVersionIds((prev) => {
      const next = new Set(prev)
      if (busy) next.add(versionId)
      else next.delete(versionId)
      return next
    })
  }

  const skipVersion = async (item: PendingVersion) => {
    if (busyVersionIds.has(item.versionId) || item.skipped || item.forgotten) return
    markBusy(item.versionId, true)
    // Optimistic — tab badge uses App `pending` and must drop before emit catches up.
    startTransition(() => {
      holdSkip(item.versionId, true)
      onPendingPatched?.(item.versionId, { skipped: true, forgotten: false })
    })
    try {
      await window.api.skipPending(item.versionId)
    } catch {
      startTransition(() => {
        holdSkip(item.versionId, false)
        onPendingPatched?.(item.versionId, { skipped: false, forgotten: Boolean(item.forgotten) })
      })
    } finally {
      markBusy(item.versionId, false)
    }
  }

  const unskipVersion = async (item: PendingVersion) => {
    if (busyVersionIds.has(item.versionId) || !item.skipped || item.forgotten) return
    markBusy(item.versionId, true)
    startTransition(() => {
      holdSkip(item.versionId, false)
      onPendingPatched?.(item.versionId, { skipped: false, forgotten: false })
    })
    try {
      await window.api.unskipPending(item.versionId)
    } catch {
      startTransition(() => {
        holdSkip(item.versionId, true)
        onPendingPatched?.(item.versionId, { skipped: true, forgotten: false })
      })
    } finally {
      markBusy(item.versionId, false)
    }
  }

  const forgetVersion = (item: PendingVersion) => requestForget({
    modelId: item.modelId, versionId: item.versionId, modelName: item.modelName, versionName: item.versionName
  })

  const approve = async (item: PendingVersion) => {
    if (busyVersionIds.has(item.versionId) || item.forgotten) return
    if (queueByVersionId.has(item.versionId)) return
    if (showTemporaryUpdates) {
      const hold = tempHoldRef.current
      hold.snaps.set(item.versionId, item)
      hold.everActive.add(item.versionId)
      if (!hold.order.includes(item.versionId)) {
        hold.order.push(item.versionId)
      }
    }
    // Optimistic: treat as confirmed immediately so Unseen/Hide-confirmed cannot
    // drop the card before queueByVersionId catches up after onQueueRefresh.
    setSessionConfirmedIds((prev) => {
      if (prev.has(item.versionId)) return prev
      const next = new Set(prev)
      next.add(item.versionId)
      return next
    })
    markBusy(item.versionId, true)
    try {
      await window.api.approvePending({
        modelId: item.modelId,
        versionId: item.versionId
      })
      await onQueueRefresh?.()
    } catch {
      setSessionConfirmedIds((prev) => {
        if (!prev.has(item.versionId)) return prev
        const next = new Set(prev)
        next.delete(item.versionId)
        return next
      })
    } finally {
      markBusy(item.versionId, false)
    }
  }

  const alwaysUpdate = async (item: PendingVersion) => {
    if (busyVersionIds.has(item.versionId) || item.forgotten) return
    markBusy(item.versionId, true)
    try {
      const result = await window.api.enablePendingAutoUpdate({
        modelId: item.modelId,
        modelName: item.modelName
      })
      // The model's offers leave the list (this card settles as Done); the download shows in the strip.
      setAutoUpdateTurnedOnHere((prev) => new Set(prev).add(item.modelId))
      setAutoUpdateModelLocal(item.modelId, true, item.modelName)
      await onQueueRefresh?.()
      void result.queued
    } finally {
      markBusy(item.versionId, false)
    }
  }

  /** Turn off in the Always update filter; the model's offers come back to the main list. */
  const turnOffAlwaysUpdate = async (modelId: number, modelName: string) => {
    if (autoUpdateBusyIds.has(modelId)) return
    setAutoUpdateBusyIds((prev) => new Set(prev).add(modelId))
    setAssignMessage('')
    // Hold the card before the store drops the model - the store's own (sync) render would otherwise run without
    // it and remount the card, moving every card after it for a frame.
    const turnedOff = getAutoUpdateModelsState().models.find((row) => row.modelId === modelId)
    if (turnedOff) setAutoUpdateTurnedOffHere((prev) => new Map(prev).set(modelId, turnedOff))
    try {
      await window.api.setModelAutoUpdate(modelId, false, modelName)
      setAutoUpdateModelLocal(modelId, false)
      setAutoUpdateTurnedOnHere((prev) => {
        if (!prev.has(modelId)) return prev
        const next = new Set(prev)
        next.delete(modelId)
        return next
      })
      setAssignMessage(t('gallery.alwaysUpdateTurnedOff', { name: modelNameText(modelName, t) }))
    } catch (error) {
      setAutoUpdateTurnedOffHere((prev) => {
        if (!prev.has(modelId)) return prev
        const next = new Map(prev)
        next.delete(modelId)
        return next
      })
      setAssignMessage(ipcErrorText(t, locale, error))
    } finally {
      setAutoUpdateBusyIds((prev) => {
        const next = new Set(prev)
        next.delete(modelId)
        return next
      })
    }
  }

  const confirmBan = useCallback(async (item: PendingVersion, wholeModel = false) => {
    if (busyVersionIds.has(item.versionId)) return
    markBusy(item.versionId, true)
    const affected = wholeModel ? pending.filter(row => row.modelId === item.modelId) : [item]
    if (wholeModel) setHiddenModelIds(previous => new Set(previous).add(item.modelId))
    setHiddenVersionIds(previous => new Set([...previous, ...affected.map(row => row.versionId)]))
    let applied = false
    try {
      if (wholeModel) await window.api.banModel(item.modelId, item.modelName)
      else if (typeof window.api.excludeVersion === 'function') {
        await window.api.excludeVersion({
          modelId: item.modelId,
          versionId: item.versionId,
          modelName: item.modelName,
          versionName: item.versionName,
          previewUrl: item.previewUrl,
          author: item.author,
          baseModel: item.baseModel,
          modelType: item.modelType,
          tags: item.civitaiTags
        })
      }
      applied = true
      affected.forEach(row => onPendingRemoved?.(row.versionId))
      onBrowseModelBanned?.(item.modelId, {
        name: item.modelName, versionId: wholeModel ? undefined : item.versionId,
        baseModel: item.baseModel, creator: item.author, previewUrl: item.previewUrl
      })
      await onLibraryRefresh?.()
    } catch {
      if (applied) return
      if (wholeModel) setHiddenModelIds(previous => {
        const next = new Set(previous); next.delete(item.modelId); return next
      })
      setHiddenVersionIds((prev) => {
        const next = new Set(prev)
        affected.forEach(row => next.delete(row.versionId))
        return next
      })
    } finally {
      markBusy(item.versionId, false)
    }
  }, [
    busyVersionIds,
    pending,
    onBrowseModelBanned,
    onLibraryRefresh,
    onPendingPatched,
    onPendingRemoved
  ])

  const requestBan = (item: PendingVersion) => void requestBanScope({ modelId: item.modelId,
    modelName: item.modelName, versionId: item.versionId, versionName: item.versionName, baseModel: item.baseModel
  }, (scope, resolved) => confirmBan({ ...item, versionId: resolved.versionId ?? item.versionId }, scope === 'model'))

  const unban = async (item: PendingVersion) => {
    if (busyVersionIds.has(item.versionId)) return
    markBusy(item.versionId, true)
    setAssignMessage('')
    try {
      const wholeModel = hiddenModelIds.has(item.modelId) || bannedModelIds.has(item.modelId)
      if (wholeModel) await window.api.unbanModel(item.modelId)
      else await window.api.allowVersion({ modelId: item.modelId, versionId: item.versionId })
      setHiddenModelIds(previous => {
        const next = new Set(previous); next.delete(item.modelId); return next
      })
      setHiddenVersionIds(previous => {
        const next = new Set(previous)
        for (const [id, row] of tempHoldRef.current.snaps) {
          if (wholeModel ? row.modelId === item.modelId : id === item.versionId) next.delete(id)
        }
        return next
      })
      await onLibraryRefresh?.()
      await onQueueRefresh?.()
    } catch (error) {
      setAssignMessage(ipcErrorText(t, locale, error))
    } finally { markBusy(item.versionId, false) }
  }

  const sendPendingSeen = useCallback((ids: number[]) => {
    if (typeof window.api.markPendingSeen !== 'function') return
    const day = localDayKey()
    void window.api
      .markPendingSeen(ids, day)
      .then((snap) => {
        const byId = snap.byVersionId ?? {}
        pendingSeenRef.current = { ...pendingSeenRef.current, ...byId }
        setPendingSeenByVersionId((prev) => ({ ...prev, ...byId }))
      })
      .catch(() => {
        /* keep optimistic marks */
      })
  }, [])

  const isPendingSeen = useCallback((versionId: number) => Boolean(pendingSeenRef.current[versionId]), [])
  // Optimistic — green title edge immediately; Hide seen removes card (Missing behavior).
  const markPendingSeenNow = useCallback((versionId: number, day: string) => {
    pendingSeenRef.current = { ...pendingSeenRef.current, [versionId]: day }
    setPendingSeenByVersionId((prev) => (prev[versionId] ? prev : { ...prev, [versionId]: day }))
  }, [])
  /** Mark reviewed (queuePendingSeen). `force` = context menu / explicit click (no Mark seen mode required). */
  const { queue: queuePendingSeen, arm: armSeenOnEnter, sideLeave: tryMarkSeenOnSideLeave, unqueue: unqueuePendingSeen } =
    useMarkSeen({ mode: markSeenModeRef, isSeen: isPendingSeen, mark: markPendingSeenNow, send: sendPendingSeen, positiveOnly: true, armUnseenOnly: true })

  const clearPendingSeenMark = useCallback(async (versionId: number) => {
    if (versionId <= 0) return
    unqueuePendingSeen(versionId)
    const next = { ...pendingSeenRef.current }
    delete next[versionId]
    pendingSeenRef.current = next
    setPendingSeenByVersionId(next)
    if (typeof window.api.clearPendingSeen !== 'function') return
    try {
      const snap = await window.api.clearPendingSeen(versionId)
      const byId = snap?.byVersionId ?? {}
      pendingSeenRef.current = byId
      setPendingSeenByVersionId(byId)
    } catch {
      /* keep optimistic clear */
    }
  }, [unqueuePendingSeen])

  const baseRows = useMemo((): DisplayRow[] => {
    const pendingById = new Map(pending.map((p) => [p.versionId, p]))
    // An offer of an Always update model leaves the list once it is in the download
    // strip (queued / downloading / done); one that is not (Manual queue mode, Early access, failed, skipped) stays.
    // It simply goes (no Done slot), except on a model turned on from a card on this visit: that card settles as Done.
    const autoUpdateInStrip = (p: PendingVersion) =>
      !p.skipped && !p.forgotten && autoUpdateModelIds.has(p.modelId) && pipelineVersionIds.has(p.versionId)
    const autoUpdateUnlisted = (p: PendingVersion) =>
      autoUpdateInStrip(p) && !autoUpdateTurnedOnHere.has(p.modelId)
    const isHidden = (p: PendingVersion) =>
      hiddenVersionIds.has(p.versionId) || hiddenModelIds.has(p.modelId) || autoUpdateInStrip(p)

    if (!showTemporaryUpdates) {
      const rows: DisplayRow[] = []
      for (const p of pending) {
        if (isHidden(p)) continue
        if (isOwnedPendingOffer(p, ownedByModel)) continue
        rows.push({ item: p })
      }
      return rows
    }

    const hold = tempHoldRef.current

    for (const p of pending) {
      hold.snaps.set(p.versionId, p)
      if (isHidden(p)) continue
      if (isOwnedPendingOffer(p, ownedByModel)) continue
      hold.everActive.add(p.versionId)
      if (!hold.order.includes(p.versionId)) {
        hold.order.push(p.versionId)
      }
    }

    const rows: DisplayRow[] = []
    const used = new Set<number>()

    for (const vid of hold.order) {
      const live = pendingById.get(vid)
      const snap = live ?? hold.snaps.get(vid)
      if (!snap) continue
      if (autoUpdateUnlisted(snap)) continue

      const hidden = isHidden(snap)
      const owned = live ? isOwnedPendingOffer(live, ownedByModel) : false
      const settled = !live || hidden || owned

      if (settled) {
        if (hold.everActive.has(vid)) {
          rows.push({ item: snap, temporary: true })
          used.add(vid)
        }
        continue
      }

      rows.push({ item: live })
      used.add(vid)
    }

    for (const p of pending) {
      if (used.has(p.versionId)) continue
      if (isHidden(p)) continue
      if (isOwnedPendingOffer(p, ownedByModel)) continue
      hold.everActive.add(p.versionId)
      if (!hold.order.includes(p.versionId)) {
        hold.order.push(p.versionId)
      }
      rows.push({ item: p })
      used.add(p.versionId)
    }

    return rows
  }, [
    pending,
    hiddenModelIds,
    hiddenVersionIds,
    ownedByModel,
    showTemporaryUpdates,
    autoUpdateModelIds,
    autoUpdateTurnedOnHere,
    pipelineVersionIds
  ])

  const typeCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const row of baseRows) {
      if (row.temporary) continue
      if (row.item.forgotten && !showForgotten) continue
      if (row.item.skipped && !showSkipped) continue
      const q = queueByVersionId.get(row.item.versionId)
      if (q?.status === 'queued' || q?.status === 'downloading') continue
      const mt = resolveModelType(row.item, ownedPrimaryByModel.get(row.item.modelId))
      map.set(mt, (map.get(mt) ?? 0) + 1)
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [baseRows, ownedPrimaryByModel, showForgotten, showSkipped, queueByVersionId])

  const baseModelCounts = useMemo(() => {
    const rows = modelTypeFilter
      ? baseRows.filter((row) => {
          if (row.temporary) return false
          const mt = resolveModelType(row.item, ownedPrimaryByModel.get(row.item.modelId))
          return mt.toUpperCase() === modelTypeFilter.toUpperCase()
        })
      : baseRows.filter((row) => !row.temporary)
    return aggregateBaseModelOptions(
      rows
        .filter((row) => {
          if (row.item.forgotten || row.item.skipped) return false
          const q = queueByVersionId.get(row.item.versionId)
          if (q?.status === 'queued' || q?.status === 'downloading') return false
          return true
        })
        .map((row) =>
          resolvePendingBaseModel(row.item, ownedPrimaryByModel.get(row.item.modelId))
        )
    ).map((o) => [o.name, o.count] as [string, number])
  }, [baseRows, modelTypeFilter, ownedPrimaryByModel, queueByVersionId])

  // A stored model type / base-model side filter that no offer of the loaded list has any more
  // is dropped once at the open, so the page never opens empty behind a filter it cannot show.
  const staleFiltersCheckedRef = useRef(false)
  useEffect(() => {
    if (staleFiltersCheckedRef.current || listLoading || !pending.length) return
    staleFiltersCheckedRef.current = true
    const rows = baseRows.filter((row) => !row.temporary)
    const owned = (row: DisplayRow) => ownedPrimaryByModel.get(row.item.modelId)
    if (
      modelTypeFilter &&
      !rows.some((row) => resolveModelType(row.item, owned(row)).toUpperCase() === modelTypeFilter.toUpperCase())
    ) {
      setModelTypeFilter(null)
    }
    if (
      sideFilter.type === 'baseModel' &&
      !rows.some((row) => baseModelsMatch(resolvePendingBaseModel(row.item, owned(row)), sideFilter.name))
    ) {
      setSideFilter({ type: 'all' })
    }
  }, [listLoading, pending.length, baseRows, ownedPrimaryByModel, modelTypeFilter, sideFilter])

  const filteredBaseModelCounts = useMemo(() => {
    const q = deferredSidebarSearch.trim().toLowerCase()
    if (!q) return baseModelCounts
    return baseModelCounts.filter(([name]) => name.toLowerCase().includes(q))
  }, [baseModelCounts, deferredSidebarSearch])

  const rowsForMainCounts = useMemo(() => {
    const source = !modelTypeFilter
      ? baseRows
      : baseRows.filter((row) => {
          const mt = resolveModelType(row.item, ownedPrimaryByModel.get(row.item.modelId))
          return mt.toUpperCase() === modelTypeFilter.toUpperCase()
        })
    return source.filter((row) => {
      if (row.temporary) return false
      const q = queueByVersionId.get(row.item.versionId)
      if (q?.status === 'queued' || q?.status === 'downloading') return false
      return true
    })
  }, [baseRows, modelTypeFilter, ownedPrimaryByModel, queueByVersionId])

  const skippedCount = useMemo(
    () => rowsForMainCounts.filter((r) => r.item.skipped && !r.item.forgotten).length,
    [rowsForMainCounts]
  )
  const forgottenCount = useMemo(
    () => rowsForMainCounts.filter((r) => Boolean(r.item.forgotten)).length,
    [rowsForMainCounts]
  )
  const isConfirmedOffer = useCallback(
    (versionId: number) => {
      if (sessionConfirmedIds.has(versionId)) return true
      const q = queueByVersionId.get(versionId)
      return q?.status === 'queued' || q?.status === 'downloading'
    },
    [queueByVersionId, sessionConfirmedIds]
  )
  const unseenCount = useMemo(
    () =>
      rowsForMainCounts.filter(
        (r) =>
          !r.item.skipped &&
          !r.item.forgotten &&
          !pendingSeenByVersionId[r.item.versionId] &&
          !isConfirmedOffer(r.item.versionId)
      ).length,
    [rowsForMainCounts, pendingSeenByVersionId, isConfirmedOffer]
  )
  const seenCount = useMemo(
    () =>
      rowsForMainCounts.filter(
        (r) =>
          !r.item.skipped &&
          !r.item.forgotten &&
          Boolean(pendingSeenByVersionId[r.item.versionId])
      ).length,
    [rowsForMainCounts, pendingSeenByVersionId]
  )
  const confirmedCount = useMemo(
    () => rowsForMainCounts.filter((r) => isConfirmedOffer(r.item.versionId)).length,
    [rowsForMainCounts, isConfirmedOffer]
  )
  const headerToggleAvailability = useMemo(
    () => ({
      showSkipped: skippedCount > 0 || showSkipped,
      hideSeen: seenCount > 0,
      hideConfirmed: confirmedCount > 0,
      showForgotten: forgottenCount > 0 || showForgotten
    }),
    [skippedCount, showSkipped, seenCount, confirmedCount, forgottenCount, showForgotten]
  )
  // An unavailable toggle hides nothing: these are the values that change the list (checkbox, pager reset key).
  const hideSeenOn = hideSeen && headerToggleAvailability.hideSeen
  const hideConfirmedOn = hideConfirmed && headerToggleAvailability.hideConfirmed
  // An unavailable toggle is switched off in this view only (the stored choice stays), and Hide seen only once the
  // open's seen read answered.
  useEffect(() => {
    if (seenReady && !headerToggleAvailability.hideSeen && hideSeen) setHideSeen(false)
    if (!headerToggleAvailability.hideConfirmed && hideConfirmed) setHideConfirmed(false)
  }, [
    seenReady,
    headerToggleAvailability.hideSeen,
    headerToggleAvailability.hideConfirmed,
    hideSeen,
    hideConfirmed
  ])
  const allCount = rowsForMainCounts.length

  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase()
    // The Always update filter lists models (alwaysUpdateRows), not offer cards.
    if (sideFilter.type === 'alwaysUpdate') return [] as DisplayRow[]
    let list = baseRows.filter((row) => {
      const item = row.item
      const forgotten = Boolean(item.forgotten)
      const skipped = Boolean(item.skipped) && !forgotten
      // Skipped on this visit — keeps its slot until the user leaves Updates.
      const skipHeld = skipped && skipHeldIds.has(item.versionId)
      const temporary = Boolean(row.temporary)
      const queueItem = queueByVersionId.get(item.versionId)
      const confirmedQueued =
        sessionConfirmedIds.has(item.versionId) ||
        queueItem?.status === 'queued' ||
        queueItem?.status === 'downloading'

      // Hide confirmed: Done + queued — only when Settings → Show temporary is off.
      // With Show temporary on, those cards stay dimmed in place until you leave Updates.
      if (
        hideConfirmed &&
        !showTemporaryUpdates &&
        (temporary || confirmedQueued)
      ) {
        return false
      }

      // Temporary settled cards stay in the grid for layout stability — ignore
      // status side-filters / Hide seen (still respect type, base, rating, search).
      // Session-confirmed (just Download) also stay when Show temporary is on.
      if (!temporary && !(showTemporaryUpdates && confirmedQueued)) {
        if (sideFilter.type === 'forgotten') {
          if (!forgotten) return false
        } else if (forgotten) {
          if (!showForgotten) return false
        }

        // An active search shows its matches even when Show skipped is off or Hide seen is on (as Browse).
        if (!q && skipped && !showSkipped && sideFilter.type !== 'skipped' && sideFilter.type !== 'unseen' && !skipHeld) {
          return false
        }

        if (sideFilter.type === 'skipped' && !skipped) return false
        if (sideFilter.type === 'unseen' && ((skipped && !skipHeld) || forgotten)) return false
        // Keep Download/queued visible on Unseen when Show temporary is on (no grid jump).
        if (sideFilter.type === 'unseen' && confirmedQueued && !showTemporaryUpdates) {
          return false
        }

        const isSeen = Boolean(pendingSeenByVersionId[item.versionId])

        if (sideFilter.type === 'unseen') {
          if (isSeen) {
            if (!q && hideSeen && !showTemporaryUpdates) return false
            if (!unseenSnapshotRef.current.has(item.versionId)) return false
          }
        } else if (!q && !forgotten && hideSeen && isSeen && !showTemporaryUpdates) {
          return false
        }
      }

      const owned = ownedPrimaryByModel.get(item.modelId)
      const mt = resolveModelType(item, owned)
      const nsfw = resolveNsfw(item, owned)
      if (!matchesRatingFilter({ nsfw: nsfw.nsfw, nsfwLevel: nsfw.nsfwLevel }, ratingFilter)) {
        return false
      }

      if (modelTypeFilter && mt.toUpperCase() !== modelTypeFilter.toUpperCase()) {
        return false
      }
      if (sideFilter.type === 'baseModel') {
        const bm = resolvePendingBaseModel(item, owned)
        if (!baseModelsMatch(bm, sideFilter.name)) return false
      }

      if (q) {
        const tags = (item.civitaiTags ?? owned?.civitaiTags ?? []).join(' ')
        const hay = `${item.modelName} ${modelNameText(item.modelName, t)} ${item.versionName} ${item.author} ${item.baseModel} ${mt} ${tags}`.toLowerCase()
        // The model / version id and several words (as Missing / Incomplete).
        if (!idMatchesListSearch(q, item.modelId, item.versionId) && !textMatchesListSearch(hay, q)) return false
      }
      return true
    })

    // The direction reverses the sort mode (false = the default order).
    const dir = sortAscending ? -1 : 1
    const compareItems = (a: PendingVersion, b: PendingVersion): number => {
      switch (sortMode) {
        case 'name':
          return dir * (a.modelName.localeCompare(b.modelName) || a.versionName.localeCompare(b.versionName))
        case 'downloads':
          return dir * compareOptionalCount(a.downloadCount, b.downloadCount)
        case 'likes':
          return dir * compareOptionalCount(a.thumbsUpCount, b.thumbsUpCount)
        case 'recent':
        default:
          return dir * (a.detectedAt || '').localeCompare(b.detectedAt || '')
      }
    }
    if (showTemporaryUpdates) {
      // The session order leads (below), so it follows the sort: it is sorted at the open and whenever the sort mode
      // or direction changes. Offers that arrive later are appended; settled cards keep their slot until the sort
      // changes.
      const hold = tempHoldRef.current
      const key = `${sortMode}|${dir}`
      // Only once the hold has rows (a list that arrives after the open is sorted when it comes).
      if (holdSortKeyRef.current !== key && hold.order.length > 0) {
        holdSortKeyRef.current = key
        hold.order = [...hold.order].sort((x, y) => {
          const a = hold.snaps.get(x)
          const b = hold.snaps.get(y)
          return a && b ? compareItems(a, b) : 0
        })
      }
    }
    list = [...list].sort((a, b) => {
      // Keep session card order so settled (temporary) slots do not reshuffle.
      if (showTemporaryUpdates) {
        const order = tempHoldRef.current.order
        const ai = order.indexOf(a.item.versionId)
        const bi = order.indexOf(b.item.versionId)
        if (ai >= 0 && bi >= 0 && ai !== bi) return ai - bi
        if (ai >= 0 && bi < 0) return -1
        if (bi >= 0 && ai < 0) return 1
      }
      return compareItems(a.item, b.item)
    })
    return list
  }, [
    baseRows,
    deferredSearch,
    showSkipped,
    skipHeldIds,
    showForgotten,
    hideSeen,
    hideConfirmed,
    queueByVersionId,
    sessionConfirmedIds,
    pendingSeenByVersionId,
    ownedPrimaryByModel,
    ratingFilter,
    sideFilter,
    modelTypeFilter,
    sortMode,
    sortAscending,
    showTemporaryUpdates,
    t
  ])

  const resultsResetKey = useMemo(
    () =>
      [
        // Trimmed: a trailing space does not send the pager back to page 1.
        deferredSearch.trim().toLowerCase(),
        showSkipped ? 1 : 0,
        // The effective values, so the automatic switch-off of an unavailable toggle (which hides nothing)
        // does not reset the restored pager page.
        hideSeenOn ? 1 : 0,
        hideConfirmedOn ? 1 : 0,
        showForgotten ? 1 : 0,
        ratingFilter,
        sortMode,
        sortAscending ? 1 : 0,
        JSON.stringify(sideFilter),
        modelTypeFilter ?? '',
        showTemporaryUpdates ? 1 : 0
      ].join('|'),
    [
      deferredSearch,
      showSkipped,
      hideSeenOn,
      hideConfirmedOn,
      showForgotten,
      ratingFilter,
      sortMode,
      sortAscending,
      sideFilter,
      modelTypeFilter,
      showTemporaryUpdates
    ]
  )

  // The pager page is kept for the session (page view store; reset with the entry when Preserve filters is off).
  const resultsWindow = useResultsWindow(
    filtered,
    (displayMode === 'pages' ? 'pages' : 'lazy') as 'pages' | 'lazy',
    resultsPageSize,
    resultsResetKey,
    { initialPage: view.page, onPageChange: (page) => view.setPage(page) }
  )
  const visibleRows = resultsWindow.visible

  // The Always update view is a card grid, one card per model. The preview comes from the
  // newest current offer, else the owned library version.
  // `inventory` holds only models with an offer; a model without one is looked up in the whole library.
  const alwaysUpdateLibrary = libraryInventory ?? inventory
  // A card turned off here stays dimmed in its slot until the user leaves the filter.
  useEffect(() => {
    if (sideFilter.type !== 'alwaysUpdate') setAutoUpdateTurnedOffHere((prev) => (prev.size ? new Map() : prev))
  }, [sideFilter.type])
  const alwaysUpdateViewModels = useMemo(
    () => withTurnedOffModels(autoUpdateModels, autoUpdateTurnedOffHere),
    [autoUpdateModels, autoUpdateTurnedOffHere]
  )
  const alwaysUpdateViewIds = useMemo(
    () =>
      autoUpdateTurnedOffHere.size
        ? new Set(alwaysUpdateViewModels.map((row) => row.modelId))
        : autoUpdateModelIds,
    [alwaysUpdateViewModels, autoUpdateTurnedOffHere, autoUpdateModelIds]
  )
  const newestOwned = useMemo(
    () =>
      sideFilter.type === 'alwaysUpdate'
        ? newestOwnedByModel(alwaysUpdateLibrary, alwaysUpdateViewIds)
        : new Map<number, InventoryRecord>(),
    [sideFilter.type, alwaysUpdateLibrary, alwaysUpdateViewIds]
  )
  const alwaysUpdateCards = useMemo(() => {
    if (sideFilter.type !== 'alwaysUpdate') return []
    return alwaysUpdateModelRows(alwaysUpdateViewModels, pending, deferredSearch).map((row) => {
      // An offer already in the library (row not pruned yet) is not a current offer.
      const offers = row.offers.filter((offer) => !isOwnedPendingOffer(offer, ownedByModel))
      const owned = newestOwned.get(row.modelId)
      const newest = offers[offers.length - 1]
      const previewItem = newest ?? (owned && owned.versionId > 0 ? { modelId: row.modelId, versionId: owned.versionId } : null)
      return {
        row,
        offers,
        owned,
        source: previewItem ? pendingCardPreviewSource(previewItem, owned) : null,
        turnedOff: !autoUpdateModelIds.has(row.modelId)
      }
    })
  }, [sideFilter.type, alwaysUpdateViewModels, autoUpdateModelIds, pending, deferredSearch, ownedByModel, newestOwned])

  const previewSources = useMemo(
    () =>
      sideFilter.type === 'alwaysUpdate'
        ? alwaysUpdateCards.flatMap((card) => (card.source ? [card.source] : []))
        : visibleRows.map((row) =>
            pendingCardPreviewSource(row.item, ownedPrimaryByModel.get(row.item.modelId))
          ),
    [sideFilter.type, alwaysUpdateCards, visibleRows, ownedPrimaryByModel]
  )

  const previewPriority = usePreviewViewportPriority(
    // The view in the key: switching views swaps the grid element even when the version ids match.
    previewGridRef, isActive, `${sideFilter.type}:${previewSources.map((source) => source.versionId).join(',')}`
  )
  const { overrides: previewOverrides, browseCards, markPreviewBroken } =
    useModelCardPreviewOverrides(previewSources, {
      enabled: isActive,
      contentFilter: 'all',
      fetchVideo: browseVideoPreviews,
      priorityVersionIdsRef: previewPriority.idsRef,
      priorityEpoch: previewPriority.epoch
    })

  const versionsLabel = (item: PendingVersion) => {
    const owned = ownedByModel.get(item.modelId)?.length ?? 0
    const pendingForModel = pending.filter((p) => p.modelId === item.modelId).length
    const total =
      item.totalVersions && item.totalVersions > 0
        ? item.totalVersions
        : Math.max(owned + pendingForModel, owned)
    return t('pending.versionsCount', { owned, total })
  }

  const progressPct =
    versionScanProgress && versionScanProgress.total > 0
      ? Math.min(100, Math.round((versionScanProgress.current / versionScanProgress.total) * 100))
      : 0

  const applySideFilter = useCallback(
    (next: PendingSideFilter) => {
      setSideFilter(next)
      // Keep modelTypeFilter — status/base stacks with Model types.
      if (next.type === 'all' || next.type === 'alwaysUpdate') setModelTypeFilter(null)
      if (next.type === 'skipped') setShowSkipped(true)
      if (next.type === 'unseen') {
        setShowSkipped(true)
        const snap = new Set<number>()
        for (const row of baseRows) {
          if (row.item.skipped || row.item.forgotten) continue
          if (!pendingSeenRef.current[row.item.versionId]) snap.add(row.item.versionId)
        }
        unseenSnapshotRef.current = snap
      }
      if (next.type === 'forgotten') setShowForgotten(true)
    },
    [baseRows]
  )

  const applyModelTypeFilter = useCallback((name: string) => {
    // Model types are offer filters; the Always update view lists models, so a type leaves it.
    setSideFilter((prev) => (prev.type === 'alwaysUpdate' ? { type: 'all' } : prev))
    setModelTypeFilter((prev) =>
      prev && prev.toLowerCase() === name.toLowerCase() ? null : name
    )
  }, [])

  const sideFilterActive = useCallback(
    (f: PendingSideFilter) => {
      if (f.type !== sideFilter.type) return false
      if (f.type === 'baseModel' && sideFilter.type === 'baseModel') {
        return baseModelsMatch(f.name, sideFilter.name)
      }
      return true
    },
    [sideFilter]
  )

  const modelTypeFilterActive = useCallback(
    (name: string) =>
      Boolean(modelTypeFilter && modelTypeFilter.toLowerCase() === name.toLowerCase()),
    [modelTypeFilter]
  )

  // One Tab stop for the card grid, arrows move it (as Early access / Incomplete).
  useCardRoving(previewGridRef)

  // The folder / tag row of an Updates card (offer cards and Always update cards share it).
  const renderOfferTagRow = (item: PendingVersion, owned: InventoryRecord | undefined) => {
    const rawTags = item.civitaiTags?.length
      ? item.civitaiTags
      : owned?.civitaiTags
    const cardTags = expandCivitaiTagNames(rawTags)
    // Owned library route stays sticky (same as Library). Unowned offers use live priority.
    const effectiveRoutingTag = (() => {
      const ownedRt = owned?.routingTag?.trim() || ''
      if (
        ownedRt &&
        !isUnsortedRoutingTag(ownedRt) &&
        findRuleForTag(ownedRt, tagRules)
      ) {
        return ownedRt
      }
      return (
        liveFolderRoutingTag(cardTags, tagRules)?.trim() ||
        ownedRt ||
        ''
      )
    })()
    const folderLabel = shortCardFolderLabel(
      effectiveRoutingTag || null,
      owned?.baseModel || item.baseModel,
      tagRules,
      loraFolder,
      checkpointFolder,
      { outputFolder: owned?.outputFolder ?? item.existingFolder }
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
    if (!assignedLeadLabel && shownTags.length === 0 && extraTagCount === 0) return null
    return (
      <div className="tag-row library-card-tags">
        {assignedLeadLabel ? (
          <button
            type="button"
            className={`tag-chip library-assign-chip ${
              owned?.routingLocked
                ? 'library-assign-chip-locked'
                : 'library-assign-chip-route'
            }`}
            title={
              owned?.routingLocked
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
                item,
                owned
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
            pausedTags,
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
                openTagInFolders(tag, item, owned)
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
            pausedTags={pausedTags}
            onTagClick={(tag) => openTagInFolders(tag, item, owned)}
          />
        ) : null}
      </div>
    )
  }

  const openDetails = (item: PendingVersion) =>
    onOpenModelDetail?.({
      kind: 'browse',
      modelId: item.modelId,
      versionId: item.versionId,
      name: item.modelName,
      previewUrl: item.previewUrl,
      domain: 'red'
    })

  // The user's own Hide seen / Hide confirmed choice is what the stored prefs keep.
  const onHideSeenChange = (checked: boolean) => {
    setHideSeen(checked)
    view.set({ hideSeen: checked })
  }
  const onHideConfirmedChange = (checked: boolean) => {
    setHideConfirmed(checked)
    view.set({ hideConfirmed: checked })
  }
  const toggleMarkSeenMode = () => {
    const next = !markSeenMode
    setMarkSeenMode(next)
    // Like reviewing a backlog: turn Hide seen on with the mode.
    if (next) onHideSeenChange(true)
  }

  // The toolbar on PageToolbar (the existing classes and order) plus the sort direction.
  const toolbar = (
    <div className="gallery-panel-head library-panel-head">
      <PageToolbar
        className="library-results-title-row"
        search={{
          value: search,
          onChange: setSearch,
          placeholder: t('pending.searchPlaceholder'),
          className: 'library-model-search'
        }}
        filters={
          <>
            <label
              className={`checkbox-field${!headerToggleAvailability.showSkipped ? ' is-unavailable' : ''}`}
              title={
                !headerToggleAvailability.showSkipped
                  ? t('common.filterToggleEmpty')
                  : t('pending.showSkippedTitle')
              }
            >
              <input
                type="checkbox"
                checked={showSkipped}
                disabled={!headerToggleAvailability.showSkipped}
                onChange={(e) => setShowSkipped(e.target.checked)}
              />
              {t('pending.showSkipped')}
            </label>
            <label
              className={`checkbox-field missing-hide-seen${!headerToggleAvailability.hideSeen ? ' is-unavailable' : ''}`}
              title={
                !headerToggleAvailability.hideSeen
                  ? t('common.filterToggleEmpty')
                  : t('pending.hideSeenHint')
              }
            >
              {/* An unavailable toggle hides nothing, so it shows off (also before the auto switch-off). */}
              <input
                type="checkbox"
                checked={hideSeenOn}
                disabled={!headerToggleAvailability.hideSeen}
                onChange={(e) => onHideSeenChange(e.target.checked)}
              />
              {t('pending.hideSeen')}
            </label>
            <label
              className={`checkbox-field${!headerToggleAvailability.hideConfirmed ? ' is-unavailable' : ''}`}
              title={
                !headerToggleAvailability.hideConfirmed
                  ? t('common.filterToggleEmpty')
                  : t('pending.hideConfirmedHint')
              }
            >
              <input
                type="checkbox"
                checked={hideConfirmedOn}
                disabled={!headerToggleAvailability.hideConfirmed}
                onChange={(e) => onHideConfirmedChange(e.target.checked)}
              />
              {t('pending.hideConfirmed')}
            </label>
          </>
        }
        modes={
          <>
            <button
              type="button"
              className={`btn-sm browse-ban-toggle ${markSeenMode ? 'browse-ban-toggle-on' : 'browse-ban-toggle-off'}`}
              onClick={toggleMarkSeenMode}
              title={t('pending.markSeenModeTitle')}
              aria-pressed={markSeenMode}
            >
              {markSeenMode ? t('pending.markSeenModeOn') : t('pending.markSeenModeOff')}
            </button>
            <button
              type="button"
              className={`btn-sm browse-ban-toggle ${forgetFunctionMode ? 'browse-ban-toggle-on' : 'browse-ban-toggle-off'}`}
              onClick={() => {
                setForgetFunctionMode((v) => !v)
                if (!forgetFunctionMode && banMode) {
                  setBanMode(false)
                  onBanFunctionModeChange?.(false)
                }
              }}
              title={t('missingTab.forgetModeTitle')}
              aria-pressed={forgetFunctionMode}
            >
              {forgetFunctionMode ? t('missingTab.forgetModeOn') : t('missingTab.forgetModeOff')}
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
              <option key={opt} value={opt}>
                {t(`gallery.ratingFilter.${opt}`)}
              </option>
            ))}
          </select>
        }
        sort={{
          label: t('listSort.label'),
          className: 'library-sort',
          selectClassName: sortMode !== 'recent' ? 'filtered' : undefined,
          value: sortMode,
          options: PENDING_SORT_OPTIONS.map((key) => ({ value: key, label: t(`listSort.${key}`) })),
          onChange: (value) => setSortMode(normalizePendingSort(value)),
          ascending: sortAscending,
          onToggleDirection: () => setSortAscending((v) => !v),
          directionLabel: t('listSort.sortDirToggle'),
          directionClassName: 'library-sort-dir'
        }}
        controlsEnd={
          <>
            {versionScanning && (
              <span className="muted pending-scan-inline">
                {versionScanProgress
                  ? `${versionScanProgress.current}/${versionScanProgress.total}`
                  : t('pending.checking')}
                {versionScanProgress && versionScanProgress.total > 0 ? (
                  <span className="pending-scan-mini-bar" aria-hidden>
                    <span style={{ width: `${progressPct}%` }} />
                  </span>
                ) : null}
              </span>
            )}
            <button
              type="button"
              className="btn-sm"
              disabled={versionScanning || inventoryModelCount === 0}
              title={t('pending.checkLibraryTitle')}
              onClick={() => void onScanLibrary()}
            >
              {versionScanning ? t('pending.checking') : t('pending.checkLibrary')}
            </button>
            {!sidebarExpanded ? (
              <button
                type="button"
                className="tag-sidebar-rail-btn"
                aria-expanded={false}
                title={t('missingTab.expandSidebar')}
                onClick={() => setSidebarExpanded(true)}
              >
                «
              </button>
            ) : null}
          </>
        }
      />
    </div>
  )

  return (
    <div className="panel status-tab-panel pending-tab missing-tab-panel">
      {toolbar}
      {/* In Always update the line keeps its room while empty - Turn off clears and sets it without moving
          the cards. */}
      {assignMessage || sideFilter.type === 'alwaysUpdate' ? (
        <p className={`muted status-inline-msg${sideFilter.type === 'alwaysUpdate' ? ' status-inline-msg-reserved' : ''}`}
          title={sideFilter.type === 'alwaysUpdate' && assignMessage ? assignMessage : undefined}>
          {assignMessage}
        </p>
      ) : null}
      <div className="gallery-layout missing-gallery-layout">
        <div className="gallery-body-row">
          <div className="gallery-main">
            <div className="gallery-panel">
              <div className="gallery-main-scroll missing-main-scroll">
                {sideFilter.type === 'alwaysUpdate' ? (
                  !alwaysUpdateCards.length ? (
                    <EmptyState>{t('pending.alwaysUpdateEmpty')}</EmptyState>
                  ) : (
                    <div
                      ref={previewGridRef}
                      className="gallery-grid status-card-grid"
                      role="group"
                      aria-label={t('gallery.alwaysUpdateFilter')}
                    >
                      {alwaysUpdateCards.map(({ row, offers, owned, source, turnedOff }) => {
                        const name = modelNameText(row.modelName || `Model #${row.modelId}`, t)
                        const offerState = (offer: PendingVersion): string => {
                          if (offer.skipped) return t('pending.skippedBadge')
                          const q = queueByVersionId.get(offer.versionId)
                          if (q?.status === 'downloading') return t('pending.downloadingNow')
                          if (q?.status === 'queued') {
                            return queuePaused ? t('pending.queuedPaused') : t('pending.queuedReady')
                          }
                          if (q?.status === 'failed') return t('downloadsStrip.statusFailed')
                          if (pipelineVersionIds.has(offer.versionId)) return t('pending.temporaryBadge')
                          return t('pending.alwaysUpdateNotQueued')
                        }
                        const thumb = source
                          ? resolveModelCardThumb(source, previewOverrides[source.versionId], browseCards[source.versionId])
                          : { urls: [] as string[], videoUrl: undefined, unavailable: undefined }
                        const ratingInfo = source ? describeNsfwRatingForCard(source.nsfw, source.nsfwLevel) : null
                        const newest = offers[offers.length - 1]
                        // The body of a regular Updates card — the newest offer, else
                        // the owned library version.
                        const bodyItem = newest ?? ownedAsOfferBody(row.modelId, row.modelName || name, owned)
                        const newestQueue = newest ? queueByVersionId.get(newest.versionId) : undefined
                        const queueFoot =
                          newestQueue?.status === 'queued'
                            ? queuePaused
                              ? t('pending.queuedPaused')
                              : t('pending.queuedReady')
                            : newestQueue?.status === 'failed'
                              ? t('downloadsStrip.statusFailed')
                              : ''
                        const newestDownloading = newestQueue?.status === 'downloading'
                        const newestQueued = newestQueue?.status === 'queued'
                        const bodyType = newest || owned ? resolveModelType(bodyItem, owned) : undefined
                        const openModelDetails =
                          onOpenModelDetail && source
                            ? () =>
                                onOpenModelDetail({
                                  kind: 'browse',
                                  modelId: row.modelId,
                                  versionId: source.versionId,
                                  name: row.modelName || name,
                                  previewUrl: newest?.previewUrl ?? source.previewUrl,
                                  domain: 'red'
                                })
                            : undefined
                        return (
                          <StatusModelCard
                            key={row.modelId}
                            className={[
                              'pending-always-update-card',
                              // The queue look of a regular Updates card.
                              newestQueued || newestDownloading ? 'in-queue' : '',
                              newestQueued || newestDownloading
                                ? newestQueue?.manual === true
                                  ? 'queue-manual'
                                  : 'queue-auto'
                                : '',
                              newestDownloading ? 'status-downloading' : '',
                              newestQueued ? 'status-queued' : '',
                              bodyType?.toUpperCase() === 'CHECKPOINT' ? 'library-checkpoint' : '',
                              turnedOff ? 'pending-card-temporary' : ''
                            ]
                              .filter(Boolean)
                              .join(' ')}
                            dataModelId={row.modelId}
                            title={row.modelName || name}
                            cardPage="updates"
                            cardFocus="roving"
                            cardActions={{ details: openModelDetails }}
                            meta={
                              <ModelCardInfo
                                versionName={bodyItem.versionName}
                                versionSource={{
                                  modelName: bodyItem.modelName,
                                  versionName: bodyItem.versionName,
                                  modelDescription: bodyItem.modelDescription,
                                  versionDescription: bodyItem.versionDescription
                                }}
                                baseModel={bodyItem.baseModel}
                                modelType={bodyType}
                                downloadCount={bodyItem.downloadCount}
                                thumbsUpCount={bodyItem.thumbsUpCount}
                              >
                                <span className="pending-always-update-sr">
                                  {turnedOff
                                    ? t('gallery.alwaysUpdateTurnedOff', { name })
                                    : t('gallery.alwaysUpdateBadgeHint')}
                                </span>
                                {/* Without an offer the real version total is not known locally. */}
                                {newest ? (
                                  <div className="status-card-detail muted">{versionsLabel(newest)}</div>
                                ) : null}
                                {renderOfferTagRow(bodyItem, owned)}
                                {offers.length ? (
                                  <div className="muted pending-always-update-offers">
                                    {offers.map((offer) => (
                                      <span key={offer.versionId}>
                                        {offer.versionName} · {offerState(offer)}
                                      </span>
                                    ))}
                                  </div>
                                ) : null}
                              </ModelCardInfo>
                            }
                            thumbBadges={
                              turnedOff ? undefined : <AlwaysUpdateThumbIcon hint={t('gallery.alwaysUpdateBadgeHint')} />
                            }
                            statusFoot={queueFoot || undefined}
                            badges={
                              ratingInfo ? <RatingBadge rating={ratingInfo} className="gallery-card-rating" /> : undefined
                            }
                            previewUrl={thumb.urls[0]}
                            previewVersionId={source?.versionId}
                            previewUrls={thumb.urls}
                            previewUnavailable={thumb.unavailable}
                            videoUrl={thumb.videoUrl}
                            videoPreviews={browseVideoPreviews}
                            videoAvailability={
                              source ? videoPreviewAvailabilityFor(source, previewOverrides[source.versionId]) : undefined
                            }
                            videoFetch={source ?? undefined}
                            onPreviewAllFailed={source ? () => markPreviewBroken(source.versionId) : undefined}
                            titleActions={
                              <>
                                {openModelDetails ? (
                                  <CardDetailButton title={t('gallery.modelDetails')} onClick={openModelDetails} />
                                ) : null}
                                <CardWebButton
                                  title={t('gallery.openOnCivitai')}
                                  onClick={() =>
                                    void window.api.openExternal(
                                      getModelPageUrl('red', row.modelId, source?.versionId)
                                    )
                                  }
                                />
                              </>
                            }
                            actions={
                              <>
                              <button
                                type="button"
                                className="pending-always-update-off"
                                disabled={turnedOff || autoUpdateBusyIds.has(row.modelId)}
                                title={t('pending.alwaysUpdateTurnOffHint')}
                                aria-label={`${t('pending.alwaysUpdateTurnOff')}: ${name}`}
                                onClick={() => void turnOffAlwaysUpdate(row.modelId, row.modelName || name)}
                              >
                                {t('pending.alwaysUpdateTurnOff')}
                              </button>
                              {onOpenInLibrary ? (
                                <button
                                  type="button"
                                  aria-label={`${t('pending.openInLibrary')}: ${name}`}
                                  onClick={() => onOpenInLibrary(row.modelId, row.modelName || name)}
                                >
                                  {t('pending.openInLibrary')}
                                </button>
                              ) : null}
                              </>
                            }
                          />
                        )
                      })}
                    </div>
                  )
                ) : listLoading && !pending.length ? (
                  <CardGridSkeleton />
                ) : !visibleRows.length ? (
                  <EmptyState>
                    {sideFilter.type === 'forgotten' || showForgotten
                      ? t('pending.emptyForgottenHint')
                      : t('pending.emptyHint')}
                  </EmptyState>
                ) : (
                  <div ref={previewGridRef} className="gallery-grid status-card-grid">
                    {visibleRows.map((row) => {
                      const item = row.item
                      const temporary = Boolean(row.temporary)
                      const banned = isBanned(item)
                      const busy = busyVersionIds.has(item.versionId)
                      const owned = ownedPrimaryByModel.get(item.modelId)
                      const forgotten = Boolean(item.forgotten)
                      const skipped = Boolean(item.skipped) && !forgotten
                      const isSeen = Boolean(pendingSeenByVersionId[item.versionId])
                      const canMarkSeen =
                        !temporary && markSeenMode && !isSeen && !forgotten
                      const mt = resolveModelType(item, owned)
                      const nsfw = resolveNsfw(item, owned)
                      const ratingInfo = describeNsfwRatingForCard(nsfw.nsfw, nsfw.nsfwLevel)
                      const queueItem = queueByVersionId.get(item.versionId)
                      const sessionConfirmed = !banned && sessionConfirmedIds.has(item.versionId)
                      const isDownloading = !banned && queueItem?.status === 'downloading'
                      const isQueued =
                        !banned && (queueItem?.status === 'queued' ||
                        (sessionConfirmed && !isDownloading && queueItem?.status !== 'failed'))
                      const isFailed = queueItem?.status === 'failed'
                      const inQueue = isDownloading || isQueued
                      // Q = what the Download button does, only while it shows and is enabled. On a
                      // forgotten offer the button's approve() does nothing, so Q leaves the key alone.
                      const canQueue = !temporary && !skipped && !inQueue && !busy && !forgotten
                      // An Always update offer still listed is not in the strip (Manual queue, Early access,
                      // failed): mark it, offer Download, no on/off toggle (turn off under the Always update filter).
                      const autoUpdate = autoUpdateModelIds.has(item.modelId)
                      const queueFoot = temporary
                        ? ''
                        : isDownloading
                          ? ''
                          : isQueued
                            ? queuePaused
                              ? t('pending.queuedPaused')
                              : t('pending.queuedReady')
                            : isFailed
                              ? t('downloadsStrip.statusFailed')
                              : ''
                      const cardClass = [
                        banned ? 'banned pending-card-banned' : '',
                        !banned && (temporary || (sessionConfirmed && showTemporaryUpdates))
                          ? 'pending-card-temporary'
                          : '',
                        forgotten ? 'status-forgotten' : '',
                        skipped ? 'status-skipped' : '',
                        !temporary && inQueue ? 'in-queue' : '',
                        !temporary && inQueue && queueItem?.manual === true ? 'queue-manual' : '',
                        !temporary && inQueue && queueItem?.manual !== true ? 'queue-auto' : '',
                        !temporary && isDownloading ? 'status-downloading' : '',
                        !temporary && isQueued ? 'status-queued' : ''
                      ]
                        .filter(Boolean)
                        .join(' ')
                      const previewSource = pendingCardPreviewSource(
                        item,
                        owned,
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

                      return (
                        <StatusModelCard
                          key={item.versionId}
                          className={[
                            cardClass,
                            skipped ? 'pending-card-skipped' : '',
                            skipped && skipHeldIds.has(item.versionId) ? 'pending-card-skip-held' : '',
                            forgotten ? 'missing-card-forgotten' : '',
                            isSeen ? 'is-ban-seen' : '',
                            mt.toUpperCase() === 'CHECKPOINT' ? 'library-checkpoint' : ''
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          dataBanSeenPending={canMarkSeen ? item.versionId : undefined}
                          title={item.modelName}
                          onContextMenu={(e) => openContextMenu(e, row)}
                          cardPage="updates"
                          cardFocus="roving"
                          cardActions={{
                            details: onOpenModelDetail ? () => openDetails(item) : undefined,
                            seen: canMarkSeen ? () => queuePendingSeen(item.versionId) : undefined,
                            queue: canQueue ? () => void approve(item) : undefined
                          }}
                          onPointerEnter={
                            canMarkSeen ? (e) => armSeenOnEnter(item.versionId, e) : undefined
                          }
                          onPointerLeave={
                            canMarkSeen
                              ? (e) => tryMarkSeenOnSideLeave(item.versionId, e)
                              : undefined
                          }
                          meta={
                            <ModelCardInfo
                              versionName={item.versionName}
                              versionSource={{
                                modelName: item.modelName,
                                versionName: item.versionName,
                                modelDescription: item.modelDescription,
                                versionDescription: item.versionDescription
                              }}
                              baseModel={item.baseModel}
                              modelType={mt}
                              downloadCount={item.downloadCount}
                              thumbsUpCount={item.thumbsUpCount}
                              statusChips={
                                banned || temporary ||
                                forgotten ||
                                skipped ||
                                (isSeen && !forgotten && !temporary) ? (
                                  <>
                                    {banned || temporary ? (
                                      <span className="status-card-skipped-badge">
                                        {t(banned ? 'pending.bannedBadge' : 'pending.temporaryBadge')}
                                      </span>
                                    ) : null}
                                    {forgotten ? (
                                      <span className="status-card-skipped-badge">
                                        {t('pending.forgottenBadge')}
                                      </span>
                                    ) : null}
                                    {skipped ? (
                                      <span className="status-card-skipped-badge">
                                        {t('pending.skippedBadge')}
                                      </span>
                                    ) : null}
                                    {isSeen && !forgotten && !temporary ? (
                                      <span className="status-card-skipped-badge">
                                        {t('pending.seenBadge')}
                                      </span>
                                    ) : null}
                                  </>
                                ) : null
                              }
                            >
                              {!temporary && autoUpdate ? (
                                <span className="pending-always-update-sr">{t('gallery.alwaysUpdateBadgeHint')}</span>
                              ) : null}
                              <div className="status-card-detail muted">{versionsLabel(item)}</div>
                              {renderOfferTagRow(item, owned)}
                            </ModelCardInfo>
                          }
                          thumbBadges={
                            !temporary && autoUpdate ? (
                              <AlwaysUpdateThumbIcon hint={t('gallery.alwaysUpdateBadgeHint')} />
                            ) : undefined
                          }
                          statusFoot={queueFoot || undefined}
                          badges={
                            ratingInfo ? <RatingBadge rating={ratingInfo} className="gallery-card-rating" /> : undefined
                          }
                          previewUrl={cardThumb.urls[0]}
                          previewVersionId={item.versionId}
                          previewUrls={cardThumb.urls}
                          previewUnavailable={cardThumb.unavailable}
                          videoUrl={cardThumb.videoUrl}
                          videoPreviews={browseVideoPreviews}
                          videoAvailability={videoAvailability}
                          videoFetch={previewSource}
                          onPreviewAllFailed={() => markPreviewBroken(item.versionId)}
                          titleActions={
                            <>
                              <CardDetailButton
                                title={t('gallery.modelDetails')}
                                onClick={() => openDetails(item)}
                              />
                              <CardWebButton
                                title={t('gallery.openOnCivitai')}
                                onClick={() =>
                                  void window.api.openExternal(
                                    getModelPageUrl('red', item.modelId, item.versionId)
                                  )
                                }
                              />
                              {!temporary && forgetFunctionMode && (
                                <CardBanButton
                                  className={`electron-no-drag${forgotten ? ' is-unban' : ''}`}
                                  disabled={busy}
                                  title={t('missingTab.forgetHint')}
                                  onClick={() => forgetVersion(item)}
                                />
                              )}
                              {!temporary && banMode && (
                                <CardBanButton
                                  className="electron-no-drag"
                                  disabled={busy}
                                  title={t('pending.banHint')}
                                  onClick={() => requestBan(item)}
                                />
                              )}
                            </>
                          }
                          actions={
                            temporary ? (
                              onOpenInLibrary ? (
                                <button
                                  type="button"
                                  onClick={() => onOpenInLibrary(item.modelId, item.modelName)}
                                >
                                  {t('pending.openInLibrary')}
                                </button>
                              ) : null
                            ) : (
                              <>
                                {/* In Mark-seen mode a card that can be marked shows a visible Mark seen
                                    button first (click, side-leave, S and the menu item stay). */}
                                {canMarkSeen ? (
                                  <button type="button" onClick={() => queuePendingSeen(item.versionId)}>
                                    {t('pending.markSeen')}
                                  </button>
                                ) : null}
                                {skipped ? (
                              <>
                                <button
                                  type="button"
                                  disabled={busy}
                                  title={t('pending.unskipHint')}
                                  onClick={() => void unskipVersion(item)}
                                >
                                  {t('pending.unskip')}
                                </button>
                                {onOpenInLibrary ? (
                                  <button
                                    type="button"
                                    onClick={() => onOpenInLibrary(item.modelId, item.modelName)}
                                  >
                                    {t('pending.openInLibrary')}
                                  </button>
                                ) : null}
                              </>
                            ) : inQueue ? (
                              <>
                                <button type="button" className="status-queue-btn" disabled>
                                  {isDownloading
                                    ? t('pending.downloadingNow')
                                    : queuePaused
                                      ? t('pending.queuedPaused')
                                      : t('pending.queuedReady')}
                                </button>
                                {onOpenInLibrary ? (
                                  <button
                                    type="button"
                                    onClick={() => onOpenInLibrary(item.modelId, item.modelName)}
                                  >
                                    {t('pending.openInLibrary')}
                                  </button>
                                ) : null}
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  className="status-queue-btn"
                                  disabled={busy}
                                  title={t('pending.queueHint')}
                                  onClick={() => void approve(item)}
                                >
                                  {t('pending.queueDownload')}
                                </button>
                                {autoUpdate ? null : (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    title={t('pending.alwaysUpdateHint')}
                                    onClick={() => void alwaysUpdate(item)}
                                  >
                                    {t('pending.alwaysUpdate')}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={busy}
                                  title={t('pending.skipHint')}
                                  onClick={() => void skipVersion(item)}
                                >
                                  {t('pending.skip')}
                                </button>
                                {onOpenInLibrary ? (
                                  <button
                                    type="button"
                                    onClick={() => onOpenInLibrary(item.modelId, item.modelName)}
                                  >
                                    {t('pending.openInLibrary')}
                                  </button>
                                ) : null}
                              </>
                                )}
                              </>
                            )
                          }
                        />
                      )
                    })}
                  </div>
                )}

                <ResultsPager
                  mode={displayMode === 'pages' ? 'pages' : 'lazy'}
                  page={resultsWindow.page}
                  totalPages={resultsWindow.totalPages}
                  totalItems={resultsWindow.totalItems}
                  pageSize={resultsPageSize}
                  shownCount={visibleRows.length}
                  hasMoreLazy={resultsWindow.hasMoreLazy}
                  onPrev={resultsWindow.prevPage}
                  onNext={resultsWindow.nextPage}
                  onExpandLazy={resultsWindow.expandLazy}
                />
              </div>
            </div>
          </div>

          {sidebarExpanded ? (
            <aside className="tag-sidebar">
              <div className="tag-sidebar-head">
                <div className="tag-sidebar-head-row">
                  <h3>{t('pending.sidebarTitle')}</h3>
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
                <input
                  type="search"
                  className="sidebar-tag-search"
                  value={sidebarSearch}
                  onChange={(e) => setSidebarSearch(e.target.value)}
                  placeholder={t('gallery.sidebarBaseModelSearchPlaceholder')}
                  aria-label={t('gallery.sidebarBaseModelSearchPlaceholder')}
                />
                <button
                  type="button"
                  className={`sidebar-tag ${
                    sideFilterActive({ type: 'all' }) && !modelTypeFilter ? 'active' : ''
                  }`}
                  onClick={() => applySideFilter({ type: 'all' })}
                >
                  <span className="tag-name">{t('gallery.allModels')}</span>
                  <span className="muted tag-count-inline">{allCount}</span>
                </button>
                <button
                  type="button"
                  className={`sidebar-tag ${sideFilterActive({ type: 'unseen' }) ? 'active' : ''}`}
                  onClick={() => applySideFilter({ type: 'unseen' })}
                >
                  <span className="tag-name">{t('pending.filterUnseen')}</span>
                  <span className="muted tag-count-inline">{unseenCount}</span>
                </button>
                <button
                  type="button"
                  className={`sidebar-tag ${sideFilterActive({ type: 'skipped' }) ? 'active' : ''}`}
                  onClick={() => applySideFilter({ type: 'skipped' })}
                >
                  <span className="tag-name">{t('pending.showSkipped')}</span>
                  <span className="muted tag-count-inline">{skippedCount}</span>
                </button>
                {autoUpdateModels.length > 0 || sideFilter.type === 'alwaysUpdate' ? (
                  <button
                    type="button"
                    className={`sidebar-tag ${sideFilterActive({ type: 'alwaysUpdate' }) ? 'active' : ''}`}
                    onClick={() => applySideFilter({ type: 'alwaysUpdate' })}
                    title={t('pending.alwaysUpdateFilterHint')}
                  >
                    <span className="tag-name">{t('gallery.alwaysUpdateFilter')}</span>
                    <span className="muted tag-count-inline">{autoUpdateModels.length}</span>
                  </button>
                ) : null}
                {typeCounts.length ? (
                  <>
                    <h4 className="sidebar-section-title">{t('pending.sidebarTypes')}</h4>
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

                {filteredBaseModelCounts.length ? (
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
                          onClick={() =>
                            applySideFilter({ type: 'baseModel', name: baseModelLabel(name) })
                          }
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

      {banConfirmation}

      {forgetConfirmation}
      {contextMenu && (
        <ContextMenuPortal
          open
          x={contextMenu.x}
          y={contextMenu.y}
          menuRef={contextMenuRef}
          onClose={() => setContextMenu(null)}
        >
            <div className="context-menu-title">{modelNameText(contextMenu.modelName, t)}</div>
            <button
              {...contextMenuButtonProps(() => {
                void window.api.openExternal(
                  getModelPageUrl('red', contextMenu.modelId, contextMenu.versionId)
                )
              }, () => setContextMenu(null))}
            >
              {t('gallery.openOnCivitai')}
            </button>
            {onOpenModelDetail && (
              <button {...contextMenuButtonProps(() => onOpenModelDetail({
                kind: 'browse', modelId: contextMenu.modelId,
                versionId: contextMenu.versionId, name: contextMenu.modelName,
                previewUrl: contextMenu.row.item.previewUrl, domain: 'red'
              }), () => setContextMenu(null))}>
                {t('gallery.modelDetails')}
              </button>
            )}
            {onOpenInLibrary && (
              <button {...contextMenuButtonProps(() => onOpenInLibrary(contextMenu.modelId, contextMenu.modelName), () => setContextMenu(null))}>
                {t('pending.openInLibrary')}
              </button>
            )}
            {isBanned(contextMenu.row.item) && (
              <button disabled={busyVersionIds.has(contextMenu.versionId)}
                {...contextMenuButtonProps(() => void unban(contextMenu.row.item), () => setContextMenu(null))}>
                {t('modelActions.unban')}
              </button>
            )}
            {!contextMenu.row.temporary && !isBanned(contextMenu.row.item) && (
              <>
                {!contextMenu.row.item.skipped && !queueByVersionId.has(contextMenu.versionId) && (
                  <button {...contextMenuButtonProps(() => {
                    void approve(contextMenu.row.item)
                  }, () => setContextMenu(null))}>
                    {t('pending.queueDownload')}
                  </button>
                )}
                {pendingSeenByVersionId[contextMenu.versionId] ? (
                  <button
                    {...contextMenuButtonProps(() => {
                      void clearPendingSeenMark(contextMenu.versionId)
                    }, () => setContextMenu(null))}
                  >
                    {t('pending.unmarkSeen')}
                  </button>
                ) : (
                  <button
                    {...contextMenuButtonProps(() => {
                      queuePendingSeen(contextMenu.versionId, { force: true })
                    }, () => setContextMenu(null))}
                  >
                    {t('pending.markSeen')}
                  </button>
                )}
                {!contextMenu.row.item.skipped ? (
                  <>
                    <button
                      {...contextMenuButtonProps(() => {
                        void skipVersion(contextMenu.row.item)
                      }, () => setContextMenu(null))}
                    >
                      {t('pending.skip')}
                    </button>
                  </>
                ) : (
                  <button
                    {...contextMenuButtonProps(() => {
                      void unskipVersion(contextMenu.row.item)
                    }, () => setContextMenu(null))}
                  >
                    {t('pending.unskip')}
                  </button>
                )}
                <BanMenuRow target={{ modelId: contextMenu.row.item.modelId, modelName: contextMenu.row.item.modelName,
                  versionId: contextMenu.row.item.versionId, baseModel: contextMenu.row.item.baseModel }}
                  onDefault={() => requestBan(contextMenu.row.item)}
                  onClose={() => setContextMenu(null)}
                  onSelect={(scope, resolved) => confirmBan({ ...contextMenu.row.item,
                    versionId: resolved.versionId ?? contextMenu.row.item.versionId }, scope === 'model')} />
                <button className="context-menu-danger" {...contextMenuButtonProps(() => {
                  void forgetVersion(contextMenu.row.item)
                }, () => setContextMenu(null))}>
                  {t('modelActions.forget')}
                </button>
              </>
            )}
        </ContextMenuPortal>
      )}
      {quickAssignTarget && onSaveTagRules ? (
        <AssignModelToTagModal
          key={`${quickAssignTarget.item.versionId}:${quickAssignTarget.initialTag ?? ''}`}
          modelName={quickAssignTarget.item.modelName}
          modelTags={expandCivitaiTagNames(
            quickAssignTarget.item.civitaiTags?.length
              ? quickAssignTarget.item.civitaiTags
              : quickAssignTarget.owned?.civitaiTags
          )}
          suggestions={folderTagSuggestions}
          initialQuery={quickAssignTarget.initialTag}
          initialScope="rules"
          disabled={assignBusy}
          busy={assignBusy}
          onClose={closeQuickAssign}
          onConfirm={(tag, linkedModelTags) =>
            assignFolderForPending(tag, linkedModelTags)
          }
        />
      ) : null}
      <FloatingMarkSeenToggle
        active={markSeenMode}
        label={t('pending.markSeenModeOn')}
        title={t('pending.markSeenModeTitle')}
        onTurnOff={() => setMarkSeenMode(false)}
      />
    </div>
  )
})
