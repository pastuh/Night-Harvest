import { useForgetModel, useOnModelForgotten } from '../hooks/useForgetModel'
import { useBanScope } from '../hooks/useBanScope'
import { BanMenuRow } from './BanMenuRow'
import { matchesSelection } from '../../../shared/model-actions'
import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useImperativeHandle, useMemo, useRef, useState, startTransition, forwardRef, type MouseEvent } from 'react'
import { flushSync } from 'react-dom'
import type {
  ContentFilter,
  DownloadQueueItem,
  InventoryRecord,
  TagCount,
  TagFolderRule,
  WatchRuleTestModel,
  WatchRuleTestResult,
  RuleCrawlStatus,
  AppStatus,
  WatchRule,
  DeferredFailureKind
} from '../../../shared/types'
import {
  aggregateResultTags,
  browseHasMorePages,
  browseModelDedupeKey,
  preferBrowseModel,
  modelMatchesRuleBrowseFilter,
  parseRuleFilterTags,
  isDisplayablePreviewUrl,
  normalizePreviewDisplayUrl,
  getModelPageUrl
} from '../../../shared/utils'
import {
  browseCardFromInventoryRecord,
  browseCardVisibleDuringSearch,
  browseSearchMatchedModelIds,
  inventoryMatchesBrowseSearch,
  modelMatchesBrowseSearch
} from '../../../shared/browse-search'
import { browseIdQueryMatches, parseBrowseIdQuery } from '../../../shared/browse-id-query'
import { toPreviewSrc } from '../utils/preview-src'
import {
  countModelsByRatingFilter,
  matchesRatingFilter,
  ratingFilterToApiContent,
  RATING_FILTER_OPTIONS,
  type RatingFilter
} from '../../../shared/rating-filter'
import { countBrowseModelTypes, matchesBrowseModelType } from '../../../shared/browse-model-type'
import { displayFolderForTag, findRuleForTag, modelHasPolicyTag, resolveModelRoutingTag, expandCivitaiTagNames, compareTagNames, type TagPolicyOptions } from '../../../shared/tag-routing'
import { fuzzyTagMatch, modelHasFuzzyTag } from '../../../shared/tag-fuzzy'
import { isAwaitingAccessFailureKind, MISSING_UNAVAILABLE_DOWNLOAD_REASON } from '../../../shared/download-errors'
import { applyBrowseQueueAccess, isBrowseAwaitingAccess, isQueueAwaitingAccess, isQueueTransferConfirmed } from '../../../shared/browse-access'
import { browseCardLookupKey, currentCardsByLookupKey, mergeBrowseCardLists, mergeCurrentBrowseCards } from '../utils/browse-current-cards'
import { createTagCatalog, mergeIntoTagCatalog } from '../utils/browse-tag-catalog'
import { buildBaseFolderTagSuggestions } from '../utils/browse-tag-suggestions'
import { browseHeaderToggleAvailability, browseNotQueuedCounts } from '../utils/browse-summary-counts'
import { BrowseQualityPairCard } from './BrowseQualityPairCard'
import { BrowseModelCard } from './BrowseModelCard'
import {
  buildQualityTierPairUnits,
  tierScannableFromBrowse,
  findQualityPairMate,
  type QualityTierGridUnit,
  type QualityTierPairInfo
} from '../../../shared/quality-tier-pair'
import { mergeVideoDbOverrides, videoPreviewOverrideFromDbMeta, type ModelCardPreviewOverride } from '../utils/model-card-preview'
import type { ModelDetailTarget } from './ModelDetailModal'
import { contextMenuButtonProps, ContextMenuPortal } from '../utils/context-menu'
import { useT, type TranslateFn } from '../i18n/context'
import { useTagVisibility } from '../tag-visibility'
import { modelNameText } from '../utils/civitai-labels'
import { helpInline } from '../utils/help-inline'
import { TagAutocompleteInput } from './TagAutocompleteInput'
import { useResultsWindow } from '../hooks/useResultsWindow'
import { useLiveResultsAnchor } from '../hooks/useLiveResultsAnchor'
import { useGatedQueueMembership } from '../hooks/useDownloadQueue'
import { getDownloadQueueSnapshot } from '../utils/download-queue-store'
import { ResultsPager } from './ResultsPager'
import { scrollResultsAnchorIntoView } from '../utils/scroll-results'
import { browsePanelPropsEqual } from '../utils/browse-panel-equal'
import {
  normalizeResultsDisplayMode,
  normalizeResultsPageSize
} from '../../../shared/results-display'
import {
  BROWSE_SORT_OPTIONS,
  normalizeBrowseSort,
  type BrowseSort,
  type BrowseViewPrefs
} from '../view-prefs'
import { usePageView } from '../hooks/usePageView'
import { useCardContextMenu } from '../hooks/useCardContextMenu'
import { patchPageViewPrefs, resetPageView } from '../utils/page-view-store'
import { useCardRoving } from './card/useCardRoving'
import { PageToolbar } from './page/PageToolbar'
import { compareOptionalCount } from '../list-sort'
import { mapPreviewSrcs } from '../utils/preview-src'
import { createStableListCache } from '../utils/stable-list-cache'
import { createRecomputeThrottle } from '../utils/recompute-throttle'
import { stackedBarStyles } from '../utils/stacked-bar'
import { useOffscreenPause } from '../hooks/useOffscreenPause'
import { useStableCallback } from '../hooks/useStableCallback'
import { useRecomputeThrottle } from '../hooks/useRecomputeThrottle'
import { loadPreview } from '../utils/preview-loader'
import { useBrowsePreviewCache } from '../hooks/useBrowsePreviewCache'
import { usePreviewViewportPriority } from '../hooks/usePreviewViewportPriority'

function previewUrlsFor(model: WatchRuleTestModel): string[] {
  if (model.previewUrls?.length) return model.previewUrls
  return model.previewUrl ? [model.previewUrl] : []
}

function canShowQueueOnlyCard(item: DownloadQueueItem, queuePaused: boolean): boolean {
  if (item.failureKind === 'not_found' || item.reason === MISSING_UNAVAILABLE_DOWNLOAD_REASON) return false
  if (item.status === 'failed') return true
  if (item.status === 'downloading') return isQueueTransferConfirmed(item)
  if (item.status !== 'queued') return false
  return item.accessChecked === true || (item.manual === true && queuePaused) || isQueueAwaitingAccess(item)
}

function modelFromQueueItem(item: DownloadQueueItem, ownedVersionIds: Set<number>): WatchRuleTestModel {
  return {
    id: item.modelId,
    versionId: item.versionId,
    name: item.modelName,
    versionName: item.versionName,
    type: item.modelType,
    baseModel: item.baseModel ?? '',
    previewUrl: item.previewUrl,
    previewUrls: item.previewUrl ? [item.previewUrl] : [],
    tags: item.civitaiTags ?? [],
    nsfw: item.nsfw,
    nsfwLevel: item.nsfwLevel,
    creator: item.author,
    inInventory: ownedVersionIds.has(item.versionId),
    isBanned: false,
    isAwaitingAccess: isAwaitingAccessFailureKind(item.failureKind)
  }
}

function isBrowseAwaitingModel(model: WatchRuleTestModel, awaitingAccessVersionIds: Set<number>): boolean {
  return isBrowseAwaitingAccess(model, awaitingAccessVersionIds)
}

function isBrowseSettledModel(
  model: WatchRuleTestModel,
  awaitingAccessVersionIds: Set<number>
): boolean {
  return (
    model.inInventory ||
    model.isBanned ||
    isBrowseAwaitingModel(model, awaitingAccessVersionIds)
  )
}

interface Props {
  result: WatchRuleTestResult
  /** Latest membership flags while React is still rendering an older gallery snapshot. */
  currentModels?: WatchRuleTestModel[]
  tagRules: TagFolderRule[]
  inventory: InventoryRecord[]
  ownedVersionIds?: Set<number>
  contentFilter: ContentFilter
  queue?: DownloadQueueItem[]
  queuePaused?: boolean
  onContentFilterChange: (f: ContentFilter) => void
  onLoadMore: () => void
  onRetryDeferred?: () => Promise<void>
  loadingMore: boolean
  loadMoreError?: string | null
  onSearchWithTag?: (tag: string) => void
  searchingTag?: string | null
  onJumpToGallery?: (modelId: number, modelName?: string) => void
  onOpenModelDetail?: (target: ModelDetailTarget) => void
  /** Open Tag folders with search prefilled (card tag click). */
  onOpenTagFolders?: (tag: string) => void
  onSaveTagRules: (rules: TagFolderRule[]) => Promise<void>
  onQueueAll?: () => Promise<void>
  queueAllLoading?: boolean
  queueAllNotice?: string | null
  onRefreshInventory?: () => Promise<void>
  hiddenTags?: string[]
  onHiddenTagsChange?: (tags: string[]) => Promise<void>
  /** Permanent ban-by-tag — purple chips; also skip in gallery when hide blocked. */
  bannedTags?: string[]
  /** Pause/ban do not hide/skip when a Tag Folders rule has priority ≥ 2. */
  allowHighPriorityTagBypass?: boolean
  /** Forgotten models — always hidden in Browse (even when Show banned). */
  forgottenModelIds?: Set<number>
  incompleteModelIds?: Set<number>
  unavailableModelIds?: ReadonlySet<number>
  crawlStatus?: RuleCrawlStatus | null
  /** Enabled Browse rules + crawl status (for empty-state peek counts). */
  enabledBrowseRules?: WatchRule[]
  crawlStatusByRule?: Record<string, RuleCrawlStatus>
  nightMode?: boolean
  backfillCatalog?: boolean
  updateBrowseOnCrawl?: boolean
  /** Browse Tags popover counts (Settings → Tag stats). Default off. */
  showTagStats?: boolean
  deferredAwaitingCount?: number
  deferredVersionIds?: Set<number>
  unavailableVersionIds?: Set<number>
  /** Deferred versions that will unlock for free (wait). */
  deferredWaitVersionIds?: Set<number>
  /** Deferred rows that are a key / access problem (401, 403 other), by version. */
  deferredKeyKindByVersion?: ReadonlyMap<number, DeferredFailureKind>
  appStatus?: AppStatus
  uiExtended?: boolean
  banFunctionMode?: boolean
  onBanFunctionModeChange?: (enabled: boolean) => void | Promise<void>
  onBrowseModelBanChange?: (
    modelId: number,
    banned: boolean,
    stub?: { versionId?: number }
  ) => void
  /** Merge fetched pack sibling cards into the live Browse gallery. */
  onSeedBrowseModels?: (models: WatchRuleTestModel[]) => void
  crawlPageMeta?: {
    ruleId?: string
    ruleName?: string
    pageNumber: number
    pageModelsAdded: number
    pageModelsOnPage: number
    galleryTotal: number
    galleryStats?: import('../../../shared/types').BrowseGalleryStats
    catalogComplete?: boolean
    hasMorePages?: boolean
    pageQueued?: number
  } | null
  civitaiDomain?: 'com' | 'red' | 'both'
  crawlFetching?: boolean
  crawlProgress?: import('../../../shared/types').CrawlProgressPayload | null
  browseGalleryAwaiting?: boolean
  /** Active Browse rule — keyword filter applied to gallery when query has tag keywords */
  browseRule?: WatchRule | null
  browseSettledToEnd?: boolean
  browseSettledDimPercent?: number
  loraFolder?: string
  checkpointFolder?: string
  resultsDisplayMode?: import('../../../shared/results-display').ResultsDisplayMode
  resultsPageSize?: import('../../../shared/results-display').ResultsPageSize
  /**
   * Settings → Preserve filters. On: the page opens with its view from the page view store entry
   * `browse` (App stores it). Off: the entry starts from the defaults (with `defaultView` over them) at mount and ends
   * at unmount.
   */
  preserveView?: boolean
  /** Values over the defaults while Preserve filters is off (App: Hide awaiting from settings). */
  defaultView?: Partial<BrowseViewPrefs>
  /** The page's view after each change (App saves Hide awaiting in settings while Preserve filters is off). */
  onViewPrefsChange?: (prefs: BrowseViewPrefs) => void
  /** Session Yield — models that entered download pipeline (only grows). */
  sessionYieldCount?: number
  /** Pending Updates version IDs the user skipped — exclude from Browse unless Show skipped. */
  skippedPendingVersionIds?: Set<number>
  /** Forgotten Updates version IDs — always hidden on Browse. */
  bannedVersionIds?: Set<number>
  /** Active Updates offers — Browse hides these unless Show updates is on. */
  pendingUpdateVersionIds?: Set<number>
  /** False while keep-alive offscreen — pause scroll observers so inactive tabs do not expand mid-scroll. */
  isActive?: boolean
  /** Browse cards: play video preview on hover (Settings). */
  browseVideoPreviews?: boolean
}

interface ContextMenuState {
  x: number
  y: number
  model: WatchRuleTestModel
}

/** Imperative host — menu open must not re-render SearchBrowsePanel / gallery pipeline. */
const NO_TAG_SUGGESTIONS: string[] = []

type BrowseCardContextMenuHandle = {
  open: (e: MouseEvent, model: WatchRuleTestModel) => void
  close: () => void
}

const BrowseCardContextMenu = memo(
  forwardRef<
    BrowseCardContextMenuHandle,
    {
      queuePaused: boolean
      tagRules: TagFolderRule[]
      tagsInResults: TagCount[] | undefined
      hiddenTags: string[]
      onHiddenTagsChange?: (tags: string[]) => void | Promise<void>
      queueItemFor: (model: WatchRuleTestModel) => DownloadQueueItem | undefined
      isBanned: (model: WatchRuleTestModel) => boolean
      onViewDetails: (model: WatchRuleTestModel) => void
      onEnqueue: (model: WatchRuleTestModel) => void
      onDownloadNow: (model: WatchRuleTestModel) => void
      onBan: (model: WatchRuleTestModel, scope: 'version' | 'model') => void
      onDefaultBan: (model: WatchRuleTestModel) => void
      onUnban: (model: WatchRuleTestModel) => void
      onDeleteFromLibrary: (model: WatchRuleTestModel) => void
      onAssignTag: (model: WatchRuleTestModel, tag: string) => Promise<void>
      onHideTag: (tag: string) => void
      onJumpToGallery?: (modelId: number, modelName?: string) => void
      t: TranslateFn
    }
  >(function BrowseCardContextMenu(
    {
      queuePaused,
      tagRules,
      tagsInResults,
      hiddenTags,
      onHiddenTagsChange,
      queueItemFor,
      isBanned,
      onViewDetails,
      onEnqueue,
      onDownloadNow,
      onBan,
      onDefaultBan,
      onUnban,
      onDeleteFromLibrary,
      onAssignTag,
      onHideTag,
      onJumpToGallery,
      t
    },
    ref
  ) {
    const { menu: contextMenu, setMenu: setContextMenu, menuRef } = useCardContextMenu<Omit<ContextMenuState, 'x' | 'y'>>()
    const [assignTagOpen, setAssignTagOpen] = useState(false)
    const [assignTagQuery, setAssignTagQuery] = useState('')
    const [assignTagBusy, setAssignTagBusy] = useState(false)

    const close = useCallback(() => {
      setContextMenu(null)
      setAssignTagOpen(false)
      setAssignTagQuery('')
      setAssignTagBusy(false)
    }, [setContextMenu])

    useImperativeHandle(
      ref,
      () => ({
        open(e, model) {
          e.preventDefault()
          setAssignTagOpen(false)
          setAssignTagQuery('')
          setAssignTagBusy(false)
          flushSync(() => {
            setContextMenu({ x: e.clientX, y: e.clientY, model })
          })
        },
        close
      }),
      [close, setContextMenu]
    )

    const tagVisibility = useTagVisibility()
    // The folder suggestions are read only by the open tag picker; a crawl page does not rebuild them before.
    const folderNameSuggestions = useMemo(
      () => assignTagOpen ? buildBaseFolderTagSuggestions(tagRules, tagsInResults, tagVisibility) : NO_TAG_SUGGESTIONS,
      [assignTagOpen, tagRules, tagsInResults, tagVisibility]
    )
    const folderTagSuggestions = useMemo(() => {
      if (!contextMenu?.model) return folderNameSuggestions
      const names = new Set(folderNameSuggestions)
      for (const tag of expandCivitaiTagNames(contextMenu.model.tags)) {
        if (tag.trim() && !tagVisibility.isHidden(tag)) names.add(tag.trim())
      }
      if (names.size === folderNameSuggestions.length) return folderNameSuggestions
      return [...names].sort(compareTagNames)
    }, [folderNameSuggestions, contextMenu?.model, tagVisibility])

    // A hidden tag is not offered in the menu's tag picks.
    const modelTags = useMemo(
      () => (contextMenu ? expandCivitaiTagNames(contextMenu.model.tags).filter((tag) => !tagVisibility.isHidden(tag)) : []),
      [contextMenu, tagVisibility]
    )

    if (!contextMenu) return null

    const model = contextMenu.model
    const queued = queueItemFor(model)
    const banned = isBanned(model)

    return (
      <ContextMenuPortal
        open
        x={contextMenu.x}
        y={contextMenu.y}
        menuRef={menuRef}
        onClose={close}
      >
        <div className="context-menu-title">{modelNameText(model.name, t)}</div>
        {model.pageUrl && (
          <button {...contextMenuButtonProps(() => {
            void window.api.openExternal(model.pageUrl!)
          }, close)}>{t('gallery.openOnCivitai')}</button>
        )}
        {model.versionId > 0 && (
          <button
            {...contextMenuButtonProps(() => {
              onViewDetails(model)
            }, close)}
          >
            {t('gallery.modelDetails')}
          </button>
        )}
        {model.inInventory && onJumpToGallery && (
          <button {...contextMenuButtonProps(() => onJumpToGallery(model.id, model.name), close)}>
            {t('pending.openInLibrary')}
          </button>
        )}
        {queued?.status === 'queued' ? (
          <button {...contextMenuButtonProps(() => onEnqueue(model), close)}>
            {t('browse.menuRemoveFromQueue')}
          </button>
        ) : (
          !model.inInventory &&
          !banned && (
            <button {...contextMenuButtonProps(() => onEnqueue(model), close)}>
              {t('browse.menuAddToQueue')}
            </button>
          )
        )}
        {queuePaused &&
          !model.inInventory &&
          !banned &&
          queued?.status !== 'downloading' && (
            <button {...contextMenuButtonProps(() => onDownloadNow(model), close)}>
              {t('browse.downloadNow')}
            </button>
          )}
        {model.versionId > 0 && (
          <>
            <div className="context-menu-divider" />
            {!assignTagOpen ? (
              <button
                type="button"
                role="menuitem"
                disabled={assignTagBusy}
                onClick={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  setAssignTagOpen(true)
                }}
              >
                {t('gallery.assignFolderByTag')}
              </button>
            ) : (
              <div
                className="context-menu-assign-folder"
                onPointerDown={(e) => e.stopPropagation()}
              >
                <div className="context-menu-subtitle">{t('gallery.assignFolderByTag')}</div>
                <TagAutocompleteInput
                  value={assignTagQuery}
                  onChange={setAssignTagQuery}
                  suggestions={folderTagSuggestions}
                  singleTag
                  autoFocus
                  matchMode="fuzzy"
                  placeholder={t('gallery.assignFolderPlaceholder')}
                  confirmLabel={t('gallery.assignFolderConfirm')}
                  confirmText="→"
                  clearable
                  clearLabel={t('gallery.clearSearch')}
                  disabled={assignTagBusy}
                  onConfirm={() => {
                    void (async () => {
                      setAssignTagBusy(true)
                      try {
                        await onAssignTag(model, assignTagQuery)
                        close()
                      } finally {
                        setAssignTagBusy(false)
                      }
                    })()
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && assignTagQuery.trim() && !e.defaultPrevented) {
                      e.preventDefault()
                      void (async () => {
                        setAssignTagBusy(true)
                        try {
                          await onAssignTag(model, assignTagQuery)
                          close()
                        } finally {
                          setAssignTagBusy(false)
                        }
                      })()
                    }
                  }}
                />
              </div>
            )}
          </>
        )}
        {modelTags.length > 0 && onHiddenTagsChange && (
          <>
            <div className="context-menu-divider" />
            <div className="context-menu-label">{t('browse.contextSkipTag')}</div>
            <div className="context-menu-tag-picks">
              {modelTags.map((tag) => {
                const hidden = hiddenTags.some((h) => h.toLowerCase() === tag.toLowerCase())
                return (
                  <button
                    key={tag}
                    type="button"
                    role="menuitem"
                    className="tag-chip context-menu-tag-chip"
                    disabled={hidden}
                    onClick={() => {
                      close()
                      onHideTag(tag)
                    }}
                  >
                    {tag}
                  </button>
                )
              })}
            </div>
          </>
        )}
        {banned ? (
          <button title={t('gallery.unbanAllow')} {...contextMenuButtonProps(() => onUnban(model), close)}>
            {t('modelActions.unban')}
          </button>
        ) : (
          <BanMenuRow target={{ modelId: model.id, modelName: model.name, versionId: model.versionId,
            baseModel: model.baseModel, sourceDomain: model.sourceDomain }} onClose={close}
            onDefault={() => onDefaultBan(model)}
            onSelect={(scope, resolved) => onBan({ ...model, versionId: resolved.versionId ?? model.versionId }, scope)} />
        )}
        <button {...contextMenuButtonProps(() => onDeleteFromLibrary(model), close)} className="context-menu-danger">
          {t('modelActions.forget')}
        </button>
      </ContextMenuPortal>
    )
  })
)

function SearchBrowsePanelView({
  result,
  currentModels,
  tagRules,
  inventory,
  ownedVersionIds: ownedVersionIdsProp,
  contentFilter,
  queue: queueProp,
  queuePaused: queuePausedProp,
  onContentFilterChange,
  onLoadMore: onLoadMoreProp,
  onRetryDeferred,
  loadingMore,
  loadMoreError,
  onSearchWithTag,
  searchingTag,
  onJumpToGallery,
  onOpenModelDetail,
  onOpenTagFolders,
  onSaveTagRules,
  onQueueAll,
  queueAllLoading,
  queueAllNotice,
  onRefreshInventory,
  hiddenTags = [],
  onHiddenTagsChange,
  bannedTags = [],
  allowHighPriorityTagBypass = false,
  forgottenModelIds,
  incompleteModelIds,
  unavailableModelIds,
  crawlStatus,
  enabledBrowseRules = [],
  crawlStatusByRule = {},
  backfillCatalog = true,
  nightMode = false,
  updateBrowseOnCrawl = false,
  showTagStats = false,
  deferredAwaitingCount = 0,
  deferredVersionIds,
  unavailableVersionIds,
  deferredWaitVersionIds,
  deferredKeyKindByVersion,
  appStatus = 'idle',
  uiExtended = false,
  banFunctionMode = false,
  onBanFunctionModeChange,
  onBrowseModelBanChange,
  onSeedBrowseModels,
  crawlPageMeta = null,
  civitaiDomain = 'com',
  crawlFetching = false,
  crawlProgress = null,
  browseGalleryAwaiting = false,
  browseRule = null,
  browseSettledToEnd = false,
  browseSettledDimPercent = 50,
  loraFolder = '',
  checkpointFolder = '',
  resultsDisplayMode: resultsDisplayModeProp = 'autoAdvance',
  resultsPageSize: resultsPageSizeProp = 100,
  preserveView = false,
  defaultView,
  onViewPrefsChange,
  sessionYieldCount = 0,
  skippedPendingVersionIds,
  bannedVersionIds,
  pendingUpdateVersionIds,
  isActive = true,
  browseVideoPreviews = false
}: Props) {
  const t = useT()
  const tagVisibility = useTagVisibility()
  // Every API "load more" first makes the pager's shown page / rows the chosen ones, so the new
  // rows do not jump to a higher chosen page (useResultsWindow.keepShown; set once the window exists below).
  const keepShownRef = useRef<() => void>(() => {})
  const onLoadMore = useCallback(() => {
    keepShownRef.current()
    onLoadMoreProp()
  }, [onLoadMoreProp])
  const { requestForget, confirmation: forgetConfirmation } = useForgetModel()
  const resultRef = useRef(result)
  resultRef.current = result
  useOnModelForgotten(selection => {
    const ids = new Set(resultRef.current.sampleModels.filter(row => matchesSelection(selection, row.id, row.versionId)).map(row => row.versionId))
    if (selection.versionId != null) ids.add(selection.versionId)
    setLocalBannedVersions(prev => new Set([...prev].filter(id => !ids.has(id))))
    setLocalAllowedVersions(prev => new Set([...prev].filter(id => !ids.has(id))))
    if (selection.versionId == null) {
      setLocalBanned(prev => { const next = new Set(prev); next.delete(selection.modelId); return next })
      setLocalUnbanned(prev => { const next = new Set(prev); next.delete(selection.modelId); return next })
    }
    setIdLookupModel(prev => prev && matchesSelection(selection, prev.id, prev.versionId) ? null : prev)
    setSearchPackExtras(prev => prev.filter(row => !matchesSelection(selection, row.id, row.versionId)))
  })
  // Queue membership and crawl pages reach the card list at most ~once a second; a click in Browse (filters,
  // ban / queue, paging, load more) lets the next change through at once (root onClickCapture).
  const [recomputeGate] = useState(() => createRecomputeThrottle({ intervalMs: 1000 }))
  // Structure-only: byte progress must not re-render the whole gallery while scrolling. A queue change renders
  // Browse only when the gate takes it.
  const liveMembership = useGatedQueueMembership(recomputeGate)
  const [sampleModels, queue, queuePaused] = useRecomputeThrottle(
    [result.sampleModels, queueProp ?? liveMembership.items, queuePausedProp ?? liveMembership.paused] as const,
    recomputeGate
  )
  const markUserAction = useCallback(() => recomputeGate.urgent(2000), [recomputeGate])
  const markUserKey = useCallback((e: { key: string }) => {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') markUserAction()
  }, [markUserAction])
  // Queue / cancel / download-now decisions read the live queue, not the throttled copy the cards show
  // (the store itself — Browse does not render for each queue change).
  const queuePropRef = useRef(queueProp)
  queuePropRef.current = queueProp
  const liveQueueItemFor = useCallback((model: WatchRuleTestModel) => {
    let found: DownloadQueueItem | undefined
    for (const item of queuePropRef.current ?? getDownloadQueueSnapshot().items) {
      if (item.status !== 'queued' && item.status !== 'downloading') continue
      if (model.versionId > 0 ? item.versionId === model.versionId : item.versionId <= 0 && item.modelId > 0 && item.modelId === model.id) {
        found = item
      }
    }
    return found
  }, [])
  const queueLookup = useMemo(() => {
    const byVersion = new Map<number, DownloadQueueItem>()
    const byModel = new Map<number, DownloadQueueItem>()
    for (const item of queue) {
      if (item.status !== 'queued' && item.status !== 'downloading') continue
      if (item.versionId > 0) byVersion.set(item.versionId, item)
      // A row with a known version must not affect any sibling version cards.
      else if (item.modelId > 0) byModel.set(item.modelId, item)
    }
    return { byVersion, byModel }
  }, [queue])
  const queueItemFor = useCallback((model: WatchRuleTestModel) => model.versionId > 0
    ? queueLookup.byVersion.get(model.versionId)
    : queueLookup.byModel.get(model.id), [queueLookup])
  const resultsDisplayMode = normalizeResultsDisplayMode(resultsDisplayModeProp)
  const resultsPageSize = normalizeResultsPageSize(resultsPageSizeProp)
  // As in Library, the view lives in the page view store entry `browse`. Preserve filters off:
  // the page opens with its defaults (reset before the first read and at unmount; Hide awaiting from settings over
  // them, `defaultView`); nobody follows the entry then (App only while Preserve filters is on). Browse stays mounted
  // under Library and Settings (keep-alive, unchanged), so its view survives those switches either way. The page
  // keeps its view in local state (read once here) and reports it with `set`, so a change renders this page once.
  const preserveViewRef = useRef(preserveView)
  preserveViewRef.current = preserveView
  useState(() => {
    if (preserveView) return
    resetPageView('browse')
    if (defaultView) patchPageViewPrefs('browse', defaultView)
  })
  const view = usePageView('browse', { live: false })
  const stored = view.prefs
  // Optimistic Ban On/Off — settings IPC can lag or be overwritten while harvest runs.
  const [banMode, setBanMode] = useState(Boolean(banFunctionMode))
  useEffect(() => {
    setBanMode(Boolean(banFunctionMode))
  }, [banFunctionMode])

  const toggleBanMode = useCallback(() => {
    const next = !banMode
    startTransition(() => setBanMode(next))
    void onBanFunctionModeChange?.(next)
  }, [banMode, onBanFunctionModeChange])

  const tagPolicyOptions = useMemo(
    () => ({
      highPriorityBypass: allowHighPriorityTagBypass,
      tagRules
    }),
    [allowHighPriorityTagBypass, tagRules]
  )

  const awaitingAccessVersionIds = useMemo(
    () => {
      const ids = new Set([...(deferredVersionIds ?? []), ...queue.filter(isQueueAwaitingAccess).map(item => item.versionId)])
      for (const item of queue) if (isQueueTransferConfirmed(item)) ids.delete(item.versionId)
      return ids
    },
    [deferredVersionIds, queue]
  )
  const waitAccessVersionIds = useMemo(
    () => deferredWaitVersionIds ?? new Set<number>(),
    [deferredWaitVersionIds]
  )
  const [ratingFilter, setRatingFilter] = useState<RatingFilter>(stored.ratingFilter)

  const onRatingFilterChange = (filter: RatingFilter) => {
    setRatingFilter(filter)
    // Tier picks (PG-13, R, X, …) are UI-only — do not touch API contentFilter.
    if (filter === 'all' || filter === 'sfw' || filter === 'nsfw') {
      if (filter !== contentFilter) {
        onContentFilterChange(filter)
      }
    }
  }

  const [tagFilter, setTagFilter] = useState<string | null>(stored.tagFilter)
  const [modelTypeFilter, setModelTypeFilter] = useState<string | null>(stored.modelTypeFilter)
  const [searchQuery, setSearchQuery] = useState(stored.searchQuery)
  const deferredSearchQuery = useDeferredValue(searchQuery)
  /** The id form of the typed search (pasted link, m:, v:, bare number), or null for a text search. */
  const idQuery = useMemo(() => parseBrowseIdQuery(searchQuery), [searchQuery])
  const [idLookupModel, setIdLookupModel] = useState<WatchRuleTestModel | null>(null)
  const [idLookupStatus, setIdLookupStatus] = useState<'idle' | 'loading' | 'miss' | 'error'>('idle')
  /** Extra pack sibling cards fetched when search hits a model that only has one gallery card. */
  const [searchPackExtras, setSearchPackExtras] = useState<WatchRuleTestModel[]>([])
  const idLookupSeqRef = useRef(0)
  const searchPackSeqRef = useRef(0)
  /** Model ids already pack-hydrated for the current text search (avoid clear/refetch races). */
  const searchPackHydratedRef = useRef<Set<number>>(new Set())
  const [onlyMissing, setOnlyMissing] = useState(stored.onlyMissing)
  const [hideBanned, setHideBanned] = useState(stored.hideBanned)
  const [showBlockedModels, setShowBlockedModels] = useState(stored.showBlockedModels)
  const [hideAwaitingAccess, setHideAwaitingAccess] = useState(stored.hideAwaitingAccess)
  /** Default off — hide owned-model newer versions awaiting New Versions confirm. */
  const [showAwaitingConfirm, setShowAwaitingConfirm] = useState(stored.showAwaitingConfirm)
  const [showSkipped, setShowSkipped] = useState(stored.showSkipped === true)
  const [routingTag, setRoutingTag] = useState('')
  const [queuingId, setQueuingId] = useState<number | null>(null)
  const presentedPublicVersions = useRef(new Set<number>())
  const [message, setMessage] = useState('')
  const [localBanned, setLocalBanned] = useState<Set<number>>(new Set())
  /** Optimistic unban overrides — m.isBanned from crawl data can stay stale until remapped. */
  const [localUnbanned, setLocalUnbanned] = useState<Set<number>>(new Set())
  /** Per-version exclude (Browse Ban) — does not ban sibling version cards. */
  const [localBannedVersions, setLocalBannedVersions] = useState<Set<number>>(() => new Set())
  /** Per-version allow after unban — wins over model-level banned flags on siblings. */
  const [localAllowedVersions, setLocalAllowedVersions] = useState<Set<number>>(() => new Set())
  const [previewOverrides, setPreviewOverrides] = useState<
    Record<number, ModelCardPreviewOverride>
  >({})
  const previewFetchStarted = useRef<Set<number>>(new Set())
  const previewFailureAttempts = useRef(new Map<number, number>())
  const unavailablePreviewIds = useMemo(() => new Set(Object.entries(previewOverrides)
    .filter(([, row]) => row.imageUnavailable).map(([id]) => Number(id))), [previewOverrides])
  const [brokenPreviewIds, setBrokenPreviewIds] = useState<Set<number>>(() => new Set())
  const [videoDbOverrides, setVideoDbOverrides] = useState<
    Record<number, ModelCardPreviewOverride>
  >({})
  const videoDbOverridesRef = useRef(videoDbOverrides)
  videoDbOverridesRef.current = videoDbOverrides
  const [videoDbReloadKey, setVideoDbReloadKey] = useState(0)
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null)
  const loadingMoreRef = useRef(loadingMore)
  const hasMoreRef = useRef(false)
  loadingMoreRef.current = loadingMore
  const [tagsOpen, setTagsOpen] = useState(false)
  const [tagSearch, setTagSearch] = useState('')
  const [browseSort, setBrowseSort] = useState<BrowseSort>(() =>
    normalizeBrowseSort(stored.browseSort)
  )
  // The direction is stored (additive `sortAscending`).
  const [sortAscending, setSortAscending] = useState(stored.sortAscending === true)
  const tagsPopoverRef = useRef<HTMLDivElement>(null)
  const [tagCatalogStore] = useState(createTagCatalog)
  const [tagCatalogTick, setTagCatalogTick] = useState(0)
  const { requestBan: requestBanScope, confirmation: banConfirmation } = useBanScope(setMessage)
  /** Per-version folder route set from context menu (used on next enqueue + card folder line). */
  const [routingOverrides, setRoutingOverrides] = useState<Record<number, string>>({})
  const browseContextMenuRef = useRef<BrowseCardContextMenuHandle>(null)
  const gridSentinelRef = useRef<HTMLDivElement>(null)
  const resultsTopRef = useRef<HTMLDivElement>(null)
  const pageScrollReadyRef = useRef(false)
  const autoAdvanceAttemptsRef = useRef(0)
  const [autoAdvanceHint, setAutoAdvanceHint] = useState<string | null>(null)
  // The auto-advance effect runs on each change of the shown rows / load-more state; setting the same hint again
  // would still render Browse once before React bails out.
  const autoAdvanceHintRef = useRef<string | null>(null)
  const showAutoAdvanceHint = useCallback((hint: string | null) => {
    if (autoAdvanceHintRef.current === hint) return
    autoAdvanceHintRef.current = hint
    setAutoAdvanceHint(hint)
  }, [])

  useEffect(() => {
    const prefs: BrowseViewPrefs = {
      onlyMissing,
      hideBanned,
      hideAwaitingAccess,
      showAwaitingConfirm,
      showSkipped,
      showBlockedModels,
      browseSort,
      ratingFilter,
      searchQuery: deferredSearchQuery,
      tagFilter,
      modelTypeFilter
    }
    view.set({ ...prefs, sortAscending })
    onViewPrefsChange?.(prefs)
  }, [
    view,
    onlyMissing,
    hideBanned,
    hideAwaitingAccess,
    showAwaitingConfirm,
    showSkipped,
    showBlockedModels,
    browseSort,
    sortAscending,
    ratingFilter,
    deferredSearchQuery,
    tagFilter,
    modelTypeFilter,
    onViewPrefsChange
  ])
  useEffect(
    () => () => {
      // Preserve filters off: the entry ends with the page (a later switch to on starts from the defaults).
      if (!preserveViewRef.current) resetPageView('browse')
    },
    []
  )

  const hasMore = browseHasMorePages(result)

  const canLoadMorePages = useMemo(() => {
    if (crawlPageMeta?.catalogComplete === true) return false
    if (!hasMore) return false
    if (loadMoreError) return true

    if (result.crawlSource) {
      if (
        nightMode &&
        backfillCatalog !== false &&
        appStatus === 'idle' &&
        (crawlProgress == null || crawlProgress.phase === 'waiting')
      ) {
        return true
      }
      return false
    }

    return true
  }, [
    hasMore,
    nightMode,
    result.crawlSource,
    loadMoreError,
    backfillCatalog,
    crawlPageMeta?.catalogComplete,
    appStatus,
    crawlProgress
  ])

  /** Harvest/crawl still adding pages — used only for invisible load-more sentinel. */
  const catalogStillGrowing = useMemo(() => {
    if (crawlPageMeta?.catalogComplete === true) return false
    if (loadingMore) return true
    if (crawlProgress?.phase === 'waiting' || crawlProgress?.phase === 'catalog-complete') {
      return false
    }
    return (
      crawlProgress?.phase === 'fetching' ||
      crawlProgress?.phase === 'fetching-tags' ||
      crawlProgress?.phase === 'processing' ||
      (nightMode && appStatus === 'scanning' && crawlProgress != null)
    )
  }, [
    crawlPageMeta?.catalogComplete,
    nightMode,
    appStatus,
    crawlProgress,
    loadingMore
  ])

  const showLoadMoreSentinel = canLoadMorePages || catalogStillGrowing || loadingMore

  const showQueueAll =
    Boolean(onQueueAll) &&
    !nightMode &&
    !result.crawlSource &&
    canLoadMorePages

  // Version IDs are stable across crawl/status refreshes. Keep their resolved
  // covers instead of reverting them to the original remote URLs on each update.

  useEffect(() => {
    return window.api.onBrowsePreviewPref(({ versionId, previewUrl }) => {
      setPreviewOverrides((prev) => {
        const existing = prev[versionId]
        const baseUrls = existing?.previewUrls?.length ? existing.previewUrls : []
        const reordered = [previewUrl, ...baseUrls.filter((u) => u !== previewUrl)]
        return {
          ...prev,
          [versionId]: {
            previewUrl: reordered[0],
            previewUrls: mapPreviewSrcs(reordered)
          }
        }
      })
    })
  }, [])

  const failedQueuePreviews = useRef(new Map<number, string>())
  const getPreviewSources = useCallback(
    (model: WatchRuleTestModel) => {
      const override = previewOverrides[model.versionId]
      if (override?.previewUrls?.length) return override.previewUrls
      const stored = override?.discardStored || override?.imageUnavailable ? [] : previewUrlsFor(model)
      const fromQueue = normalizePreviewDisplayUrl(queueItemFor(model)?.previewUrl ?? '')
      return fromQueue && !stored.includes(fromQueue) && fromQueue !== failedQueuePreviews.current.get(model.versionId)
        ? [...stored, fromQueue]
        : stored
    },
    [previewOverrides, queueItemFor]
  )
  // One array per card while its sources are the same (the memo'd card does not re-render on every grid render).
  const previewSrcCache = useMemo(() => createStableListCache(mapPreviewSrcs), [])
  const resolvePreviewUrls = useCallback((model: WatchRuleTestModel) =>
    previewSrcCache(`${model.id}:${model.versionId}`, getPreviewSources(model)), [previewSrcCache, getPreviewSources])

  const markPreviewBroken = useStableCallback((versionId: number) => {
    const fromQueue = normalizePreviewDisplayUrl(queueLookup.byVersion.get(versionId)?.previewUrl ?? '')
    if (fromQueue) failedQueuePreviews.current.set(versionId, fromQueue)
    const attempts = (previewFailureAttempts.current.get(versionId) ?? 0) + 1
    previewFailureAttempts.current.set(versionId, attempts)
    setPreviewOverrides(prev => ({ ...prev,
      [versionId]: { discardStored: true, imageUnavailable: attempts >= 3 }
    }))
    if (attempts >= 3) return
    setBrokenPreviewIds((prev) => {
      if (prev.has(versionId)) return prev
      const next = new Set(prev)
      next.add(versionId)
      return next
    })
    previewFetchStarted.current.delete(versionId)
  })

  const fetchMissingPreviews = useCallback(
    async (models: WatchRuleTestModel[], options?: { force?: boolean }) => {
      const force = options?.force ?? false
      const missing = models.filter((m) => {
        if (m.inInventory) return false
        if (!force && unavailablePreviewIds.has(m.versionId)) return false
        const resolved = resolvePreviewUrls(m)
        const hasUrls = resolved.some((u) => isDisplayablePreviewUrl(u))
        const broken = brokenPreviewIds.has(m.versionId)
        if (!force && hasUrls && !broken) return false
        if (!force && previewFetchStarted.current.has(m.versionId)) return false
        previewFetchStarted.current.add(m.versionId)
        return true
      })
      if (!missing.length) return 0

      let filled = 0
      await Promise.allSettled(missing.map(async (m) => {
        try {
          const r = await loadPreview({
            modelId: m.id,
            versionId: m.versionId,
            sourceDomain: m.sourceDomain,
            nsfw: m.nsfw,
            nsfwLevel: m.nsfwLevel,
            strictVersion: true,
            refreshCache: brokenPreviewIds.has(m.versionId) || force,
            interactive: true
          }, ratingFilterToApiContent(ratingFilter))
          if (!r.previewUrls.length) {
            setPreviewOverrides(prev => ({ ...prev,
              [m.versionId]: { discardStored: true, imageUnavailable: true }
            }))
            return
          }
          filled++
          startTransition(() => {
            setPreviewOverrides((prev) => ({
              ...prev,
              [r.versionId]: { previewUrl: r.previewUrl, previewUrls: mapPreviewSrcs(r.previewUrls) }
            }))
            setBrokenPreviewIds((broken) => {
              if (!broken.has(r.versionId)) return broken
              const cleared = new Set(broken)
              cleared.delete(r.versionId)
              return cleared
            })
          })
        } catch {
          setPreviewOverrides(prev => ({ ...prev,
            [m.versionId]: { discardStored: true, imageUnavailable: true }
          }))
        }
      }))
      return filled
    },
    [ratingFilter, resolvePreviewUrls, brokenPreviewIds, unavailablePreviewIds]
  )

  // Do not re-seed localBanned* from crawl sampleModels — that fought Unban and kept
  // every version card sticky-Banned after allowing one version of a multi-version model.

  useEffect(() => window.api.onExclusionsRemoved(payload => {
    if (payload.kinds?.length && !payload.kinds.some(kind => kind === 'excludedVersion' || kind === 'bannedManual')) return
    if (payload.versionId) {
      setLocalBannedVersions(previous => {
        if (!previous.has(payload.versionId!)) return previous
        const next = new Set(previous); next.delete(payload.versionId!); return next
      })
    } else setLocalBanned(previous => {
      if (!previous.has(payload.modelId)) return previous
      const next = new Set(previous); next.delete(payload.modelId); return next
    })
  }), [])

  useEffect(() => window.api.onExclusionsList(items => {
    const models = new Set(items.filter(item => item.kind === 'bannedManual').map(item => item.modelId))
    const versions = new Set(items.filter(item => item.kind === 'excludedVersion').map(item => item.versionId))
    setLocalUnbanned(previous => {
      const next = new Set([...previous].filter(id => !models.has(id)))
      return next.size === previous.size ? previous : next
    })
    setLocalAllowedVersions(previous => {
      const next = new Set([...previous].filter(id => !versions.has(id)))
      return next.size === previous.size ? previous : next
    })
  }), [])

  useEffect(() => {
    if (!tagsOpen) return
    const close = (e: globalThis.MouseEvent) => {
      if (tagsPopoverRef.current && !tagsPopoverRef.current.contains(e.target as Node)) {
        setTagsOpen(false)
      }
    }
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [tagsOpen])

  useEffect(() => {
    if (showBlockedModels || !tagFilter) return
    const lower = tagFilter.toLowerCase()
    if (
      hiddenTags.some((t) => t.toLowerCase() === lower) ||
      bannedTags.some((t) => t.toLowerCase() === lower)
    ) {
      setTagFilter(null)
      setMessage(t('browse.tagFilterBlockedCleared', { tag: tagFilter }))
    }
  }, [showBlockedModels, tagFilter, hiddenTags, bannedTags, t])

  useEffect(() => {
    if (!tagsOpen) setTagSearch('')
  }, [tagsOpen])

  // A crawl page merges only the card objects the catalog has not merged yet.
  useEffect(() => {
    if (mergeIntoTagCatalog(tagCatalogStore, sampleModels)) startTransition(() => setTagCatalogTick((n) => n + 1))
  }, [tagCatalogStore, sampleModels])

  // onLoadMore is stable — the page fields make it re-check after each completed page, also one that added
  // no rows (the sentinel stays in view, so the observer stays silent).
  useEffect(() => {
    const el = loadMoreSentinelRef.current
    if (!el || !canLoadMorePages || !isActive) return

    const tryLoad = () => {
      if (!hasMoreRef.current || loadingMoreRef.current) return
      const rect = el.getBoundingClientRect()
      if (rect.top <= window.innerHeight + 500) {
        onLoadMore()
      }
    }

    // Scroll may be on .content or on a content-stack child (overflow moved off .content).
    const scrollRoots = new Set<EventTarget>()
    scrollRoots.add(window)
    const content = document.querySelector('.content')
    if (content) scrollRoots.add(content)
    let node: HTMLElement | null = el.parentElement
    while (node && node !== document.body) {
      const style = window.getComputedStyle(node)
      if (/(auto|scroll|overlay)/.test(style.overflowY) || /(auto|scroll|overlay)/.test(style.overflow)) {
        scrollRoots.add(node)
      }
      node = node.parentElement
    }
    for (const root of scrollRoots) {
      root.addEventListener('scroll', tryLoad, { passive: true })
    }

    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !loadingMoreRef.current && hasMoreRef.current) {
          onLoadMore()
        }
      },
      { root: null, rootMargin: '500px', threshold: 0 }
    )
    obs.observe(el)
    tryLoad()

    return () => {
      for (const root of scrollRoots) {
        root.removeEventListener('scroll', tryLoad)
      }
      obs.disconnect()
    }
  }, [canLoadMorePages, result.sampleModels.length, result.nextCursor, result.currentPage, result.domainCursors, onLoadMore, isActive])

  const openDetail = (model: WatchRuleTestModel) => {
    if (!model.versionId) return
    const previewUrls = getPreviewSources(model)
    onOpenModelDetail?.({
      kind: 'browse',
      modelId: model.id,
      versionId: model.versionId,
      name: model.name,
      previewUrl: previewUrls[0],
      previewUrls,
      domain: model.sourceDomain
    })
  }

  const isBanned = useCallback(
    (m: WatchRuleTestModel) => {
      if (m.versionId > 0 && localAllowedVersions.has(m.versionId)) return false
      if (m.versionId > 0 && (localBannedVersions.has(m.versionId) || bannedVersionIds?.has(m.versionId))) return true
      // Optimistic model unban wins — crawl/gallery may still carry isBanned until remapped.
      if (localUnbanned.has(m.id)) return false
      if (localBanned.has(m.id)) return true
      return Boolean(m.isBanned)
    },
    [localBanned, localUnbanned, localBannedVersions, localAllowedVersions, bannedVersionIds]
  )

  const ownedVersionIdsFromInventory = useMemo(
    () => new Set(inventory.map((r) => r.versionId)),
    [inventory]
  )
  const ownedVersionIds = ownedVersionIdsProp ?? ownedVersionIdsFromInventory
  const ownedModelIdsFromInventory = useMemo(
    () => new Set(inventory.map((r) => r.modelId).filter((id) => id > 0)),
    [inventory]
  )

  /** Stable key for queue membership (not byte progress) — avoids refiltering gallery on every download tick. */
  const queueActiveMembershipKey = useMemo(
    () =>
      queue
        .filter(
          (i) =>
            i.status === 'queued' ||
            i.status === 'downloading' ||
            i.status === 'failed'
        )
        .map((i) => `${i.versionId}:${i.modelId}:${i.status}:${i.manual ? 1 : 0}`)
        .join('|'),
    [queue]
  )

  const queueActiveForFilter = useMemo(() => {
    const byVersion = new Set<number>()
    const byModel = new Set<number>()
    for (const item of queue) {
      if (item.status !== 'queued' && item.status !== 'downloading') continue
      if (item.versionId > 0) byVersion.add(item.versionId)
      else if (item.modelId > 0) byModel.add(item.modelId)
    }
    return { byVersion, byModel }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional
  }, [queueActiveMembershipKey])

  const currentCardsByKey = useMemo(() => currentCardsByLookupKey(currentModels), [currentModels])

  // Preview overrides are read by the rendered cards and actions. A cover resolving
  // must not re-filter and sort the entire catalog or restart a numeric lookup.
  // Read by the id lookup through a ref: a crawl merge does not restart its timer or ask the API again.
  const sampleModelsRef = useRef(result.sampleModels)
  sampleModelsRef.current = result.sampleModels

  /** Local library hits for the active search — including models no longer on Civitai. */
  const localSearchHits = useMemo(() => {
    // The deferred search only (a keystroke does not rescan the library before the list follows).
    const q = deferredSearchQuery.trim()
    if (!q) return [] as WatchRuleTestModel[]
    const out: WatchRuleTestModel[] = []
    for (const rec of inventory) {
      if (rec.ignored) continue
      if (!inventoryMatchesBrowseSearch(rec, q)) continue
      const previewRaw = rec.previewPath?.trim()
      const previewUrl = previewRaw ? toPreviewSrc(previewRaw) : undefined
      out.push(
        browseCardFromInventoryRecord(rec, {
          previewUrl: previewUrl || undefined,
          isBanned: isBanned({
            id: rec.modelId,
            versionId: rec.versionId,
            name: rec.modelName,
            type: rec.modelType || 'LORA',
            baseModel: rec.baseModel || '',
            tags: rec.civitaiTags ?? [],
            inInventory: true,
            isBanned: false
          })
        })
      )
    }
    return out
  }, [inventory, deferredSearchQuery, isBanned])

  // A queue / awaiting change re-runs the card list below, not this crawl merge.
  const currentSampleModels = useMemo(() => mergeCurrentBrowseCards(sampleModels, currentCardsByKey), [sampleModels, currentCardsByKey])

  const enrichedModels = useMemo(() => {
    const adjustCard = (raw: WatchRuleTestModel) => {
      const banned = isBanned(raw)
      // Inventory is authoritative when present; keep crawl inInventory so Owned does not
      // flicker off between download-complete and inventory refresh.
      const inInventory =
        ownedVersionIds.has(raw.versionId) ||
        Boolean(raw.inInventory)
      const isAwaitingAccess = awaitingAccessVersionIds.has(raw.versionId) ||
        Boolean(raw.isAwaitingAccess)
      return banned === Boolean(raw.isBanned) && inInventory === Boolean(raw.inInventory) && isAwaitingAccess === Boolean(raw.isAwaitingAccess)
        ? raw
        : { ...raw, isBanned: banned, inInventory, isAwaitingAccess }
    }
    // First-seen order (gallery → API extras → local → id lookup), one card per key. The queue-adjusted gallery has
    // the gallery's keys in the gallery's order, so one map gives the order (no second pass over sampleModels).
    return mergeBrowseCardLists([
      applyBrowseQueueAccess(currentSampleModels, queue, { preserveChecking: true, queuePaused }),
      searchPackExtras,
      localSearchHits,
      idLookupModel ? [idLookupModel] : []
    ], adjustCard)
  }, [
    sampleModels,
    currentSampleModels,
    searchPackExtras,
    localSearchHits,
    isBanned,
    ownedVersionIds,
    awaitingAccessVersionIds,
    idLookupModel,
    localBannedVersions,
    queue,
    queuePaused
  ])

  useEffect(() => {
    // A pasted link / m: asks only for a model id, v: only for a version id, a bare number for both.
    if (!idQuery) {
      setIdLookupModel(null)
      setIdLookupStatus('idle')
      return
    }
    const { id: numericId, kind } = idQuery
    // Skip API when the crawl gallery already has this model/version id.
    if (sampleModelsRef.current.some((m) => browseIdQueryMatches(idQuery, m.id, m.versionId))) {
      setIdLookupModel(null)
      setIdLookupStatus('idle')
      return
    }
    const seq = ++idLookupSeqRef.current
    setIdLookupStatus('loading')
    const timer = window.setTimeout(() => {
      void window.api
        .lookupBrowseId(numericId, kind)
        .then((card) => {
          if (idLookupSeqRef.current !== seq) return
          setIdLookupModel(card)
          setIdLookupStatus(card ? 'idle' : 'miss')
        })
        .catch(() => {
          // Main answers null only for a 404; a rejection (429, network, server) is no "not in the API".
          if (idLookupSeqRef.current !== seq) return
          setIdLookupModel(null)
          setIdLookupStatus('error')
        })
    }, 350)
    return () => window.clearTimeout(timer)
  }, [idQuery])

  // Browse text search — ALWAYS query Civitai for full version packs.
  // Independent of crawl gallery. Hide filters never apply (see browse-search.ts).
  // Dependency is ONLY the search query — do not re-hit API on every crawl page merge.
  useEffect(() => {
    const q = deferredSearchQuery.trim()
    // An id form (link, m:, v:, number) is the id lookup's, never a Civitai text search.
    if (!q || /^\d+$/.test(q) || parseBrowseIdQuery(q)) {
      setSearchPackExtras([])
      searchPackHydratedRef.current = new Set()
      return
    }
    if (
      typeof window.api.searchBrowseText !== 'function' &&
      typeof window.api.lookupBrowsePack !== 'function'
    ) {
      return
    }
    const seq = ++searchPackSeqRef.current
    let cancelled = false
    const timer = window.setTimeout(() => {
      void (async () => {
        const byKey = new Map<string, WatchRuleTestModel>()
        const push = (cards: WatchRuleTestModel[]) => {
          for (const c of cards) {
            if (!(c.versionId > 0)) continue
            const key = browseModelDedupeKey(c)
            const prev = byKey.get(key)
            byKey.set(key, prev ? preferBrowseModel(prev, c) : c)
          }
        }

        if (typeof window.api.searchBrowseText === 'function') {
          try {
            const apiCards = await window.api.searchBrowseText(q)
            if (cancelled || searchPackSeqRef.current !== seq) return
            push(apiCards)
            for (const c of apiCards) {
              if (c.id > 0) searchPackHydratedRef.current.add(c.id)
            }
          } catch {
            /* gallery pack fallback below */
          }
        }

        // Expand thin gallery hits not covered by API (same query, local-only cards).
        if (typeof window.api.lookupBrowsePack === 'function') {
          const needPack: number[] = []
          const seen = new Set<number>()
          const gallery = resultRef.current.sampleModels
          for (const m of gallery) {
            if (m.id <= 0 || seen.has(m.id)) continue
            if (!modelMatchesBrowseSearch(m, q)) continue
            seen.add(m.id)
            if (searchPackHydratedRef.current.has(m.id)) continue
            const siblings = gallery.filter((x) => x.id === m.id)
            const versionCount = new Set(siblings.map((x) => x.versionId).filter((id) => id > 0))
              .size
            const inApi = [...byKey.values()].some((x) => x.id === m.id)
            if (!inApi && versionCount < 2) needPack.push(m.id)
            else if (inApi) searchPackHydratedRef.current.add(m.id)
          }
          for (const modelId of needPack.slice(0, 8)) {
            try {
              const cards = await window.api.lookupBrowsePack(modelId)
              if (cancelled || searchPackSeqRef.current !== seq) return
              searchPackHydratedRef.current.add(modelId)
              push(cards)
            } catch {
              /* ignore */
            }
          }
        }

        if (cancelled || searchPackSeqRef.current !== seq) return
        const extras = [...byKey.values()]
        setSearchPackExtras(extras)
        if (extras.length) onSeedBrowseModels?.(extras)
      })()
    }, 320)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
    // Gallery read via ref so crawl churn doesn't cancel search.
  }, [deferredSearchQuery, onSeedBrowseModels])

  const ruleKeywordExtras = useMemo(() => {
    const extras: string[] = []
    if (result.searchApiTag) extras.push(result.searchApiTag)
    if (tagFilter) extras.push(tagFilter)
    return extras
  }, [result.searchApiTag, tagFilter])

  const ruleScopedModels = useMemo(() => {
    let list: WatchRuleTestModel[]
    if (result.crawlSource) {
      list = enrichedModels
    } else {
      const ruleKeywords = browseRule ? parseRuleFilterTags(browseRule.query ?? '') : []
      // Tag/query rules: API already scoped results — model.tags often omits the searched tag.
      if (ruleKeywords.length > 0 && enrichedModels.length > 0) {
        list = enrichedModels
      } else {
        const hasRuleKeywords = ruleKeywords.length > 0
        if (!browseRule || (!hasRuleKeywords && !ruleKeywordExtras.length)) {
          list = enrichedModels
        } else {
          list = enrichedModels.filter((m) =>
            modelMatchesRuleBrowseFilter(m, browseRule, ruleKeywordExtras)
          )
        }
      }
    }
    // Numeric ID lookup must stay visible even if rule keyword filter would drop it.
    if (idLookupModel) {
      const key = browseModelDedupeKey(idLookupModel)
      if (!list.some((m) => browseModelDedupeKey(m) === key)) {
        list = [idLookupModel, ...list]
      }
    }
    return list.filter(m => !unavailableVersionIds?.has(m.versionId) && !unavailableModelIds?.has(m.id))
  }, [enrichedModels, browseRule, ruleKeywordExtras, result.crawlSource, idLookupModel, unavailableVersionIds, unavailableModelIds])

  // The Browse cards a Paused / Banned tag holds back, worked out once per card list. The walks over
  // ruleScopedModels below read this set (it holds only those cards) instead of asking modelHasPolicyTag per card each.
  const policyTaggedCards = useMemo(() => {
    const tagged = new Set<WatchRuleTestModel>()
    for (const m of ruleScopedModels) if (modelHasPolicyTag(m.tags, hiddenTags, bannedTags, tagPolicyOptions)) tagged.add(m)
    return tagged
  }, [ruleScopedModels, hiddenTags, bannedTags, tagPolicyOptions])

  const ownedModelIds = useMemo(() => {
    const ids = new Set(ownedModelIdsFromInventory)
    // Pack pages: owning any versionId on a Browse card marks that modelId as owned,
    // even if the library row still has a stale/missing modelId.
    for (const m of ruleScopedModels) {
      if (m.id > 0 && (m.hasOwnedVersion || (m.versionId > 0 && ownedVersionIds.has(m.versionId)))) {
        ids.add(m.id)
      }
    }
    return ids
  }, [ownedModelIdsFromInventory, ruleScopedModels, ownedVersionIds])

  const isSkippedPendingModel = useCallback(
    (m: WatchRuleTestModel) =>
      m.versionId > 0 && Boolean(skippedPendingVersionIds?.has(m.versionId)),
    [skippedPendingVersionIds]
  )

  const isAwaitingConfirmModel = useCallback(
    (m: WatchRuleTestModel) =>
      !m.inInventory &&
      !ownedVersionIds.has(m.versionId) &&
      !isBanned(m) &&
      !isSkippedPendingModel(m) &&
      (ownedModelIds.has(m.id) ||
        (m.versionId > 0 && Boolean(pendingUpdateVersionIds?.has(m.versionId)))),
    [ownedModelIds, ownedVersionIds, isBanned, isSkippedPendingModel, pendingUpdateVersionIds]
  )

  const browseRatingCounts = useMemo(
    () => countModelsByRatingFilter(ruleScopedModels),
    [ruleScopedModels]
  )

  const browseTypeCounts = useMemo(() => countBrowseModelTypes(ruleScopedModels), [ruleScopedModels])
  /** The type filter hides loaded cards: an empty grid then is not a reason to auto-advance pages. */
  const typeFilterHidesCards = Boolean(modelTypeFilter) &&
    browseTypeCounts.some(([label]) => !matchesBrowseModelType(label, modelTypeFilter))

  const ruleKeywordFilterActive = Boolean(
    !result.crawlSource &&
      browseRule &&
      parseRuleFilterTags(browseRule.query ?? '').length > 0
  )
  const galleryModelCount =
    ruleKeywordFilterActive || ruleKeywordExtras.length > 0
      ? ruleScopedModels.length
      : sampleModels.length

  const loadedLabel =
    result.totalItems != null &&
    result.totalItems > galleryModelCount &&
    !ruleKeywordFilterActive
      ? `${galleryModelCount} / ${result.totalItems}`
      : `${galleryModelCount}`

  const filteredOutByRuleCount =
    ruleKeywordFilterActive && enrichedModels.length > ruleScopedModels.length
      ? enrichedModels.length - ruleScopedModels.length
      : 0

  const prevHiddenTagsRef = useRef(hiddenTags)
  useEffect(() => {
    const prev = prevHiddenTagsRef.current
    prevHiddenTagsRef.current = hiddenTags
    const unblocked = prev.filter(
      (p) => !hiddenTags.some((h) => h.toLowerCase() === p.toLowerCase())
    )
    if (!unblocked.length) return
    const newlyVisible = ruleScopedModels.filter((m) =>
      unblocked.some((tag) => modelHasFuzzyTag(m.tags, tag))
    ).length
    if (newlyVisible > 0) {
      setMessage(
        t('browse.tagsUnblockedVisible', { count: newlyVisible, tags: unblocked.join(', ') })
      )
    }
  }, [hiddenTags, ruleScopedModels, t])

  const filtered = useMemo(() => {
    // ruleScopedModels is already one card per dedupe key (enrichedModels merges them), so the passing
    // cards are kept in order without another key map.
    const out: WatchRuleTestModel[] = []
    // The deferred search only, so typing does not refilter the catalog per keystroke (the field shows the text at
    // once; the cards follow the deferred copy).
    const matchQuery = deferredSearchQuery.trim()
    const searchActive = matchQuery.length > 0
    const searchMatchedModelIds = browseSearchMatchedModelIds(ruleScopedModels, matchQuery)

    // ── SEARCH ACTIVE: only match matters. Never apply hide filters. ─────────
    // See src/shared/browse-search.ts — HARD INVARIANT.
    if (searchActive) {
      for (const m of ruleScopedModels) {
        if (incompleteModelIds?.has(m.id)) continue
        if (!browseCardVisibleDuringSearch(m, matchQuery, searchMatchedModelIds)) continue
        out.push(m)
      }
      return out
    }

    for (const m of ruleScopedModels) {
      if (incompleteModelIds?.has(m.id)) continue
      if (!matchesRatingFilter({ nsfw: m.nsfw, nsfwLevel: m.nsfwLevel }, ratingFilter)) {
        continue
      }
      if (!matchesBrowseModelType(m.type, modelTypeFilter)) continue

      if (hideAwaitingAccess && (isBrowseAwaitingModel(m, awaitingAccessVersionIds) ||
        (m.isAccessChecking && !presentedPublicVersions.current.has(m.versionId)))) continue
      if (hideBanned && m.isBanned) continue
      if (onlyMissing && m.inInventory) continue

      const inActiveQueue =
        m.versionId > 0
          ? queueActiveForFilter.byVersion.has(m.versionId)
          : m.id > 0 && queueActiveForFilter.byModel.has(m.id)

      if (!showAwaitingConfirm && isAwaitingConfirmModel(m)) continue
      if (!showSkipped && isSkippedPendingModel(m)) continue

      if (!inActiveQueue) {
        if (forgottenModelIds?.has(m.id)) continue
        if (!showBlockedModels && policyTaggedCards.has(m)) continue
        if (tagFilter && !modelHasFuzzyTag(m.tags, tagFilter)) continue
      }

      out.push(m)
    }
    return out
  }, [
    ruleScopedModels,
    ratingFilter,
    modelTypeFilter,
    onlyMissing,
    hideBanned,
    showBlockedModels,
    hideAwaitingAccess,
    awaitingAccessVersionIds,
    showAwaitingConfirm,
    showSkipped,
    isAwaitingConfirmModel,
    isSkippedPendingModel,
    bannedVersionIds,
    policyTaggedCards,
    forgottenModelIds,
    incompleteModelIds,
    tagFilter,
    deferredSearchQuery,
    queueActiveForFilter
  ])

  const displayModels = useMemo(() => {
    const searchActive = deferredSearchQuery.trim().length > 0
    // A provisional queue check is not a catalog card. Include verified transfers,
    // explicit paused picks and known status rows outside the gallery.
    const orphanCandidates = queue
      .filter((i) => canShowQueueOnlyCard(i, queuePaused))
      .filter((i) =>
        searchActive ||
        (matchesRatingFilter({ nsfw: i.nsfw, nsfwLevel: i.nsfwLevel }, ratingFilter) &&
          matchesBrowseModelType(i.modelType, modelTypeFilter))
      )
    let orphans: WatchRuleTestModel[] = []
    if (orphanCandidates.length) {
      // Only the gallery keys are needed (filtered is a part of enrichedModels), as numbers, not a card map.
      const knownVersionIds = new Set<number>()
      const knownModelIds = new Set<number>()
      for (const m of enrichedModels) {
        if (m.versionId > 0) knownVersionIds.add(m.versionId)
        else knownModelIds.add(m.id)
      }
      const orphanSeen = new Set<string>()
      orphans = orphanCandidates
        .filter((i) => {
          const key = i.versionId > 0 ? `v:${i.versionId}` : `m:${i.modelId}`
          // A known card was already evaluated by the gallery filters. Queue
          // membership must not reinsert a hidden Updates/skipped/tag-filtered card.
          if (orphanSeen.has(key) || (i.versionId > 0 ? knownVersionIds.has(i.versionId) : knownModelIds.has(i.modelId))) return false
          orphanSeen.add(key)
          return true
        })
        .map((i) => {
          const synthetic = modelFromQueueItem(i, ownedVersionIds)
          const known = applyBrowseQueueAccess([currentCardsByKey.get(browseCardLookupKey(synthetic)) ?? synthetic], [i], {
            preserveChecking: true, queuePaused
          })[0]
          return { ...known, isBanned: isBanned(known) }
        })
        .filter(m => !unavailableModelIds?.has(m.id) && !unavailableVersionIds?.has(m.versionId))
        .filter(m => searchActive ||
          ((!onlyMissing || !m.inInventory) && (!hideBanned || !m.isBanned) &&
            (!hideAwaitingAccess || (!isBrowseAwaitingModel(m, awaitingAccessVersionIds) &&
              (!m.isAccessChecking || presentedPublicVersions.current.has(m.versionId)))) &&
            (showAwaitingConfirm || !isAwaitingConfirmModel(m)) &&
            (showSkipped || !isSkippedPendingModel(m)) && !unavailableVersionIds?.has(m.versionId)))
        .filter((m) => !searchActive || modelMatchesBrowseSearch(m, deferredSearchQuery))
    }

    // filtered has one card per key and a queue-only card's key is in neither it nor the other queue-only cards,
    // so the gallery cards in their order followed by the queue-only cards in theirs is already the 'recent' order.
    const sorted = [...filtered, ...orphans]
    switch (browseSort) {
      case 'folder': {
        const folderKeys = new Map<string, string>()
        for (const m of sorted) {
          const k = browseModelDedupeKey(m)
          if (!folderKeys.has(k)) {
            folderKeys.set(
              k,
              resolveModelRoutingTag(m.tags, routingTag, tagRules, m.baseModel).routingTag || '\uffff'
            )
          }
        }
        sorted.sort((a, b) => {
          const fa = folderKeys.get(browseModelDedupeKey(a)) ?? '\uffff'
          const fb = folderKeys.get(browseModelDedupeKey(b)) ?? '\uffff'
          return fa.localeCompare(fb) || a.name.localeCompare(b.name)
        })
        break
      }
      case 'downloads':
        sorted.sort(
          (a, b) =>
            compareOptionalCount(a.downloadCount, b.downloadCount) || a.name.localeCompare(b.name)
        )
        break
      case 'likes':
        sorted.sort(
          (a, b) =>
            compareOptionalCount(a.thumbsUpCount, b.thumbsUpCount) || a.name.localeCompare(b.name)
        )
        break
      case 'name':
        sorted.sort((a, b) => a.name.localeCompare(b.name))
        break
      case 'published': {
        const pubTs = new Map<string, number>()
        for (const m of sorted) {
          const k = browseModelDedupeKey(m)
          if (!pubTs.has(k)) {
            const ts = m.publishedAt ? Date.parse(m.publishedAt) : NaN
            pubTs.set(k, Number.isFinite(ts) ? ts : NaN)
          }
        }
        sorted.sort((a, b) => {
          const ta = pubTs.get(browseModelDedupeKey(a)) ?? NaN
          const tb = pubTs.get(browseModelDedupeKey(b)) ?? NaN
          const aHas = Number.isFinite(ta)
          const bHas = Number.isFinite(tb)
          if (aHas && bHas) return tb - ta
          if (aHas) return -1
          if (bHas) return 1
          return a.name.localeCompare(b.name)
        })
        break
      }
      case 'recent':
      default:
        break
    }
    if (sortAscending) sorted.reverse()
    if (browseSettledToEnd && !searchActive) {
      const withIdx = sorted.map((m, i) => ({ m, i }))
      withIdx.sort((a, b) => {
        const sa = isBrowseSettledModel(a.m, awaitingAccessVersionIds) ? 1 : 0
        const sb = isBrowseSettledModel(b.m, awaitingAccessVersionIds) ? 1 : 0
        if (sa !== sb) return sa - sb
        return a.i - b.i
      })
      return withIdx.map((x) => x.m)
    }
    return sorted
  }, [
    filtered,
    enrichedModels,
    currentCardsByKey,
    onlyMissing,
    hideBanned,
    hideAwaitingAccess,
    showAwaitingConfirm,
    showSkipped,
    isAwaitingConfirmModel,
    isSkippedPendingModel,
    unavailableVersionIds,
    unavailableModelIds,
    sortAscending,
    ownedVersionIds,
    awaitingAccessVersionIds,
    isBanned,
    browseSort,
    tagRules,
    routingTag,
    browseSettledToEnd,
    deferredSearchQuery,
    ratingFilter,
    modelTypeFilter,
    queue,
    queuePaused,
    queueActiveMembershipKey
  ])

  /** Lazy/pages: manual next page when Hide owned hides everything (don't wait for harvest backfill). */
  const canManualLoadMore = useMemo(() => {
    if (!result.crawlSource) return false
    if (resultsDisplayMode === 'autoAdvance') return false
    if (!onlyMissing || displayModels.length > 0) return false
    if (crawlPageMeta?.catalogComplete === true) return false
    const moreFromMeta = crawlPageMeta?.hasMorePages ?? hasMore
    if (!moreFromMeta && !result.nextCursor) return false
    return ruleScopedModels.length > 0 || Boolean(moreFromMeta)
  }, [
    result.crawlSource,
    result.nextCursor,
    resultsDisplayMode,
    onlyMissing,
    displayModels.length,
    crawlPageMeta?.catalogComplete,
    crawlPageMeta?.hasMorePages,
    hasMore,
    ruleScopedModels.length
  ])

  const effectiveCanLoadMore = canLoadMorePages || canManualLoadMore

  useEffect(() => {
    hasMoreRef.current = effectiveCanLoadMore
  }, [effectiveCanLoadMore])

  const resultsResetKey = useMemo(
    () =>
      [
        result.crawlSource ? 'crawl' : 'manual',
        onlyMissing ? 1 : 0,
        hideBanned ? 1 : 0,
        // Deferred and trimmed: the pager resets once per search, not per keystroke or trailing space.
        deferredSearchQuery.trim().toLowerCase(),
        tagFilter ?? '',
        ratingFilter,
        modelTypeFilter ?? '',
        browseSort,
        resultsDisplayMode,
        resultsPageSize
      ].join('|'),
    [
      result.crawlSource,
      onlyMissing,
      hideBanned,
      deferredSearchQuery,
      tagFilter,
      ratingFilter,
      modelTypeFilter,
      browseSort,
      resultsDisplayMode,
      resultsPageSize
    ]
  )

  // A card object keeps its tier and pair key while its scanned fields are the same (most of the list on a
  // queue change).
  const [pairUnitCache] = useState(() => new WeakMap<object, QualityTierPairInfo>())
  const displayPairUnits = useMemo(
    () => buildQualityTierPairUnits(displayModels, tierScannableFromBrowse, pairUnitCache),
    [displayModels, pairUnitCache]
  )

  // The pager page is kept for the session (page view store; reset with the entry when Preserve
  // filters is off). Browse has no one-shot jump, so every page is the page's own view.
  const resultsWindow = useResultsWindow(
    displayPairUnits,
    resultsDisplayMode,
    resultsPageSize,
    resultsResetKey,
    { initialPage: view.page, onPageChange: (page) => view.setPage(page) }
  )
  useEffect(() => {
    keepShownRef.current = resultsWindow.keepShown
  }, [resultsWindow.keepShown])
  const gridUnits = resultsWindow.visible
  useLayoutEffect(() => {
    for (const unit of gridUnits) {
      for (const card of unit.kind === 'pair' ? [unit.high, unit.low] : [unit.item]) {
        if (!card.isAccessChecking && !isBrowseAwaitingModel(card, awaitingAccessVersionIds)) {
          presentedPublicVersions.current.add(card.versionId)
        }
      }
    }
  }, [gridUnits, awaitingAccessVersionIds])
  const liveResultsRef = useLiveResultsAnchor(
    gridUnits.map(unit => unit.kind === 'pair' ? `pair:${unit.key}` : browseModelDedupeKey(unit.item)).join('|') + `::queue:${queueActiveMembershipKey}`,
    `${resultsResetKey}|${resultsWindow.page}|${hideAwaitingAccess}|${showAwaitingConfirm}|${showSkipped}|${showBlockedModels}|${sortAscending}`,
    isActive
  )
  const gridPreviewModels = useMemo(() => {
    const models: WatchRuleTestModel[] = []
    for (const unit of gridUnits) {
      if (unit.kind === 'pair') {
        models.push(unit.high, unit.low)
      } else {
        models.push(unit.item)
      }
    }
    return models
  }, [gridUnits])
  const { ids: previewViewportIds } = usePreviewViewportPriority(
    liveResultsRef, isActive, gridPreviewModels.map((m) => m.versionId).join(','), 0
  )
  const visiblePreviewModels = useMemo(() => isActive
    ? gridPreviewModels.filter((m) => previewViewportIds.has(m.versionId))
    : [], [isActive, gridPreviewModels, previewViewportIds])
  const previewCacheReady = useBrowsePreviewCache(
    visiblePreviewModels.filter((m) => !previewUrlsFor(m).length).map((m) => m.versionId),
    (cached) => {
      setPreviewOverrides((prev) => {
        let next = prev
        for (const [id, card] of Object.entries(cached)) {
          // A live resolve or an explicit preferred image wins over cache hydration.
          if (prev[Number(id)]) continue
          const urls = card.previewUrls?.length ? card.previewUrls : card.previewUrl ? [card.previewUrl] : []
          if (!urls.length) continue
          if (next === prev) next = { ...prev }
          next[Number(id)] = { previewUrl: urls[0], previewUrls: mapPreviewSrcs(urls) }
        }
        return next
      })
    }
  )

  useEffect(() => {
    if (!previewCacheReady) return
    void fetchMissingPreviews(visiblePreviewModels)
  }, [previewCacheReady, visiblePreviewModels, fetchMissingPreviews])

  useEffect(() => {
    if (!browseVideoPreviews || !isActive) return
    const versionIds = [...new Set(visiblePreviewModels.map((m) => m.versionId).filter((id) => id > 0))]
    if (!versionIds.length) return
    let cancelled = false
    void window.api.getVersionVideoPreview(versionIds).then((map) => {
      if (cancelled) return
      const next: Record<number, ModelCardPreviewOverride> = {}
      for (const [vid, meta] of Object.entries(map)) {
        const patch = videoPreviewOverrideFromDbMeta(meta)
        if (patch) next[Number(vid)] = patch
      }
      // A re-read with the same rows (each change of the visible cards) sets nothing. The ref takes the merged rows
      // at once, so a read before the render compares with what was set.
      const merged = mergeVideoDbOverrides(videoDbOverridesRef.current, next)
      if (merged === videoDbOverridesRef.current) return
      videoDbOverridesRef.current = merged
      setVideoDbOverrides((prev) => mergeVideoDbOverrides(prev, next))
    })
    return () => {
      cancelled = true
    }
  }, [browseVideoPreviews, isActive, visiblePreviewModels, videoDbReloadKey])

  useEffect(() => {
    return window.api.onVideoPreviewSyncComplete(() => {
      setVideoDbReloadKey((k) => k + 1)
    })
  }, [])

  useEffect(() => {
    if (resultsDisplayMode !== 'pages') {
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
  }, [resultsWindow.page, resultsDisplayMode, resultsWindow.consumeUserPageNavigation])

  useEffect(() => {
    if (resultsDisplayMode !== 'autoAdvance') {
      showAutoAdvanceHint(null)
      autoAdvanceAttemptsRef.current = 0
      return
    }
    if (!onlyMissing) {
      showAutoAdvanceHint(null)
      autoAdvanceAttemptsRef.current = 0
      return
    }
    if (displayModels.length > 0 || typeFilterHidesCards) {
      showAutoAdvanceHint(null)
      autoAdvanceAttemptsRef.current = 0
      return
    }
    if (!canLoadMorePages || loadingMore) return
    if (autoAdvanceAttemptsRef.current >= 20) {
      showAutoAdvanceHint(t('resultsPager.autoAdvanceStop'))
      return
    }
    autoAdvanceAttemptsRef.current += 1
    showAutoAdvanceHint(t('resultsPager.autoAdvanceOwned'))
    void onLoadMore()
  }, [
    resultsDisplayMode,
    onlyMissing,
    displayModels.length,
    typeFilterHidesCards,
    canLoadMorePages,
    loadingMore,
    onLoadMore,
    showAutoAdvanceHint,
    t
  ])

  useEffect(() => {
    if (resultsDisplayMode === 'pages' || !isActive) return
    const el = gridSentinelRef.current
    if (!el || !resultsWindow.hasMoreLazy) return

    // Only expand the local lazy window. On-demand API fetch is explicit (pager button) —
    // otherwise a short Hide-owned grid keeps the sentinel on-screen and drains the catalog.
    const obs = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting) {
        startTransition(() => resultsWindow.expandLazy())
      }
    })
    obs.observe(el)
    return () => obs.disconnect()
  }, [
    resultsDisplayMode,
    resultsWindow.hasMoreLazy,
    resultsWindow.expandLazy,
    gridUnits.length,
    isActive
  ])

  const tagCatalog = useMemo((): TagCount[] => {
    if (!showTagStats) return []
    const models: WatchRuleTestModel[] = [...tagCatalogStore.cards.values()].map((m) => ({
      ...m,
      isBanned: isBanned(m),
      inInventory: m.inInventory || ownedVersionIds.has(m.versionId)
    }))
    const seenVersions = new Set(models.map((m) => m.versionId))
    for (const item of queue) {
      if (item.status === 'done' || !item.civitaiTags?.length) continue
      if (seenVersions.has(item.versionId)) continue
      seenVersions.add(item.versionId)
      const synthetic = modelFromQueueItem(item, ownedVersionIds)
      models.push({ ...synthetic, isBanned: isBanned(synthetic) })
    }
    // Hidden tags (Tag folders ×) are not listed in the Browse tag sidebar.
    return aggregateResultTags(models).filter((row) => !tagVisibility.isHidden(row.name))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tagCatalogTick bumps when pages merge
  }, [showTagStats, tagCatalogTick, localBanned, localUnbanned, ownedVersionIds, queue, isBanned, tagVisibility])

  const filteredTagCatalog = useMemo(() => {
    const q = tagSearch.trim()
    if (!q) return tagCatalog
    return tagCatalog.filter((t) => fuzzyTagMatch(q, t.name))
  }, [tagCatalog, tagSearch])

  const tagDomainStats = useMemo(() => {
    let fromCom = 0
    let fromRed = 0
    for (const t of tagCatalog) {
      fromCom += t.fromCom ?? 0
      fromRed += t.fromRed ?? 0
    }
    return { unique: tagCatalog.length, fromCom, fromRed }
  }, [tagCatalog])

  const isTagPaused = useCallback(
    (tagName: string) => hiddenTags.some((t) => t.toLowerCase() === tagName.toLowerCase()),
    [hiddenTags]
  )

  const isTagBanned = useCallback(
    (tagName: string) => bannedTags.some((t) => t.toLowerCase() === tagName.toLowerCase()),
    [bannedTags]
  )

  const missingCount = useMemo(() => ruleScopedModels.filter(
    (m) =>
      !m.inInventory &&
      !m.isBanned &&
      !isBrowseAwaitingModel(m, awaitingAccessVersionIds)
  ).length, [ruleScopedModels, awaitingAccessVersionIds])

  const headerToggleAvailability = useMemo(() => browseHeaderToggleAvailability(ruleScopedModels, {
    isAwaiting: (m) => isBrowseAwaitingModel(m, awaitingAccessVersionIds),
    isAwaitingConfirm: isAwaitingConfirmModel,
    isSkipped: isSkippedPendingModel,
    hasPolicyTag: (m) => policyTaggedCards.has(m),
    showAwaitingConfirm,
    showSkipped,
    showBlocked: showBlockedModels
  }), [
    ruleScopedModels,
    awaitingAccessVersionIds,
    isAwaitingConfirmModel,
    isSkippedPendingModel,
    policyTaggedCards,
    showAwaitingConfirm,
    showSkipped,
    showBlockedModels
  ])

  // At start the filters stay on by default (hide owned /
  // hide excluded / hide awaiting), even while the gallery is still empty: an empty
  // category only disables its checkbox (is-unavailable), it does not uncheck it.

  const filterBreakdown = useMemo(() => {
    const counts = { content: 0, type: 0, skipped: 0, owned: 0, tag: 0, banned: 0 }
    for (const m of ruleScopedModels) {
      const q = queueItemFor(m)
      const inActiveQueue = q?.status === 'queued' || q?.status === 'downloading'
      if (inActiveQueue) continue
      if (!matchesRatingFilter({ nsfw: m.nsfw, nsfwLevel: m.nsfwLevel }, ratingFilter)) {
        counts.content++
        continue
      }
      if (!matchesBrowseModelType(m.type, modelTypeFilter)) {
        counts.type++
        continue
      }
      if (hideBanned && m.isBanned) {
        counts.banned++
        continue
      }
      if (!showBlockedModels && policyTaggedCards.has(m)) {
        counts.skipped++
        continue
      }
      if (
        hideAwaitingAccess &&
        isBrowseAwaitingModel(m, awaitingAccessVersionIds)
      ) {
        continue
      }
      if (onlyMissing && m.inInventory) {
        counts.owned++
        continue
      }
      if (tagFilter && !modelHasFuzzyTag(m.tags, tagFilter)) {
        counts.tag++
        continue
      }
    }
    return counts
  }, [
    ruleScopedModels,
    ratingFilter,
    modelTypeFilter,
    hideBanned,
    showBlockedModels,
    policyTaggedCards,
    hideAwaitingAccess,
    awaitingAccessVersionIds,
    onlyMissing,
    result.crawlSource,
    tagFilter,
    queueItemFor,
    isBanned
  ])

  const hiddenByBlockedInView = !showBlockedModels ? filterBreakdown.skipped : 0
  const waitingCount = queue.filter((i) => i.status === 'queued').length
  const downloadingCount = queue.filter((i) => i.status === 'downloading').length
  const failedCount = queue.filter((i) => i.status === 'failed').length
  const downloadingItems = queue.filter((i) => i.status === 'downloading')
  const deferredCount = deferredAwaitingCount

  // Fetch / load-more progress belongs only in the bottom GlobalStatusBar — never an
  // in-panel "Loading…" between search and the Owned/Yield bar.
  const activelyFetchingPage =
    loadingMore ||
    crawlProgress?.phase === 'fetching' ||
    crawlProgress?.phase === 'fetching-tags' ||
    crawlProgress?.phase === 'processing'

  const galleryIdleEmpty = !displayModels.length && ruleScopedModels.length === 0

  const showEmptyHint = !displayModels.length && ruleScopedModels.length > 0

  const resultsUpdating = activelyFetchingPage

  const emptyPeekRuleLines = useMemo(() => {
    const rules =
      enabledBrowseRules.length > 0
        ? enabledBrowseRules
        : browseRule
          ? [browseRule]
          : []
    return rules.map((rule) => {
      const st =
        crawlStatusByRule[rule.id] ??
        crawlStatusByRule[`${rule.id}:red`] ??
        crawlStatusByRule[`${rule.id}:com`] ??
        (browseRule?.id === rule.id ? crawlStatus : null)
      return {
        id: rule.id,
        name: rule.name,
        peeks: st?.peekCount ?? 0
      }
    })
  }, [enabledBrowseRules, browseRule, crawlStatusByRule, crawlStatus])

  const pipelineVersionIds = useMemo(() => {
    const ids = new Set<number>()
    for (const item of queue) {
      if (
        item.versionId > 0 &&
        (item.status === 'queued' ||
          item.status === 'downloading' ||
          item.status === 'failed' ||
          item.status === 'deferred')
      ) {
        ids.add(item.versionId)
      }
    }
    return ids
  }, [queue])

  const { notQueuedMissing: notQueuedMissingCount, blockedBySkipTag: blockedBySkipTagCount } = useMemo(
    () =>
      browseNotQueuedCounts(
        ruleScopedModels,
        (m) => isBrowseAwaitingModel(m, awaitingAccessVersionIds),
        pipelineVersionIds,
        (m) => policyTaggedCards.has(m)
      ),
    [ruleScopedModels, awaitingAccessVersionIds, pipelineVersionIds, policyTaggedCards]
  )

  const eligibleNotQueuedCount = Math.max(0, notQueuedMissingCount - blockedBySkipTagCount)

  const catalogBreakdown = useMemo(() => {
    const liveStats = crawlPageMeta?.galleryStats ?? crawlProgress?.galleryStats ?? null
    // Cache cards arrive in small chunks after the complete catalog count. Do not
    // replace that count with a partial grid, or borrow it for a manual/rule-filtered result.
    const useLiveStats =
      Boolean(liveStats) &&
      ((!result.crawlSource && result.currentPage === 0) ||
        (result.crawlSource &&
          liveStats!.total > ruleScopedModels.length &&
          (result.totalItems ?? sampleModels.length) >= liveStats!.total))

    if (useLiveStats && liveStats) {
      const total = liveStats.total
      const pct = (n: number) => (total > 0 ? (n / total) * 100 : 0)
      const awaitingConfirm = liveStats.awaitingConfirm ?? 0
      return {
        owned: liveStats.owned,
        excluded: liveStats.excluded,
        skipTag: liveStats.skipTag,
        awaiting: liveStats.awaiting,
        awaitingConfirm,
        missingEligible: liveStats.missing,
        total,
        ownedPct: pct(liveStats.owned),
        excludedPct: pct(liveStats.excluded),
        skipTagPct: pct(liveStats.skipTag),
        awaitingPct: pct(liveStats.awaiting),
        awaitingConfirmPct: pct(awaitingConfirm),
        missingPct: pct(liveStats.missing),
        ownedOfDownloadablePct:
          liveStats.owned + liveStats.missing > 0
            ? Math.round((liveStats.owned / (liveStats.owned + liveStats.missing)) * 100)
            : 0
      }
    }

    let owned = 0
    let excluded = 0
    let skipTag = 0
    let awaiting = 0
    let awaitingConfirm = 0
    let missingEligible = 0
    for (const m of ruleScopedModels) {
      if (m.inInventory) {
        owned++
        continue
      }
      if (isBanned(m)) {
        excluded++
        continue
      }
      if (policyTaggedCards.has(m)) {
        skipTag++
        continue
      }
      if (isBrowseAwaitingModel(m, awaitingAccessVersionIds)) {
        awaiting++
        continue
      }
      if (isAwaitingConfirmModel(m)) {
        awaitingConfirm++
        continue
      }
      missingEligible++
    }
    const total = owned + excluded + skipTag + awaiting + awaitingConfirm + missingEligible
    const pct = (n: number) => (total > 0 ? (n / total) * 100 : 0)
    return {
      owned,
      excluded,
      skipTag,
      awaiting,
      awaitingConfirm,
      missingEligible,
      total,
      ownedPct: pct(owned),
      excludedPct: pct(excluded),
      skipTagPct: pct(skipTag),
      awaitingPct: pct(awaiting),
      awaitingConfirmPct: pct(awaitingConfirm),
      missingPct: pct(missingEligible),
      ownedOfDownloadablePct:
        owned + missingEligible > 0 ? Math.round((owned / (owned + missingEligible)) * 100) : 0
    }
  }, [
    ruleScopedModels,
    policyTaggedCards,
    awaitingAccessVersionIds,
    localBanned,
    localUnbanned,
    crawlProgress?.galleryStats,
    crawlPageMeta?.galleryStats,
    result.crawlSource,
    result.currentPage,
    result.totalItems,
    sampleModels.length,
    isBanned,
    isAwaitingConfirmModel
  ])
  const pauseOffscreen = useOffscreenPause()
  const barStyles = stackedBarStyles([
    catalogBreakdown.ownedPct,
    sessionYieldCount > 0 && catalogBreakdown.total > 0 ? Math.min(100, (sessionYieldCount / catalogBreakdown.total) * 100) : 0,
    catalogBreakdown.awaitingConfirmPct,
    catalogBreakdown.awaitingPct,
    catalogBreakdown.skipTagPct,
    catalogBreakdown.excludedPct
  ])

  const showBrowseStatsDebug =
    uiExtended && (eligibleNotQueuedCount > 0 || failedCount > 0 || downloadingCount > 0)

  const libraryByDomain = useMemo(() => {
    let com = 0
    let red = 0
    for (const r of inventory) {
      if (r.civitaiDomain === 'red') red++
      else com++
    }
    return { com, red }
  }, [inventory])

  const browseByDomain = useMemo(() => {
    let loadedCom = 0
    let loadedRed = 0
    let ownedCom = 0
    let ownedRed = 0
    for (const m of ruleScopedModels) {
      const isRed = m.sourceDomain === 'red'
      if (isRed) {
        loadedRed++
        if (m.inInventory) ownedRed++
      } else {
        loadedCom++
        if (m.inInventory) ownedCom++
      }
    }
    return { loadedCom, loadedRed, ownedCom, ownedRed }
  }, [ruleScopedModels])

  const queueByDomain = useMemo(() => {
    let com = 0
    let red = 0
    for (const item of queue) {
      if (item.status !== 'queued' && item.status !== 'downloading') continue
      if (item.sourceDomain === 'red') red++
      else com++
    }
    return { com, red }
  }, [queue])

  const showDomain = useCallback(
    (domain: 'com' | 'red') => {
      if (civitaiDomain === 'both') return true
      if (civitaiDomain === domain) return true
      const lib = domain === 'red' ? libraryByDomain.red : libraryByDomain.com
      const loaded = domain === 'red' ? browseByDomain.loadedRed : browseByDomain.loadedCom
      const q = domain === 'red' ? queueByDomain.red : queueByDomain.com
      return lib > 0 || loaded > 0 || q > 0
    },
    [civitaiDomain, libraryByDomain, browseByDomain, queueByDomain]
  )

  const hasDomainStats =
    libraryByDomain.com + libraryByDomain.red > 0 ||
    browseByDomain.loadedCom + browseByDomain.loadedRed > 0 ||
    queueByDomain.com + queueByDomain.red > 0

  const routeTagAsFolder = useCallback(
    async (tagName: string) => {
      const existing = findRuleForTag(tagName, tagRules)
      if (existing) {
        setRoutingTag(tagName)
        setMessage(t('browse.folderRouteExisting', { tag: tagName, path: existing.folderPath }))
        setTagsOpen(false)
        return
      }
      const path = await window.api.pickFolder()
      if (!path) return
      try {
        await onSaveTagRules([
          ...tagRules,
          { id: crypto.randomUUID(), tagName, folderPath: path }
        ])
        setRoutingTag(tagName)
        setMessage(t('browse.folderRouteCreated', { tag: tagName, path }))
        setTagsOpen(false)
      } catch (err) {
        setMessage(err instanceof Error ? err.message : String(err))
      }
    },
    [tagRules, onSaveTagRules, t]
  )

  const enqueueModel = useCallback(
    async (model: WatchRuleTestModel, opts?: { allowAfterUnban?: boolean; startNow?: boolean; withPairMate?: boolean }) => {
      if (model.inInventory) return

      const existing = liveQueueItemFor(model)
      // A queued card toggles removal; a failed card’s “Add to queue” must retry.
      if (existing?.status === 'queued') {
        setMessage('')
        try {
          await window.api.cancelDownload(model.versionId)
          markUserAction()
          setMessage(t('browse.removedFromQueue', { name: modelNameText(model.name, t) }))
        } catch (err) {
          setMessage(err instanceof Error ? err.message : String(err))
        }
        return
      }
      if (existing && existing.status === 'downloading') {
        setMessage(t('browse.alreadyDownloading', { name: modelNameText(model.name, t) }))
        return
      }

      if (!opts?.allowAfterUnban && isBanned(model)) return

      setQueuingId(model.versionId)
      setMessage('')
      try {
        const urls = getPreviewSources(model)
        const override = (model.versionId > 0 ? routingOverrides[model.versionId] : undefined)?.trim()
        // Same rule as background downloads: the resolved (first matching) tag folder, no prompt after.
        const resolvedTag =
          override ||
          resolveModelRoutingTag(model.tags, routingTag, tagRules, model.baseModel).routingTag ||
          undefined
        await window.api.enqueueDownload(
          {
            modelId: model.id,
            versionId: model.versionId,
            routingTag: resolvedTag || undefined,
            sourceDomain: model.sourceDomain
          },
          {
            modelName: model.name,
            previewUrl: urls[0],
            routingTag: resolvedTag || undefined,
            modelType: model.type,
            author: model.creator,
            civitaiTags: model.tags,
            fileSizeBytes: model.fileSizeBytes,
            nsfw: model.nsfw,
            nsfwLevel: model.nsfwLevel,
            manual: true,
            startNow: opts?.startNow
          }
        )
        setMessage('')
      } catch (err) {
        setMessage(err instanceof Error ? err.message : String(err))
      } finally {
        // The queue change of a slow enqueue shows at once too.
        markUserAction()
        setQueuingId(null)
      }

      if (opts?.withPairMate !== false) {
        const mate = findQualityPairMate(displayModels, model, tierScannableFromBrowse)
        if (mate && !mate.inInventory) {
          await enqueueModel(mate, { ...opts, withPairMate: false })
        }
      }
    },
    [isBanned, liveQueueItemFor, markUserAction, routingTag, routingOverrides, tagRules, displayModels, getPreviewSources, t]
  )

  const downloadNowModel = useCallback(
    async (model: WatchRuleTestModel, opts?: { allowAfterUnban?: boolean }) => {
      if (model.inInventory) return
      if (!opts?.allowAfterUnban && isBanned(model)) return

      const existing = liveQueueItemFor(model)
      if (
        existing &&
        (existing.status === 'queued' ||
          existing.status === 'failed' ||
          existing.status === 'deferred')
      ) {
        setMessage('')
        try {
          await window.api.runDownloadNow(existing.id)
          markUserAction()
        } catch (err) {
          setMessage(err instanceof Error ? err.message : String(err))
        }
        return
      }
      if (existing?.status === 'downloading') {
        setMessage(t('browse.alreadyDownloading', { name: modelNameText(model.name, t) }))
        return
      }

      await enqueueModel(model, { ...opts, startNow: true })
    },
    [enqueueModel, isBanned, liveQueueItemFor, markUserAction, t]
  )

  const enqueueModelRef = useRef(enqueueModel)
  enqueueModelRef.current = enqueueModel
  const openDetailRef = useRef(openDetail)
  openDetailRef.current = openDetail

  const onCardEnqueue = useCallback((model: WatchRuleTestModel) => {
    void enqueueModelRef.current(model)
  }, [])
  const onCardEnqueuePair = useCallback(
    (high: WatchRuleTestModel, low: WatchRuleTestModel) => {
      void (async () => {
        if (!high.inInventory) await enqueueModelRef.current(high, { withPairMate: false })
        if (!low.inInventory) await enqueueModelRef.current(low, { withPairMate: false })
      })()
    },
    []
  )
  const onCardViewDetails = useCallback((model: WatchRuleTestModel) => {
    openDetailRef.current(model)
  }, [])
  const closeContextMenu = useCallback(() => {
    browseContextMenuRef.current?.close()
  }, [])
  const onCardContextMenu = useCallback((e: MouseEvent, model: WatchRuleTestModel) => {
    browseContextMenuRef.current?.open(e, model)
  }, [])

  const ensureTagFolder = useCallback(
    async (tagName: string): Promise<boolean> => {
      if (findRuleForTag(tagName, tagRules)) return true
      await onSaveTagRules([...tagRules, { id: crypto.randomUUID(), tagName, folderPath: '' }])
      return true
    },
    [onSaveTagRules, tagRules]
  )

  const assignModelToTag = useCallback(
    async (model: WatchRuleTestModel, rawTag: string) => {
      const tagName = rawTag.trim()
      if (!tagName || model.versionId <= 0) return
      setMessage('')
      try {
        if (!(await ensureTagFolder(tagName))) return
        const owned = model.inInventory || ownedVersionIds.has(model.versionId)
        if (owned) {
          await window.api.assignTag([model.versionId], tagName)
          await onRefreshInventory?.()
          setMessage(t('gallery.assignedOne', { tag: tagName }))
        } else {
          setRoutingOverrides((prev) => ({ ...prev, [model.versionId]: tagName }))
          const queued = liveQueueItemFor(model)
          if (
            queued &&
            (queued.status === 'queued' ||
              queued.status === 'downloading' ||
              queued.status === 'deferred')
          ) {
            await window.api.setDownloadRouting(model.versionId, tagName)
          }
          setMessage(t('browse.assignedRoute', { tag: tagName, name: modelNameText(model.name, t) }))
        }
      } catch (err) {
        setMessage(err instanceof Error ? err.message : String(err))
        throw err
      }
    },
    [ensureTagFolder, ownedVersionIds, onRefreshInventory, liveQueueItemFor, t]
  )
  const onOpenTagFoldersRef = useRef(onOpenTagFolders)
  onOpenTagFoldersRef.current = onOpenTagFolders
  const onCardTagClick = useCallback((tag: string) => {
    if (onOpenTagFoldersRef.current) onOpenTagFoldersRef.current(tag)
    else setRoutingTag(tag)
  }, [])

  const hideTagFromBrowse = useCallback(
    async (tagName: string) => {
      if (!onHiddenTagsChange) return
      const lower = tagName.toLowerCase()
      if (bannedTags.some((t) => t.toLowerCase() === lower)) return
      if (hiddenTags.some((t) => t.toLowerCase() === lower)) return
      await onHiddenTagsChange([...hiddenTags, tagName])
      setShowBlockedModels(false)
      if (tagFilter?.toLowerCase() === lower) setTagFilter(null)
      setMessage(t('browse.tagBlockedMsg', { tag: tagName }))
      setTagsOpen(false)
    },
    [bannedTags, hiddenTags, onHiddenTagsChange, tagFilter, t]
  )

  const unhideTag = useCallback(
    async (tagName: string) => {
      const lower = tagName.toLowerCase()
      if (bannedTags.some((t) => t.toLowerCase() === lower)) {
        if (onOpenTagFoldersRef.current) {
          setTagsOpen(false)
          onOpenTagFoldersRef.current(tagName)
        } else {
          setMessage(t('browse.bannedTagsHint'))
        }
        return
      }
      if (!onHiddenTagsChange) return
      await onHiddenTagsChange(hiddenTags.filter((t) => t.toLowerCase() !== lower))
      setMessage(t('browse.tagUnblockedMsg', { tag: tagName }))
    },
    [bannedTags, hiddenTags, onHiddenTagsChange, t]
  )

  const executeExcludeVersion = useCallback(
    (model: WatchRuleTestModel) => {
      startTransition(() => {
        setLocalBannedVersions((prev) => new Set(prev).add(model.versionId))
        setLocalAllowedVersions((prev) => {
          const next = new Set(prev)
          next.delete(model.versionId)
          return next
        })
      })
      onBrowseModelBanChange?.(model.id, true, { versionId: model.versionId })
      setMessage(t('gallery.banned', { name: modelNameText(model.name, t) }))
      void window.api
        .excludeVersion({
          modelId: model.id,
          versionId: model.versionId,
          modelName: model.name,
          versionName: model.versionName,
          previewUrl: getPreviewSources(model)[0] ?? model.previewUrl,
          sourceDomain: model.sourceDomain,
          author: model.creator,
          baseModel: model.baseModel,
          modelType: model.type,
          tags: model.tags
        })
        .then(() => {
          if (model.inInventory) return onRefreshInventory?.()
        })
        .catch((err) => {
          startTransition(() => {
            setLocalBannedVersions((prev) => {
              const next = new Set(prev)
              next.delete(model.versionId)
              return next
            })
          })
          onBrowseModelBanChange?.(model.id, false, { versionId: model.versionId })
          setMessage(err instanceof Error ? err.message : String(err))
        })
    },
    [onBrowseModelBanChange, onRefreshInventory, getPreviewSources, t]
  )

  const executeBanModel = useCallback((model: WatchRuleTestModel) => {
    setLocalBanned(prev => new Set(prev).add(model.id))
    setLocalUnbanned(prev => { const next = new Set(prev); next.delete(model.id); return next })
    onBrowseModelBanChange?.(model.id, true)
    setMessage(t('gallery.banned', { name: modelNameText(model.name, t) }))
    void window.api.banModel(model.id, model.name).then(() => onRefreshInventory?.()).catch(error => {
      setLocalBanned(prev => { const next = new Set(prev); next.delete(model.id); return next })
      onBrowseModelBanChange?.(model.id, false)
      setMessage(error instanceof Error ? error.message : String(error))
    })
  }, [onBrowseModelBanChange, onRefreshInventory, t])

  const banModel = async (model: WatchRuleTestModel) => {
    closeContextMenu()
    await requestBanScope({ modelId: model.id, modelName: model.name, versionId: model.versionId,
      versionName: model.versionName, baseModel: model.baseModel, sourceDomain: model.sourceDomain,
      knownVersions: ruleScopedModels.filter(row => row.id === model.id).map(row => ({
        id: row.versionId, name: row.versionName, baseModel: row.baseModel
      }))
    }, (scope, resolved) => {
      if (scope === 'model') executeBanModel(model)
      else if (resolved.versionId) executeExcludeVersion({ ...model, versionId: resolved.versionId })
    })
  }

  const banModelRef = useRef(banModel)
  banModelRef.current = banModel

  const banModelById = useStableCallback(
    (modelId: number, modelName: string, versionId?: number) => {
      const model =
        (versionId && versionId > 0
          ? displayModels.find((m) => m.id === modelId && m.versionId === versionId)
          : undefined) ??
        displayModels.find((m) => m.id === modelId) ??
        ruleScopedModels.find((m) => m.id === modelId)
      if (model) {
        void banModelRef.current(model)
        return
      }
      if (versionId && versionId > 0) {
        const record = (inventory ?? []).find(row => row.versionId === versionId)
        void banModelRef.current({ id: modelId, name: modelName, versionId, type: record?.modelType || 'LORA',
          baseModel: record?.baseModel || '', tags: record?.civitaiTags || [], inInventory: Boolean(record), isBanned: false })
        return
      }
      void banModelRef.current({ id: modelId, name: modelName, versionId: 0, type: 'LORA',
        baseModel: '', tags: [], inInventory: false, isBanned: false })
    }
  )

  const unbanModel = async (model: WatchRuleTestModel) => {
    if (!(model.versionId > 0)) return
    closeContextMenu()
    const siblings = displayModels
      .filter((m) => m.id === model.id && m.versionId > 0 && m.versionId !== model.versionId)
      .map((m) => ({
        versionId: m.versionId,
        modelName: m.name,
        versionName: m.versionName,
        baseModel: m.baseModel,
        author: m.creator,
        previewUrl: getPreviewSources(m)[0] ?? m.previewUrl,
        modelType: m.type,
        tags: m.tags
      }))

    // Optimistic: allow ONLY this version. Never mark siblings banned here.
    setLocalAllowedVersions((prev) => new Set(prev).add(model.versionId))
    setLocalBannedVersions((prev) => {
      const next = new Set(prev)
      next.delete(model.versionId)
      return next
    })
    setLocalBanned((prev) => {
      const next = new Set(prev)
      next.delete(model.id)
      return next
    })
    setLocalUnbanned((prev) => {
      const next = new Set(prev)
      next.delete(model.id)
      return next
    })
    onBrowseModelBanChange?.(model.id, false, { versionId: model.versionId })
    setMessage(t('gallery.unbanned', { name: modelNameText(model.name, t) }))
    try {
      if (typeof window.api.allowVersion !== 'function') {
        // Preload not restarted — fall back to whole-model unban so UI is not stuck Banned.
        await window.api.unbanModel(model.id)
        onBrowseModelBanChange?.(model.id, false)
      } else {
        const result = await window.api.allowVersion({
          modelId: model.id,
          versionId: model.versionId,
          siblings
        })
        onBrowseModelBanChange?.(model.id, false, { versionId: model.versionId })
        // Only after a legacy whole-model ban: siblings stay excluded.
        if (result.wasModelBanned) {
          const excluded =
            result.siblingExcludedIds?.length > 0
              ? result.siblingExcludedIds
              : siblings.map((s) => s.versionId)
          setLocalBannedVersions((prev) => {
            const next = new Set(prev)
            for (const id of excluded) next.add(id)
            return next
          })
          for (const id of excluded) {
            onBrowseModelBanChange?.(model.id, true, { versionId: id })
          }
        }
      }
      if (model.inInventory) await onRefreshInventory?.()
    } catch (err) {
      setLocalAllowedVersions((prev) => {
        const next = new Set(prev)
        next.delete(model.versionId)
        return next
      })
      setLocalBannedVersions((prev) => new Set(prev).add(model.versionId))
      onBrowseModelBanChange?.(model.id, true, { versionId: model.versionId })
      setMessage(err instanceof Error ? err.message : String(err))
    }
  }

  const unbanModelRef = useRef(unbanModel)
  unbanModelRef.current = unbanModel

  const unbanModelById = useStableCallback(
    (modelId: number, modelName: string, versionId?: number) => {
      const model =
        (versionId && versionId > 0
          ? displayModels.find((m) => m.id === modelId && m.versionId === versionId)
          : undefined) ??
        displayModels.find((m) => m.id === modelId) ??
        ruleScopedModels.find((m) => m.id === modelId)
      if (model) {
        void unbanModelRef.current(model)
        return
      }
      if (versionId && versionId > 0) {
        setLocalAllowedVersions((prev) => new Set(prev).add(versionId))
        setLocalBannedVersions((prev) => {
          const next = new Set(prev)
          next.delete(versionId)
          return next
        })
        onBrowseModelBanChange?.(modelId, false, { versionId })
        setMessage(t('gallery.unbanned', { name: modelNameText(modelName, t) || `#${modelId}` }))
        void window.api
          .allowVersion({ modelId, versionId })
          .then((result) => {
            if (!result.wasModelBanned) return
            const excluded = result.siblingExcludedIds ?? []
            if (!excluded.length) return
            setLocalBannedVersions((prev) => {
              const next = new Set(prev)
              for (const id of excluded) next.add(id)
              return next
            })
            for (const id of excluded) {
              onBrowseModelBanChange?.(modelId, true, { versionId: id })
            }
          })
          .catch((err) => {
            setLocalAllowedVersions((prev) => {
              const next = new Set(prev)
              next.delete(versionId)
              return next
            })
            onBrowseModelBanChange?.(modelId, true, { versionId })
            setMessage(err instanceof Error ? err.message : String(err))
          })
        return
      }
      setLocalBanned((prev) => {
        const next = new Set(prev)
        next.delete(modelId)
        return next
      })
      setLocalUnbanned((prev) => new Set(prev).add(modelId))
      onBrowseModelBanChange?.(modelId, false)
      setMessage(t('gallery.unbanned', { name: modelNameText(modelName, t) || `#${modelId}` }))
      void window.api.unbanModel(modelId).catch((err) => {
        setLocalUnbanned((prev) => {
          const next = new Set(prev)
          next.delete(modelId)
          return next
        })
        onBrowseModelBanChange?.(modelId, true)
        setMessage(err instanceof Error ? err.message : String(err))
      })
    }
  )

  const requestDeleteFromLibrary = useCallback((model: WatchRuleTestModel) => {
    closeContextMenu()
    requestForget({ modelId: model.id, versionId: model.versionId > 0 ? model.versionId : undefined,
      modelName: model.name, versionName: model.versionName })
  }, [closeContextMenu, requestForget])

  return (
    <div
      className={`search-browse search-browse-layout browse-results-panel${
        banMode ? ' is-ban-mode' : ''
      }`}
      onClickCapture={markUserAction}
      onKeyDownCapture={markUserKey}
    >
      <div className="search-browse-header">
        <div className="search-browse-header-main">
        <div className="search-browse-title">
          <PageToolbar
            search={{
              value: searchQuery,
              onChange: setSearchQuery,
              placeholder: t('browse.searchPlaceholder'),
              title: t('browse.searchTitle')
            }}
            afterSearch={
              idLookupStatus === 'loading' ? (
                <span className="muted browse-id-lookup-status">{t('browse.idLookupLoading')}</span>
              ) : idLookupStatus === 'miss' && idQuery ? (
                // The API hides some models whose page exists: offer the page, no Civitai call.
                // A pasted link opens its own page; a v: id is no model page, so no link.
                <span className="muted browse-id-lookup-status is-miss">
                  {t('browse.idLookupMiss')}
                  {idQuery.kind !== 'version' ? (
                    <button
                      type="button"
                      className="browse-id-lookup-open"
                      onClick={() =>
                        void window.api.openExternal(
                          idQuery.openUrl ?? getModelPageUrl(civitaiDomain === 'com' ? 'com' : 'red', idQuery.id)
                        )
                      }
                    >
                      {t('browse.idLookupOpenSite', { id: String(idQuery.id) })}
                    </button>
                  ) : null}
                </span>
              ) : idLookupStatus === 'error' && idQuery ? (
                // Civitai failed (429, network, server): says so, no link (the id may well exist).
                <span className="muted browse-id-lookup-status is-error">{t('browse.idLookupUnavailable')}</span>
              ) : null
            }
            filters={
              <>
                <label
                  className={`checkbox-field${!headerToggleAvailability.hideOwned ? ' is-unavailable' : ''}`}
                  title={
                    !headerToggleAvailability.hideOwned
                      ? t('common.filterToggleEmpty')
                      : t('browse.hideOwnedTitle')
                  }
                >
                  <input
                    type="checkbox"
                    checked={onlyMissing}
                    disabled={!headerToggleAvailability.hideOwned}
                    onChange={(e) => setOnlyMissing(e.target.checked)}
                  />
                  {t('browse.hideOwned')}
                </label>
                <label
                  className={`checkbox-field${!headerToggleAvailability.hideBanned ? ' is-unavailable' : ''}`}
                  title={
                    !headerToggleAvailability.hideBanned ? t('common.filterToggleEmpty') : undefined
                  }
                >
                  <input
                    type="checkbox"
                    checked={hideBanned}
                    disabled={!headerToggleAvailability.hideBanned}
                    onChange={(e) => setHideBanned(e.target.checked)}
                  />
                  {t('browse.hideExcluded')}
                </label>
                <label
                  className={`checkbox-field${!headerToggleAvailability.hideAwaiting ? ' is-unavailable' : ''}`}
                  title={
                    !headerToggleAvailability.hideAwaiting
                      ? t('common.filterToggleEmpty')
                      : t('browse.hideAwaitingTitle')
                  }
                >
                  <input
                    type="checkbox"
                    checked={hideAwaitingAccess}
                    disabled={!headerToggleAvailability.hideAwaiting}
                    onChange={(e) => setHideAwaitingAccess(e.target.checked)}
                  />
                  {t('browse.hideAwaitingAccess')}
                </label>
                <label
                  className={`checkbox-field${!headerToggleAvailability.showAwaitingConfirm ? ' is-unavailable' : ''}`}
                  title={
                    !headerToggleAvailability.showAwaitingConfirm
                      ? t('common.filterToggleEmpty')
                      : t('browse.showAwaitingConfirmTitle')
                  }
                >
                  <input
                    type="checkbox"
                    checked={showAwaitingConfirm}
                    disabled={!headerToggleAvailability.showAwaitingConfirm}
                    onChange={(e) => setShowAwaitingConfirm(e.target.checked)}
                  />
                  {t('browse.showAwaitingConfirm')}
                </label>
                <label
                  className={`checkbox-field${!headerToggleAvailability.showSkipped ? ' is-unavailable' : ''}`}
                  title={
                    !headerToggleAvailability.showSkipped
                      ? t('common.filterToggleEmpty')
                      : t('browse.showSkippedTitle')
                  }
                >
                  <input
                    type="checkbox"
                    checked={showSkipped}
                    disabled={!headerToggleAvailability.showSkipped}
                    onChange={(e) => setShowSkipped(e.target.checked)}
                  />
                  {t('browse.showSkipped')}
                </label>
                {hiddenTags.length > 0 && (
                  <label
                    className={`checkbox-field${!headerToggleAvailability.showBlocked ? ' is-unavailable' : ''}`}
                    title={
                      !headerToggleAvailability.showBlocked
                        ? t('common.filterToggleEmpty')
                        : t('browse.showBlockedTitle')
                    }
                  >
                    <input
                      type="checkbox"
                      checked={showBlockedModels}
                      disabled={!headerToggleAvailability.showBlocked}
                      onChange={(e) => setShowBlockedModels(e.target.checked)}
                    />
                    {t('browse.showBlocked')}
                  </label>
                )}
              </>
            }
            filterActions={
              onBanFunctionModeChange && (
                <button
                  type="button"
                  className={`btn-sm browse-ban-toggle ${banMode ? 'browse-ban-toggle-on' : 'browse-ban-toggle-off'}`}
                  onClick={toggleBanMode}
                  title={t('browse.banModeTitle')}
                  aria-pressed={banMode}
                >
                  {banMode ? t('browse.banModeOn') : t('browse.banModeOff')}
                </button>
              )
            }
            controls={
              <>
                <select
                  className={`browse-content-filter${ratingFilter !== 'all' ? ' filtered' : ''}`}
                  value={ratingFilter}
                  onChange={(e) => onRatingFilterChange(e.target.value as RatingFilter)}
                  title={t('browse.contentFilterTitle')}
                >
                  {RATING_FILTER_OPTIONS.map((opt) => (
                    <option
                      key={opt}
                      value={opt}
                      disabled={
                        opt !== 'all' && opt !== ratingFilter && browseRatingCounts[opt] === 0
                      }
                    >
                      {t(`gallery.ratingFilter.${opt}`)}
                      {opt !== 'all' ? ` (${browseRatingCounts[opt]})` : ''}
                    </option>
                  ))}
                </select>
                <select
                  className={`browse-content-filter browse-type-filter${modelTypeFilter ? ' filtered' : ''}`}
                  data-browse-type-filter=""
                  value={modelTypeFilter ?? ''}
                  onChange={(e) => setModelTypeFilter(e.target.value || null)}
                  title={t('browse.typeFilterTitle')}
                >
                  <option value="">{t('browse.typeFilterAll')}</option>
                  {modelTypeFilter &&
                    !browseTypeCounts.some(([label]) => label === modelTypeFilter) && (
                      <option value={modelTypeFilter}>{`${modelTypeFilter} (0)`}</option>
                    )}
                  {browseTypeCounts.map(([label, count]) => (
                    <option key={label} value={label}>
                      {`${label} (${count})`}
                    </option>
                  ))}
                </select>
              </>
            }
            sort={{
              label: t('listSort.label'),
              value: browseSort,
              options: BROWSE_SORT_OPTIONS.map((key) => ({
                value: key,
                label:
                  key === 'recent'
                    ? t('listSort.recentBrowse')
                    : key === 'folder'
                      ? t('listSort.folder')
                      : t(`listSort.${key}`)
              })),
              onChange: (value) => setBrowseSort(normalizeBrowseSort(value)),
              title: browseSort === 'recent' ? t('listSort.recentHintBrowse') : undefined,
              className: 'library-sort',
              ascending: sortAscending,
              onToggleDirection: () => setSortAscending((v) => !v),
              directionLabel: t('listSort.sortDirToggle'),
              directionClassName: 'library-sort-dir'
            }}
            controlsEnd={
              <div className="tags-popover-wrap" ref={tagsPopoverRef}>
                <div className="tags-popover-toggle-row">
                  <button
                    type="button"
                    className={`tags-popover-toggle ${tagsOpen ? 'active' : ''} ${tagFilter ? 'filtered' : ''}`}
                    onClick={() => setTagsOpen((o) => !o)}
                    title={t('browse.tagsToggleTitle')}
                  >
                    {tagFilter ? t('browse.tagsFilterActive', { tag: tagFilter }) : t('browse.tagsToggleShort')}
                    {showTagStats ? ` (${tagCatalog.length})` : ''}
                  </button>
                  {tagFilter && (
                    <button
                      type="button"
                      className="tags-filter-clear-btn"
                      onClick={() => {
                        setTagFilter(null)
                        setMessage(t('browse.tagFilterCleared'))
                      }}
                      title={t('browse.tagsClearFilter')}
                      aria-label={t('browse.tagsClearFilter')}
                    >
                      ×
                    </button>
                  )}
                </div>
                {tagsOpen && (
                  <div className="tags-popover">
                    {hiddenTags.length > 0 && onHiddenTagsChange && (
                      <div className="hidden-tags-panel hidden-tags-panel-top">
                        <p className="muted tags-popover-section-label">{t('browse.tagsBlockedSection')}</p>
                        <div className="hidden-tags-chips">
                          {hiddenTags.map((tag) => (
                            <button
                              key={tag}
                              type="button"
                              className="tag-chip hidden-tag-chip"
                              title={t('browse.tagUnblockTitle')}
                              onClick={() => void unhideTag(tag)}
                            >
                              {tag} ×
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    <div className="tags-popover-head">
                      <input
                        type="search"
                        className="tags-popover-search"
                        value={tagSearch}
                        onChange={(e) => setTagSearch(e.target.value)}
                        placeholder={t('browse.tagsSearch')}
                        autoFocus
                      />
                      <button
                        type="button"
                        className={`tags-popover-all ${tagFilter === null ? 'active' : ''}`}
                        onClick={() => {
                          setTagFilter(null)
                          setMessage(t('browse.tagFilterCleared'))
                        }}
                      >
                        {t('browse.tagsAll')}
                      </button>
                    </div>
                    <div className="tags-popover-hint">
                      <p className="muted tags-popover-hint-line">{t('browse.tagsHintLine1')}</p>
                      <p className="muted tags-popover-hint-line">{t('browse.tagsHintLine2')}</p>
                      <p className="muted tags-popover-hint-line">{t('browse.tagsHintLine3')}</p>
                      {tagDomainStats.unique > 0 && (
                        <p className="muted tags-popover-hint-line">
                          {t('browse.tagUniqueCount', { count: tagDomainStats.unique })}
                          {tagDomainStats.fromCom > 0 ? ` · .com ${tagDomainStats.fromCom}` : ''}
                          {tagDomainStats.fromRed > 0 ? (
                            <span className={civitaiDomain === 'red' ? 'tag-domain-priority' : ''}>
                              {' '}
                              · .red {tagDomainStats.fromRed}
                            </span>
                          ) : null}
                        </p>
                      )}
                    </div>
                    <div className="tags-popover-list">
                      {filteredTagCatalog.map((tag) => {
                        const paused = isTagPaused(tag.name)
                        const banned = isTagBanned(tag.name)
                        const skipped = paused || banned
                        const isFilterActive = tagFilter === tag.name
                        return (
                          <div
                            key={tag.name}
                            className={`sidebar-tag-row tags-popover-row ${skipped ? 'tag-row-skipped' : ''}`}
                          >
                            <button
                              type="button"
                              className={`sidebar-tag ${isFilterActive ? 'active' : ''}`}
                              disabled={skipped && !showBlockedModels}
                              title={
                                skipped && !showBlockedModels
                                  ? banned
                                    ? t('browse.bannedTagUnbanHint', { tag: tag.name })
                                    : t('browse.tagUnblockTitle')
                                  : isFilterActive
                                    ? t('browse.tagsClearFilter')
                                    : t('browse.tagNameFilterTitle')
                              }
                              onClick={() => {
                                if (skipped && !showBlockedModels) return
                                if (isFilterActive) {
                                  setTagFilter(null)
                                  setMessage(t('browse.tagFilterCleared'))
                                } else {
                                  setTagFilter(tag.name)
                                  setTagsOpen(false)
                                }
                              }}
                            >
                              <span className="tag-name">
                                {banned ? '⛔ ' : paused ? '⏸ ' : ''}
                                {tag.name}
                              </span>
                              <span className="tag-counts">
                                {tag.missing > 0 && !skipped && (
                                  <span className="badge-missing">{tag.missing}</span>
                                )}
                                <span className="muted">{tag.total}</span>
                                {((tag.fromCom ?? 0) > 0 || (tag.fromRed ?? 0) > 0) && (
                                  <span className="tag-domain-counts muted">
                                    {civitaiDomain !== 'red' && (tag.fromCom ?? 0) > 0 && (
                                      <span> ·c{tag.fromCom}</span>
                                    )}
                                    {(tag.fromRed ?? 0) > 0 && (
                                      <span
                                        className={
                                          civitaiDomain === 'red' || civitaiDomain === 'both'
                                            ? 'tag-domain-priority'
                                            : ''
                                        }
                                      >
                                        {' '}
                                        ·r{tag.fromRed}
                                      </span>
                                    )}
                                  </span>
                                )}
                              </span>
                            </button>
                            {onSearchWithTag && (
                              <button
                                type="button"
                                className="tag-action-btn"
                                title={t('browse.tagApiSearchTitle')}
                                disabled={searchingTag === tag.name}
                                onClick={() => {
                                  setTagsOpen(false)
                                  onSearchWithTag(tag.name)
                                }}
                              >
                                API
                              </button>
                            )}
                            <button
                              type="button"
                              className={`tag-action-btn ${routingTag === tag.name ? 'active-route' : ''}`}
                              title={
                                displayFolderForTag(tag.name, tagRules, loraFolder, checkpointFolder)
                                  ? t('browse.tagRouteTo', {
                                      folder: displayFolderForTag(tag.name, tagRules, loraFolder, checkpointFolder)!
                                    })
                                  : t('browse.tagRouteCreate')
                              }
                              onClick={() => void routeTagAsFolder(tag.name)}
                            >
                              📁
                            </button>
                            {onHiddenTagsChange && (
                              <button
                                type="button"
                                className={`tag-action-btn tag-hide-btn ${skipped ? 'active' : ''}`}
                                title={
                                  banned
                                    ? t('browse.bannedTagsHint')
                                    : skipped
                                      ? t('browse.tagUnblockTitle')
                                      : t('browse.tagBlockTitle')
                                }
                                onClick={() =>
                                  void (skipped ? unhideTag(tag.name) : hideTagFromBrowse(tag.name))
                                }
                              >
                                {skipped ? '↩' : '⏸'}
                              </button>
                            )}
                          </div>
                        )
                      })}
                      {!tagCatalog.length && (
                        <p className="muted tags-popover-empty">
                          {showTagStats
                            ? t('browse.tagEmptyCatalog')
                            : t('browse.tagStatsDisabled')}
                        </p>
                      )}
                      {tagCatalog.length > 0 && !filteredTagCatalog.length && (
                        <p className="muted tags-popover-empty">
                          {tagSearch
                            ? t('browse.tagEmptySearch', { query: tagSearch })
                            : t('browse.tagEmptySearchShort')}
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            }
          />
          {showBrowseStatsDebug && (
            <p className="muted browse-results-meta browse-results-meta-debug">
              {[
                downloadingCount > 0 ? (
                  <span key="dl">
                    {t('browse.stats.downloading')} <strong>{downloadingCount}</strong>
                  </span>
                ) : null,
                eligibleNotQueuedCount > 0 ? (
                  <span key="wait">
                    {t('browse.stats.waitingToSend')} <strong>{eligibleNotQueuedCount}</strong>
                  </span>
                ) : null,
                failedCount > 0 ? (
                  <span key="retry">
                    {t('browse.stats.retry')} <strong>{failedCount}</strong>
                  </span>
                ) : null
              ]
                .filter(Boolean)
                .map((node, i, arr) => (
                  <span key={i}>
                    {i > 0 ? ' · ' : null}
                    {node}
                  </span>
                ))}
            </p>
          )}
          {hasDomainStats && uiExtended && (
            <p className="muted browse-domain-stats ui-extended-only">
              {inventory.length > 0 && (
                <>
                  <span className="browse-domain-stats-label">{t('browse.stats.libraryShort')}</span>
                  {showDomain('com') && (
                    <span className={civitaiDomain === 'red' ? '' : 'browse-domain-com'}>
                      .com <strong>{libraryByDomain.com}</strong>
                    </span>
                  )}
                  {showDomain('com') && showDomain('red') && <span className="browse-domain-sep"> · </span>}
                  {showDomain('red') && (
                    <span
                      className={
                        civitaiDomain === 'red' ? 'browse-domain-red browse-domain-priority' : 'browse-domain-red'
                      }
                    >
                      .red <strong>{libraryByDomain.red}</strong>
                    </span>
                  )}
                  <span className="browse-domain-sep"> │ </span>
                </>
              )}
              <span className="browse-domain-stats-label">{t('browse.stats.browseShort')}</span>
              {showDomain('com') && (
                <span className={civitaiDomain === 'red' ? '' : 'browse-domain-com'}>
                  .com{' '}
                  <strong>
                    {browseByDomain.loadedCom}/{browseByDomain.ownedCom}
                  </strong>
                </span>
              )}
              {showDomain('com') && showDomain('red') && <span className="browse-domain-sep"> · </span>}
              {showDomain('red') && (
                <span
                  className={
                    civitaiDomain === 'red' ? 'browse-domain-red browse-domain-priority' : 'browse-domain-red'
                  }
                >
                  .red{' '}
                  <strong>
                    {browseByDomain.loadedRed}/{browseByDomain.ownedRed}
                  </strong>
                </span>
              )}
              {(queueByDomain.com > 0 || queueByDomain.red > 0) && (
                <>
                  <span className="browse-domain-sep"> │ </span>
                  <span className="browse-domain-stats-label">{t('browse.stats.queueShort')}</span>
                  {queueByDomain.com > 0 && (
                    <span>
                      .com <strong>{queueByDomain.com}</strong>
                    </span>
                  )}
                  {queueByDomain.com > 0 && queueByDomain.red > 0 && (
                    <span className="browse-domain-sep"> · </span>
                  )}
                  {queueByDomain.red > 0 && (
                    <span className="browse-domain-red">
                      .red <strong>{queueByDomain.red}</strong>
                    </span>
                  )}
                </>
              )}
              <span className="browse-domain-stats-hint muted"> ({t('browse.stats.domainLoadedOwned')})</span>
            </p>
          )}
          <p className="browse-legend muted ui-extended-only">
            {t('browse.legendOwned')} · {t('browse.legendNew')} · {t('browse.legendBlocked')} ·{' '}
            {t('browse.legendAwaiting')} · {t('browse.legendAutoQueued')} ·{' '}
            {t('browse.legendDl')}
            {' '}
            · <span className="legend-rating-sfw">SFW</span> /{' '}
            <span className="legend-rating-mature">NSFW</span> {t('browse.legendNsfwBadge')}
          </p>
        </div>
        {showQueueAll ? (
          <div className="search-browse-actions row browse-results-actions-row">
            <button
              type="button"
              className="primary queue-all-btn"
              onClick={() => void onQueueAll?.()}
              disabled={queueAllLoading}
              title={t('browse.queueAllTitle')}
            >
              {queueAllLoading ? t('browse.crawling') : t('browse.queueAll')}
            </button>
          </div>
        ) : null}
        </div>
      </div>

      {catalogBreakdown.total > 0 && (
      <div className="browse-download-progress">
        <div
          className="browse-download-progress-bar-wrap"
          ref={pauseOffscreen}
          title={t('browse.barTooltip', {
            total: catalogBreakdown.total,
            owned: catalogBreakdown.owned,
            yield: sessionYieldCount,
            awaiting: catalogBreakdown.awaiting,
            awaitingConfirm: catalogBreakdown.awaitingConfirm,
            skipTag: catalogBreakdown.skipTag,
            excluded: catalogBreakdown.excluded
          })}
        >
            {catalogBreakdown.ownedPct > 0 && (
              <div
                className="browse-download-progress-seg browse-download-progress-seg-owned"
                style={barStyles[0]}
                title={t('browse.barSegOwned', { count: catalogBreakdown.owned })}
              />
            )}
            {sessionYieldCount > 0 && catalogBreakdown.total > 0 && (
              <div
                className="browse-download-progress-seg browse-download-progress-seg-missing"
                style={barStyles[1]}
                title={t('browse.barSegYield', { count: sessionYieldCount })}
              />
            )}
            {catalogBreakdown.awaitingConfirmPct > 0 && (
              <div
                className="browse-download-progress-seg browse-download-progress-seg-awaiting-confirm"
                style={barStyles[2]}
                title={t('browse.barSegAwaitingConfirm', {
                  count: catalogBreakdown.awaitingConfirm
                })}
              />
            )}
            {catalogBreakdown.awaitingPct > 0 && (
              <div
                className="browse-download-progress-seg browse-download-progress-seg-awaiting"
                style={barStyles[3]}
                title={t('browse.barSegAwaiting', { count: catalogBreakdown.awaiting })}
              />
            )}
            {catalogBreakdown.skipTagPct > 0 && (
              <div
                className="browse-download-progress-seg browse-download-progress-seg-skiptag"
                style={barStyles[4]}
                title={t('browse.barSegSkipTag', { count: catalogBreakdown.skipTag })}
              />
            )}
            {catalogBreakdown.excludedPct > 0 && (
              <div
                className="browse-download-progress-seg browse-download-progress-seg-excluded"
                style={barStyles[5]}
                title={t('browse.barSegExcluded', { count: catalogBreakdown.excluded })}
              />
            )}
          </div>
          <div className="browse-download-progress-legend muted">
            <span className="browse-progress-legend-item" title={t('browse.barLegendLoadedHint')}>
              <span className="browse-progress-dot browse-progress-dot-loaded" aria-hidden />
              {t('browse.barLegendLoaded')}{' '}
              <strong className="browse-progress-legend-count">{catalogBreakdown.total}</strong>
            </span>
            <span className="browse-progress-legend-item">
              <span className="browse-progress-dot browse-progress-dot-owned" aria-hidden />
              {t('browse.barLegendOwned')}{' '}
              <strong className="browse-progress-legend-count">{catalogBreakdown.owned}</strong>
            </span>
            <span className="browse-progress-legend-item" title={t('browse.barLegendYieldHint')}>
              <span className="browse-progress-dot browse-progress-dot-missing" aria-hidden />
              {t('browse.barLegendYield')}{' '}
              <strong className="browse-progress-legend-count">{sessionYieldCount}</strong>
            </span>
            {catalogBreakdown.awaitingConfirm > 0 && (
              <span
                className="browse-progress-legend-item"
                title={t('browse.barLegendAwaitingConfirmHint')}
              >
                <span
                  className="browse-progress-dot browse-progress-dot-awaiting-confirm"
                  aria-hidden
                />
                {t('browse.barLegendAwaitingConfirm')}{' '}
                <strong className="browse-progress-legend-count">
                  {catalogBreakdown.awaitingConfirm}
                </strong>
              </span>
            )}
            {catalogBreakdown.awaiting > 0 && (
              <span className="browse-progress-legend-item" title={t('browse.barLegendAwaitingHint')}>
                <span className="browse-progress-dot browse-progress-dot-awaiting" aria-hidden />
                {t('browse.barLegendAwaiting')}{' '}
                <strong className="browse-progress-legend-count">{catalogBreakdown.awaiting}</strong>
              </span>
            )}
            {catalogBreakdown.skipTag > 0 && (
              <span className="browse-progress-legend-item">
                <span className="browse-progress-dot browse-progress-dot-skiptag" aria-hidden />
                {t('browse.barLegendSkipTag')}{' '}
                <strong className="browse-progress-legend-count">{catalogBreakdown.skipTag}</strong>
              </span>
            )}
            {catalogBreakdown.excluded > 0 && (
              <span className="browse-progress-legend-item">
                <span className="browse-progress-dot browse-progress-dot-excluded" aria-hidden />
                {t('browse.barLegendBanned')}{' '}
                <strong className="browse-progress-legend-count">{catalogBreakdown.excluded}</strong>
              </span>
            )}
          </div>
        </div>
      )}

      <div className="search-browse-body">
        <div className="gallery-main search-browse-main">
          {galleryIdleEmpty && (
            <div className="browse-gallery-loading browse-gallery-idle" role="status">
              <strong>{t('browse.results')}</strong>
              <p className="muted">
                {nightMode
                  ? t('browse.galleryAwaitingDetailActive')
                  : t('browse.emptyNoResults')}
              </p>
              {(emptyPeekRuleLines.length > 0 || sessionYieldCount > 0) && (
                <ul className="browse-empty-session-stats">
                  {emptyPeekRuleLines.length > 0 && (
                    <li>
                      {t('browse.emptyPeekLine', {
                        rules: emptyPeekRuleLines
                          .map((r) => t('browse.emptyPeekRule', { name: r.name, count: r.peeks }))
                          .join(' · ')
                      })}
                    </li>
                  )}
                  <li>{t('browse.emptyYieldLine', { count: sessionYieldCount })}</li>
                </ul>
              )}
            </div>
          )}
          {queueAllNotice && <p className="muted">{queueAllNotice}</p>}
          {loadMoreError && <p className="load-more-error">{loadMoreError}</p>}

          <div ref={resultsTopRef} className="results-page-anchor" aria-hidden />

          <div ref={liveResultsRef}>
          <BrowseModelGrid
            units={gridUnits}
            searchQuery={deferredSearchQuery}
            browseSettledDimPercent={browseSettledDimPercent}
            awaitingAccessVersionIds={awaitingAccessVersionIds}
            waitAccessVersionIds={waitAccessVersionIds}
            deferredKeyKindByVersion={deferredKeyKindByVersion}
            queueItemFor={queueItemFor}
            queuePaused={queuePaused}
            queuingId={queuingId}
            routingTag={routingTag}
            routingOverrides={routingOverrides}
            tagRules={tagRules}
            loraFolder={loraFolder}
            checkpointFolder={checkpointFolder}
            hiddenTags={hiddenTags}
            bannedTags={bannedTags}
            tagPolicyOptions={tagPolicyOptions}
            banFunctionMode={banMode}
            onTagClick={onCardTagClick}
            onEnqueue={onCardEnqueue}
            onEnqueuePair={onCardEnqueuePair}
            onJumpToGallery={onJumpToGallery}
            onViewDetails={onCardViewDetails}
            onBanModel={banModelById}
            onUnbanModel={unbanModelById}
            onContextMenu={onCardContextMenu}
            showOwned={!onlyMissing}
            browseVideoPreviews={browseVideoPreviews}
            videoDbOverrides={videoDbOverrides}
            resolvePreviewUrls={resolvePreviewUrls}
            onPreviewBroken={markPreviewBroken}
            unavailablePreviewIds={unavailablePreviewIds}
            previewViewportIds={previewViewportIds}
            isAwaitingConfirmModel={isAwaitingConfirmModel}
            isSkippedPendingModel={isSkippedPendingModel}
            ownedModelIds={ownedModelIds}
          />
          </div>

          {!gridUnits.length && showEmptyHint && (
            <div className={`browse-empty-hint${resultsUpdating ? ' browse-empty-hint-updating' : ''}`}>
              {ruleScopedModels.length > 0 ? (
                <>
                  <strong>{t('browse.noModelsMatchFiltersTitle')}</strong>
                  <ul>
                    {hiddenByBlockedInView > 0 && (
                      <li>
                        {t('browse.hiddenByBlockedTags', {
                          count: hiddenByBlockedInView,
                          tags: hiddenTags.join(', ')
                        })}
                      </li>
                    )}
                    {filterBreakdown.content > 0 && (
                      <li>
                        {helpInline(t('browse.hiddenByContentFilter', {
                          count: filterBreakdown.content,
                          filter: ratingFilter.toUpperCase()
                        }))}
                      </li>
                    )}
                    {modelTypeFilter && filterBreakdown.type > 0 && (
                      <li>
                        {t('browse.hiddenByTypeFilter', {
                          count: filterBreakdown.type,
                          type: modelTypeFilter
                        })}
                      </li>
                    )}
                    {filterBreakdown.owned > 0 && onlyMissing && (
                      <li>{helpInline(t('browse.hiddenByHideOwned', { count: filterBreakdown.owned }))}</li>
                    )}
                    {tagFilter && filterBreakdown.tag > 0 && (
                      <li>{helpInline(t('browse.tagFilterActive', { tag: tagFilter }))}</li>
                    )}
                    {tagFilter &&
                      !showBlockedModels &&
                      hiddenTags.some((t) => t.toLowerCase() === tagFilter.toLowerCase()) && (
                        <li>{t('browse.tagFilterBlockedConflict')}</li>
                      )}
                    {emptyPeekRuleLines.length > 0 && (
                      <li>
                        {t('browse.emptyPeekLine', {
                          rules: emptyPeekRuleLines
                            .map((r) => t('browse.emptyPeekRule', { name: r.name, count: r.peeks }))
                            .join(' · ')
                        })}
                      </li>
                    )}
                    <li>{t('browse.emptyYieldLine', { count: sessionYieldCount })}</li>
                  </ul>
                  <p className="muted">
                    {t('browse.emptyLoadedSummary', {
                      count: galleryModelCount,
                      hidden: filteredOutByRuleCount > 0 ? t('browse.emptyHiddenByRule', { count: filteredOutByRuleCount }) : '',
                      queued: waitingCount,
                      downloading: downloadingCount
                    })}
                  </p>
                </>
              ) : crawlPageMeta?.catalogComplete ? (
                <>
                  <strong>{t('browse.catalogCompleteEmptyTitle')}</strong>
                  <p className="muted">
                    {(crawlProgress?.apiModelsOnPage ?? 0) > 0
                      ? t('browse.catalogCompleteFiltered', {
                          api: crawlProgress?.apiModelsOnPage ?? 0
                        })
                      : t('browse.catalogCompleteNoResults')}
                  </p>
                  {emptyPeekRuleLines.length > 0 && (
                    <ul>
                      <li>
                        {t('browse.emptyPeekLine', {
                          rules: emptyPeekRuleLines
                            .map((r) => t('browse.emptyPeekRule', { name: r.name, count: r.peeks }))
                            .join(' · ')
                        })}
                      </li>
                      <li>{t('browse.emptyYieldLine', { count: sessionYieldCount })}</li>
                    </ul>
                  )}
                </>
              ) : (
                <p className="muted">{t('browse.noModelsOnPageYet')}</p>
              )}
            </div>
          )}

          <ResultsPager
            mode={resultsDisplayMode}
            page={resultsWindow.page}
            totalPages={resultsWindow.totalPages}
            totalItems={resultsWindow.totalItems}
            pageSize={resultsPageSize}
            shownCount={gridUnits.length}
            hasMoreLazy={resultsWindow.hasMoreLazy}
            canLoadMoreApi={effectiveCanLoadMore}
            loadingMoreApi={loadingMore}
            onPrev={resultsWindow.prevPage}
            onNext={resultsWindow.nextPage}
            onExpandLazy={resultsWindow.expandLazy}
            onLoadMoreApi={() => void onLoadMore()}
            autoAdvanceHint={autoAdvanceHint}
          />

          {resultsDisplayMode !== 'pages' && resultsWindow.hasMoreLazy && (
            <div ref={gridSentinelRef} className="browse-load-sentinel">
              {t('browse.showingGridCount', {
                shown: gridUnits.length,
                total: displayModels.length
              })}
            </div>
          )}

          {showLoadMoreSentinel && (
            <div
              ref={effectiveCanLoadMore ? loadMoreSentinelRef : undefined}
              className="browse-load-sentinel browse-load-sentinel-hidden"
              aria-hidden
            />
          )}

          {effectiveCanLoadMore && displayModels.length > 0 && (
            <div className="browse-pagination-footer">
              <p className="muted browse-pagination-text">
                {t('browse.loadedModelsCount', { count: loadedLabel })}
                {result.totalPages != null && result.totalPages > 1
                  ? t('browse.pageOf', { current: result.currentPage, total: result.totalPages })
                  : ''}
              </p>
              <button
                type="button"
                className="primary browse-load-more-btn"
                onClick={() => void onLoadMore()}
                disabled={loadingMore}
              >
                {`${t('browse.loadMore', { label: loadedLabel })} →`}
              </button>
            </div>
          )}
        </div>
      </div>

      <BrowseCardContextMenu
        ref={browseContextMenuRef}
        queuePaused={queuePaused}
        tagRules={tagRules}
        tagsInResults={result.tagsInResults}
        hiddenTags={hiddenTags}
        onHiddenTagsChange={onHiddenTagsChange}
        queueItemFor={queueItemFor}
        isBanned={isBanned}
        onViewDetails={openDetail}
        onEnqueue={(model) => void enqueueModel(model)}
        onDownloadNow={(model) => void downloadNowModel(model)}
        onBan={(model, scope) => scope === 'model' ? executeBanModel(model) : executeExcludeVersion(model)}
        onDefaultBan={(model) => void banModel(model)}
        onUnban={(model) => void unbanModel(model)}
        onDeleteFromLibrary={requestDeleteFromLibrary}
        onAssignTag={assignModelToTag}
        onHideTag={(tag) => void hideTagFromBrowse(tag)}
        onJumpToGallery={onJumpToGallery}
        t={t}
      />

      {deferredCount > 0 && (
        <p className="browse-deferred-notice muted ui-extended-only">
          {helpInline(t('browse.deferredNotice', { count: deferredCount }))}
        </p>
      )}
      {appStatus === 'scanning' &&
        waitingCount === 0 &&
        downloadingCount === 0 &&
        result.crawlSource &&
        missingCount > 0 &&
        !crawlPageMeta?.catalogComplete && (
          <p className="browse-crawl-idle-notice muted ui-extended-only">
            {helpInline(t('browse.crawlIdleQueueing'))}
          </p>
        )}
      {appStatus === 'scanning' &&
        waitingCount === 0 &&
        downloadingCount === 0 &&
        result.crawlSource &&
        crawlPageMeta?.catalogComplete &&
        missingCount > 0 && (
          <p className="browse-crawl-idle-notice muted ui-extended-only">
            {notQueuedMissingCount > 0
              ? helpInline(
                  blockedBySkipTagCount > 0
                    ? t('browse.crawlIdleNotQueuedBlocked', { count: eligibleNotQueuedCount, blocked: blockedBySkipTagCount })
                    : t('browse.crawlIdleNotQueued', { count: eligibleNotQueuedCount })
                )
              : helpInline(t('browse.crawlIdleCatalogDone', { count: missingCount }))}
          </p>
        )}
      {banConfirmation}
      {forgetConfirmation}
    </div>
  )
}

/** A rules tab render that changes nothing Browse shows (crawl detail text, counters) does not render it. */
export const SearchBrowsePanel = memo(SearchBrowsePanelView, browsePanelPropsEqual)

/** Isolated from SearchBrowsePanel context-menu state — opening a menu must not remap the gallery. */
const BrowseModelGrid = memo(function BrowseModelGrid({
  units,
  searchQuery,
  browseSettledDimPercent,
  awaitingAccessVersionIds,
  waitAccessVersionIds,
  deferredKeyKindByVersion,
  queueItemFor,
  queuePaused,
  queuingId,
  routingTag,
  routingOverrides = {},
  tagRules,
  loraFolder,
  checkpointFolder,
  hiddenTags,
  bannedTags = [],
  tagPolicyOptions,
  banFunctionMode,
  onTagClick,
  onEnqueue,
  onEnqueuePair,
  onJumpToGallery,
  onViewDetails,
  onBanModel,
  onUnbanModel,
  onContextMenu,
  showOwned,
  browseVideoPreviews = false,
  videoDbOverrides = {},
  resolvePreviewUrls,
  onPreviewBroken,
  unavailablePreviewIds,
  previewViewportIds,
  isAwaitingConfirmModel,
  isSkippedPendingModel,
  ownedModelIds
}: {
  units: QualityTierGridUnit<WatchRuleTestModel>[]
  searchQuery: string
  browseSettledDimPercent: number
  awaitingAccessVersionIds: Set<number>
  waitAccessVersionIds: Set<number>
  deferredKeyKindByVersion?: ReadonlyMap<number, DeferredFailureKind>
  queueItemFor: (model: WatchRuleTestModel) => DownloadQueueItem | undefined
  queuePaused: boolean
  queuingId: number | null
  routingTag: string
  routingOverrides?: Record<number, string>
  tagRules: TagFolderRule[]
  loraFolder: string
  checkpointFolder: string
  hiddenTags: string[]
  bannedTags?: string[]
  tagPolicyOptions?: TagPolicyOptions
  banFunctionMode: boolean
  onTagClick: (tag: string) => void
  onEnqueue: (model: WatchRuleTestModel) => void
  onEnqueuePair: (high: WatchRuleTestModel, low: WatchRuleTestModel) => void
  onJumpToGallery?: (modelId: number, modelName?: string) => void
  onViewDetails?: (model: WatchRuleTestModel) => void
  onBanModel?: (modelId: number, modelName: string, versionId?: number) => void
  onUnbanModel?: (modelId: number, modelName: string, versionId?: number) => void
  onContextMenu: (e: MouseEvent, model: WatchRuleTestModel) => void
  showOwned: boolean
  browseVideoPreviews?: boolean
  videoDbOverrides?: Record<number, ModelCardPreviewOverride>
  resolvePreviewUrls: (model: WatchRuleTestModel) => string[]
  onPreviewBroken: (versionId: number) => void
  unavailablePreviewIds: ReadonlySet<number>
  previewViewportIds: ReadonlySet<number>
  isAwaitingConfirmModel?: (model: WatchRuleTestModel) => boolean
  isSkippedPendingModel?: (model: WatchRuleTestModel) => boolean
  ownedModelIds?: Set<number>
}) {
  const searchActive = searchQuery.trim().length > 0
  // One Tab stop for the card grid (roving, as the other list pages).
  const gridRef = useRef<HTMLDivElement>(null)
  useCardRoving(gridRef)
  return (
    <div ref={gridRef} className={`gallery-grid compact${showOwned ? ' browse-show-owned' : ''}`}>
      {units.map((unit) => {
        if (unit.kind === 'pair') {
          return (
            <BrowseQualityPairCard
              key={`pair:${unit.key}`}
              cardFocus="roving"
              high={unit.high}
              low={unit.low}
              searchQuery={searchQuery}
              queueItemFor={queueItemFor}
              queuePaused={queuePaused}
              queuing={queuingId === unit.high.versionId || queuingId === unit.low.versionId}
              routingTag={routingTag}
              tagRules={tagRules}
              loraFolder={loraFolder}
              checkpointFolder={checkpointFolder}
              onEnqueuePair={onEnqueuePair}
              onViewDetails={onViewDetails}
              onContextMenu={onContextMenu}
              browseVideoPreviews={browseVideoPreviews}
              resolvePreviewUrls={resolvePreviewUrls}
              onPreviewBroken={onPreviewBroken}
              unavailablePreviewIds={unavailablePreviewIds}
              previewViewportIds={previewViewportIds}
            />
          )
        }

        const m = unit.item
        const matchesSearch = searchActive && modelMatchesBrowseSearch(m, searchQuery)
        const settled = isBrowseSettledModel(m, awaitingAccessVersionIds)
        const dimOpacity =
          browseSettledDimPercent > 0 && settled && !matchesSearch
            ? 1 - browseSettledDimPercent / 100
            : undefined
        const awaitingAccess = isBrowseAwaitingAccess(m, awaitingAccessVersionIds)
        const awaitingConfirm = Boolean(isAwaitingConfirmModel?.(m))
        const updateSkipped = Boolean(isSkippedPendingModel?.(m))
        const packExtraFile =
          Boolean(m.packSibling) &&
          !m.inInventory &&
          !awaitingConfirm &&
          !updateSkipped &&
          Boolean(ownedModelIds?.has(m.id))
        return (
          <BrowseModelCard
            key={browseModelDedupeKey(m)}
            cardFocus="roving"
            model={m}
            showRating
            settledDimOpacity={dimOpacity}
            queueItem={queueItemFor(m)}
            queuePaused={queuePaused}
            awaitingAccess={awaitingAccess}
            awaitingConfirm={awaitingConfirm}
            updateSkipped={updateSkipped}
            packExtraFile={packExtraFile}
            waitAccessVersionIds={waitAccessVersionIds}
            deferredKeyKind={deferredKeyKindByVersion?.get(m.versionId)}
            queuing={queuingId === m.versionId}
            routingTag={routingTag}
            lockedRoutingTag={
              (m.versionId > 0 ? routingOverrides[m.versionId] : undefined)?.trim() || undefined
            }
            tagRules={tagRules}
            loraFolder={loraFolder}
            checkpointFolder={checkpointFolder}
            tagSkipBlocked={modelHasPolicyTag(m.tags, hiddenTags, bannedTags, tagPolicyOptions)}
            blockedTags={bannedTags}
            pausedTags={hiddenTags}
            onTagClick={onTagClick}
            onEnqueue={onEnqueue}
            onJumpToGallery={onJumpToGallery}
            onViewDetails={onViewDetails}
            banFunctionMode={banFunctionMode}
            onBanModel={onBanModel}
            onUnbanModel={onUnbanModel}
            onContextMenu={onContextMenu}
            browseVideoPreviews={browseVideoPreviews}
            videoDbOverride={videoDbOverrides[m.versionId]}
            previewUrls={resolvePreviewUrls(m)}
            previewUnavailable={unavailablePreviewIds.has(m.versionId)}
            loadPreview={m.versionId <= 0 || previewViewportIds.has(m.versionId)}
            onPreviewBroken={onPreviewBroken}
          />
        )
      })}
    </div>
  )
})
