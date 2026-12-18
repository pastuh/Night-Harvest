import { useForgetModel, useOnModelForgotten } from '../hooks/useForgetModel'
import { matchesSelection } from '../../../shared/model-actions'
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import type { IncompleteModel, InventoryRecord } from '../../../shared/types'
import { formatWaitDuration } from '../../../shared/utils'
import {
  aggregateBaseModelOptions,
  baseModelLabel,
  baseModelsMatch
} from '../../../shared/base-model-label'
import { describeNsfwRatingForCard } from '../../../shared/nsfw-rating'
import { idMatchesListSearch, textMatchesListSearch } from '../../../shared/list-search'
import {
  countModelsByRatingFilter,
  matchesRatingFilter,
  RATING_FILTER_OPTIONS,
  type RatingFilter
} from '../../../shared/rating-filter'
import { useI18n, type TranslateFn } from '../i18n/context'
import { ipcErrorText } from '../utils/ipc-error'
import { modelNameText, modelTypeGroup } from '../utils/civitai-labels'
import { incompleteReasonText } from '../utils/main-reason'
import { StatusModelCard } from './StatusModelCard'
import { ModelCardInfo } from './ModelCardInfo'
import { BanMenuRow } from './BanMenuRow'
import { useBanScope } from '../hooks/useBanScope'
import { useBusyIds } from '../hooks/useBusyIds'
import type { ModelDetailTarget } from './ModelDetailModal'
import { modelCardPreviewTrackKey, useModelCardPreviewOverrides } from '../hooks/useModelCardPreviewOverrides'
import { usePreviewViewportPriority } from '../hooks/usePreviewViewportPriority'
import {
  resolveModelCardThumb,
  videoPreviewAvailabilityFor,
  type ModelCardPreviewSource
} from '../utils/model-card-preview'
import { ContextMenuPortal, contextMenuButtonProps } from '../utils/context-menu'
import { CardGridSkeleton } from './ui/CardGridSkeleton'
import { EmptyState } from './ui/EmptyState'
import { RatingBadge } from './card/RatingBadge'
import { CardBanButton, CardDetailButton, CardWebButton } from './card/CardTitleActions'
import { usePageView } from '../hooks/usePageView'
import { useCardContextMenu } from '../hooks/useCardContextMenu'
import { resetPageView } from '../utils/page-view-store'
import { PageToolbar } from './page/PageToolbar'
import { useCardRoving } from './card/useCardRoving'
import type { IncompleteSideFilter } from '../view-prefs'

type IncompleteHoldKind = 'queued' | 'banned'
type IncompleteHold = { item: IncompleteModel; kind: IncompleteHoldKind; banScope?: 'version' | 'model' }

interface Props {
  items: IncompleteModel[]
  /** The first read of this list after startup has not answered yet (skeleton instead of an empty list). */
  listLoading?: boolean
  bannedModelIds?: ReadonlySet<number>
  bannedVersionIds?: ReadonlySet<number>
  onBrowseModelUnbanned?: (modelId: number, versionId?: number) => void
  inventory?: InventoryRecord[]
  onRefresh: () => Promise<void>
  onQueueRefresh?: () => Promise<void>
  /** Apply a fresh Incomplete list from Recheck / download IPC (avoids waiting on emit). */
  onItemsReplace?: (items: IncompleteModel[]) => void
  isActive?: boolean
  /** Preserve filters: on = the view comes back from the page view store; off = the page opens with its defaults. */
  preserveView?: boolean
  onBrowseModelBanned?: (
    modelId: number,
    stub: {
      name: string
      versionId?: number
      type?: string
      baseModel?: string
      creator?: string
      previewUrl?: string
      pageUrl?: string
      tags?: string[]
    }
  ) => void
  banFunctionMode?: boolean
  onBanFunctionModeChange?: (enabled: boolean) => void
  onOpenModelDetail?: (target: ModelDetailTarget) => void
  browseVideoPreviews?: boolean
  /** Owned by App — survives leaving Incomplete. */
  recheckBusy?: boolean
  recheckCheckingModelId?: number | null
  onRecheck?: () => void
}

/** Sidebar type group of rows without a model type: the filter value; the label is `incompleteTab.modelTypeUnknown`. */
const UNKNOWN_MODEL_TYPE = 'Unknown'

function resolveIncompleteNsfw(
  item: IncompleteModel,
  browseCards: Record<number, import('../../../shared/types').WatchRuleTestModel>,
  ownedByModel: Map<number, InventoryRecord>
): { nsfw?: boolean; nsfwLevel?: number } {
  const vid = item.resolvedVersionId
  const card = vid && vid > 0 ? browseCards[vid] : undefined
  const owned = ownedByModel.get(item.modelId)
  return {
    nsfw: item.nsfw ?? card?.nsfw ?? owned?.isNsfw,
    nsfwLevel: item.nsfwLevel ?? card?.nsfwLevel ?? owned?.nsfwLevel
  }
}

/** Token search as on Missing - "fox lora" matches "Fox v2" + "LORA". `q` is trimmed, lower case. */
function incompleteMatchesSearch(item: IncompleteModel, q: string, t: TranslateFn): boolean {
  if (!q) return true
  if (idMatchesListSearch(q, item.modelId, item.resolvedVersionId || null)) return true
  const haystack = [
    item.modelName,
    modelNameText(item.modelName, t),
    item.resolvedVersionName ?? '',
    item.author ?? '',
    item.baseModel ?? '',
    item.modelType ?? '',
    ...(item.tags ?? [])
  ]
    .join(' ')
    .toLowerCase()
  return textMatchesListSearch(haystack, q)
}

export function IncompleteTab({
  items,
  listLoading = false,
  bannedModelIds,
  bannedVersionIds,
  onBrowseModelUnbanned,
  inventory = [],
  onRefresh,
  onQueueRefresh,
  onItemsReplace,
  isActive = false,
  preserveView = false,
  onBrowseModelBanned,
  banFunctionMode = false,
  onBanFunctionModeChange,
  onOpenModelDetail,
  browseVideoPreviews = false,
  recheckBusy = false,
  recheckCheckingModelId = null,
  onRecheck
}: Props) {
  const { t, locale } = useI18n()
  const { requestForget, confirmation: forgetConfirmation } = useForgetModel()
  useOnModelForgotten(selection => {
    setHiddenModelIds(prev => { const next = new Set(prev); next.delete(selection.modelId); return next })
    setTemporaryByModelId(prev => new Map([...prev].filter(([, held]) =>
      !matchesSelection(selection, held.item.modelId, held.item.resolvedVersionId))))
  })
  const { isBusy, begin: beginBusy, end: endBusy } = useBusyIds()
  const [pasteModelId, setPasteModelId] = useState<number | null>(null)
  const [pastedUrl, setPastedUrl] = useState('')
  const [cardError, setCardError] = useState<Record<number, string>>({})
  const { requestBan: requestBanScope, confirmation: banConfirmation } = useBanScope()
  const [banMode, setBanMode] = useState(Boolean(banFunctionMode))
  const { menu: contextMenu, setMenu: setContextMenu, menuRef: contextMenuRef, open: openCardMenu } =
    useCardContextMenu<{ item: IncompleteModel }>({ stopPropagation: true })
  const openContextMenu = useCallback((e: MouseEvent, item: IncompleteModel) => openCardMenu(e, { item }), [openCardMenu])
  const previewGridRef = useRef<HTMLDivElement>(null)
  const [hiddenModelIds, setHiddenModelIds] = useState<Set<number>>(() => new Set())
  /** Download/Ban holds — dimmed in place until leaving Incomplete. */
  const [temporaryByModelId, setTemporaryByModelId] = useState<Map<number, IncompleteHold>>(
    () => new Map()
  )
  // As on Early access, the view lives in the page view store entry `incomplete`.
  // Preserve filters off: the page opens with its defaults (reset before the first read and at unmount; nobody follows
  // the entry then: App only while Preserve filters is on). The page keeps its view in local state (read once here) and
  // reports it with `set`, so a change renders this page once.
  const preserveViewRef = useRef(preserveView)
  preserveViewRef.current = preserveView
  useState(() => {
    if (!preserveView) resetPageView('incomplete')
  })
  const view = usePageView('incomplete', { live: false })
  const stored = view.prefs
  const [sidebarExpanded, setSidebarExpanded] = useState(stored.sidebarExpanded)
  const [modelTypeFilter, setModelTypeFilter] = useState<string | null>(stored.modelTypeFilter)
  const [baseModelFilter, setBaseModelFilter] = useState<string | null>(stored.baseModelFilter)
  const [ratingFilter, setRatingFilter] = useState<RatingFilter>(stored.ratingFilter)
  const [sideFilter, setSideFilter] = useState<IncompleteSideFilter>(stored.sideFilter)
  const [search, setSearch] = useState(stored.search)
  // The field shows `search` at once; the list, its empty-state wording and the preview priority follow the deferred
  // copy. While the copy lags (`typingAhead`) the card list of the last COMMITTED render is reused if nothing else it
  // reads changed (`listNode`), so a keystroke paints without re-rendering every card. A render stages its list in
  // `pendingListRef`; only its commit (layout effect) makes it the cache, so a deferred render that a keystroke
  // interrupts and throws away never becomes the cache.
  const deferredSearch = useDeferredValue(search)
  const typingAhead = search !== deferredSearch
  const listCacheRef = useRef<{ deps: readonly unknown[]; node: ReactNode } | null>(null)
  const pendingListRef = useRef<{ deps: readonly unknown[]; node: ReactNode } | null>(null)
  pendingListRef.current = null
  useLayoutEffect(() => {
    if (!pendingListRef.current) return
    listCacheRef.current = pendingListRef.current
    pendingListRef.current = null
  })
  // The deferred search is reported, so App (which follows the entry while Preserve filters is on) does not render
  // per keystroke; the typed value is stored at unmount when the deferred copy had not reached it yet.
  const searchRef = useRef(search)
  searchRef.current = search
  useEffect(() => {
    view.set({ search: deferredSearch, ratingFilter, sideFilter, modelTypeFilter, baseModelFilter, sidebarExpanded })
  }, [view, deferredSearch, ratingFilter, sideFilter, modelTypeFilter, baseModelFilter, sidebarExpanded])
  useEffect(
    () => () => {
      // Preserve filters off: the entry ends with the page (a later switch to on starts from the defaults).
      if (!preserveViewRef.current) resetPageView('incomplete')
      else view.set({ search: searchRef.current })
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- unmount only; `view` (live: false) keeps its identity
    []
  )
  const wasActiveRef = useRef(false)
  const onRefreshRef = useRef(onRefresh)
  onRefreshRef.current = onRefresh
  const sessionOrderRef = useRef<number[]>([])
  const sessionOrderFilterKeyRef = useRef('')

  const ownedByModel = useMemo(() => {
    const map = new Map<number, InventoryRecord>()
    for (const r of inventory) {
      if (r.modelId <= 0 || map.has(r.modelId)) continue
      map.set(r.modelId, r)
    }
    return map
  }, [inventory])

  useEffect(() => {
    setBanMode(Boolean(banFunctionMode))
  }, [banFunctionMode])

  const toggleBanMode = useCallback(() => {
    const next = !banMode
    setBanMode(next)
    onBanFunctionModeChange?.(next)
  }, [banMode, onBanFunctionModeChange])

  useEffect(() => {
    const justOpened = isActive && !wasActiveRef.current
    wasActiveRef.current = isActive
    // Do not clear temporary holds when model detail opens (isActive false) —
    // tab stays mounted; holds clear on unmount when leaving Incomplete.
    if (!justOpened) return
    void onRefreshRef.current()
  }, [isActive])

  const holdUntilLeave = useCallback((item: IncompleteModel, kind: IncompleteHoldKind, banScope?: 'version' | 'model') => {
    setTemporaryByModelId((prev) => {
      const existing = prev.get(item.modelId)
      if (existing && existing.item === item && existing.kind === kind) return prev
      const next = new Map(prev)
      next.set(item.modelId, { item, kind, banScope })
      return next
    })
  }, [])

  const modelBanApplies = (item: IncompleteModel) => Boolean(bannedModelIds?.has(item.modelId)) ||
    temporaryByModelId.get(item.modelId)?.banScope === 'model'
  const banApplies = (item: IncompleteModel) => modelBanApplies(item) ||
    Boolean(item.resolvedVersionId && bannedVersionIds?.has(item.resolvedVersionId)) ||
    temporaryByModelId.get(item.modelId)?.kind === 'banned'

  // An Unban from Missing/Library restores the active backend row too. Clear the
  // local Ban hold only once that row returns, so the card never disappears in between.
  useEffect(() => {
    if (!bannedModelIds || !bannedVersionIds) return
    const restored = new Set(items.filter(item => !isBusy(item.modelId) &&
      !bannedModelIds?.has(item.modelId) && !bannedVersionIds?.has(item.resolvedVersionId ?? 0) &&
      temporaryByModelId.get(item.modelId)?.kind === 'banned').map(item => item.modelId))
    if (!restored.size) return
    setTemporaryByModelId(previous => new Map([...previous].filter(([id]) => !restored.has(id))))
    setHiddenModelIds(previous => new Set([...previous].filter(id => !restored.has(id))))
  }, [items, isBusy, bannedModelIds, bannedVersionIds, temporaryByModelId])

  const workingItems = useMemo(() => {
    const byId = new Map<number, IncompleteModel>()
    for (const item of items) {
      if (hiddenModelIds.has(item.modelId) && !temporaryByModelId.has(item.modelId)) continue
      byId.set(item.modelId, item)
    }
    for (const [id, held] of temporaryByModelId) {
      if (!byId.has(id)) byId.set(id, held.item)
    }
    return [...byId.values()]
  }, [items, hiddenModelIds, temporaryByModelId])

  const previewSources = useMemo((): ModelCardPreviewSource[] => {
    return workingItems.map((m) => ({
        modelId: m.modelId,
        versionId: m.resolvedVersionId ?? 0,
        previewUrl: m.previewUrl,
        sourceDomain: m.sourceDomain,
        nsfw: m.nsfw,
        nsfwLevel: m.nsfwLevel
      }))
  }, [workingItems])

  const previewPriority = usePreviewViewportPriority(
    previewGridRef, isActive,
    [previewSources.map(modelCardPreviewTrackKey).join(','), sideFilter, modelTypeFilter, baseModelFilter, ratingFilter, deferredSearch.trim().toLowerCase()].join('|')
  )
  const { overrides: previewOverrides, browseCards, markPreviewBroken } =
    useModelCardPreviewOverrides(previewSources, {
      enabled: isActive,
      contentFilter: 'all',
      fetchVideo: browseVideoPreviews,
      priorityVersionIdsRef: previewPriority.idsRef,
      priorityEpoch: previewPriority.epoch
    })

  const ratingCounts = useMemo(() => {
    const fields = workingItems.map((m) => resolveIncompleteNsfw(m, browseCards, ownedByModel))
    return countModelsByRatingFilter(fields)
  }, [workingItems, browseCards, ownedByModel])

  const modelTypeCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const item of workingItems) {
      if (temporaryByModelId.has(item.modelId)) continue
      const name = modelTypeGroup(item.modelType)
      map.set(name, (map.get(name) ?? 0) + 1)
    }
    return Array.from(map.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  }, [workingItems, temporaryByModelId])

  const baseModelOptions = useMemo(
    () =>
      aggregateBaseModelOptions(
        workingItems.filter((m) => !temporaryByModelId.has(m.modelId)).map((m) => m.baseModel)
      ),
    [workingItems, temporaryByModelId]
  )

  // A stored model type / base model that no row of the loaded list has any more is dropped once at the open
  // (as Missing drops a base model without an option), so the page never opens empty behind a filter it cannot show.
  const staleFiltersCheckedRef = useRef(false)
  useEffect(() => {
    if (staleFiltersCheckedRef.current || listLoading || !items.length) return
    staleFiltersCheckedRef.current = true
    if (modelTypeFilter && !modelTypeCounts.some(({ name }) => name.toLowerCase() === modelTypeFilter.toLowerCase()))
      setModelTypeFilter(null)
    if (baseModelFilter && !baseModelOptions.some(({ name }) => baseModelsMatch(baseModelFilter, name)))
      setBaseModelFilter(null)
  }, [listLoading, items.length, modelTypeFilter, baseModelFilter, modelTypeCounts, baseModelOptions])

  const waitingCount = useMemo(
    () =>
      workingItems.filter((m) => !temporaryByModelId.has(m.modelId) && !m.resolvedVersionId).length,
    [workingItems, temporaryByModelId]
  )
  const readyCount = useMemo(
    () =>
      workingItems.filter((m) => !temporaryByModelId.has(m.modelId) && Boolean(m.resolvedVersionId))
        .length,
    [workingItems, temporaryByModelId]
  )

  const sorted = useMemo(() => {
    let list = [...workingItems]
    if (sideFilter === 'waiting') {
      list = list.filter(
        (m) => temporaryByModelId.has(m.modelId) || !m.resolvedVersionId
      )
    }
    if (sideFilter === 'ready') {
      list = list.filter(
        (m) => temporaryByModelId.has(m.modelId) || Boolean(m.resolvedVersionId)
      )
    }
    if (modelTypeFilter) {
      list = list.filter(
        (m) =>
          temporaryByModelId.has(m.modelId) ||
          modelTypeGroup(m.modelType).toLowerCase() === modelTypeFilter.toLowerCase()
      )
    }
    if (baseModelFilter) {
      list = list.filter(
        (m) =>
          temporaryByModelId.has(m.modelId) || baseModelsMatch(m.baseModel || '', baseModelFilter)
      )
    }
    if (ratingFilter !== 'all') {
      list = list.filter(
        (m) =>
          temporaryByModelId.has(m.modelId) ||
          matchesRatingFilter(resolveIncompleteNsfw(m, browseCards, ownedByModel), ratingFilter)
      )
    }

    const filterKey = `${sideFilter}|${modelTypeFilter ?? ''}|${baseModelFilter ?? ''}|${ratingFilter}`
    const isNewView = sessionOrderFilterKeyRef.current !== filterKey
    if (isNewView) {
      sessionOrderFilterKeyRef.current = filterKey
      sessionOrderRef.current = []
      list.sort((a, b) => new Date(a.detectedAt).getTime() - new Date(b.detectedAt).getTime())
    }

    const order = sessionOrderRef.current
    const byId = new Map(list.map((m) => [m.modelId, m]))
    const seen = new Set(order)
    for (const m of list) {
      if (!seen.has(m.modelId)) {
        order.push(m.modelId)
        seen.add(m.modelId)
      }
    }
    const stable: IncompleteModel[] = []
    for (const id of order) {
      const item = byId.get(id)
      if (item) stable.push(item)
    }
    // The search narrows the stable order (typing does not restart the session order).
    const q = deferredSearch.trim().toLowerCase()
    return q ? stable.filter((m) => incompleteMatchesSearch(m, q, t)) : stable
  }, [
    workingItems,
    sideFilter,
    modelTypeFilter,
    baseModelFilter,
    ratingFilter,
    deferredSearch,
    temporaryByModelId,
    browseCards,
    ownedByModel,
    t
  ])

  const clearPaste = () => {
    setPasteModelId(null)
    setPastedUrl('')
  }

  const runDownload = async (item: IncompleteModel, downloadUrl?: string) => {
    if (!beginBusy(item.modelId)) return
    setCardError((prev) => {
      const next = { ...prev }
      delete next[item.modelId]
      return next
    })
    try {
      const result = await window.api.downloadIncomplete({
        modelId: item.modelId,
        downloadUrl
      })
      if (result.status === 'need_url') {
        setPasteModelId(item.modelId)
        setPastedUrl('')
      } else if (result.status === 'failed') {
        setCardError((prev) => ({ ...prev, [item.modelId]: result.reason }))
      } else if (result.status === 'queued' || result.status === 'skipped') {
        // Dim in place with Queued label — do not flash a generic "Done".
        holdUntilLeave(item, 'queued')
        clearPaste()
        if (result.items) onItemsReplace?.(result.items)
        await onQueueRefresh?.()
      }
      if (!result.items) await onRefresh()
    } catch (err) {
      setCardError((prev) => ({
        ...prev,
        [item.modelId]: err instanceof Error ? err.message : String(err)
      }))
    } finally {
      // Only this card's model leaves the busy set; another card's action keeps its busy state.
      endBusy(item.modelId)
    }
  }

  const confirmBan = useCallback(
    async (item: IncompleteModel, wholeModel = false) => {
      if (!beginBusy(item.modelId)) return
      if (pasteModelId === item.modelId) clearPaste()
      holdUntilLeave(item, 'banned', wholeModel || !item.resolvedVersionId ? 'model' : 'version')
      setHiddenModelIds((prev) => new Set(prev).add(item.modelId))
      onBrowseModelBanned?.(item.modelId, {
        name: item.modelName,
        versionId: wholeModel ? undefined : item.resolvedVersionId,
        type: item.modelType,
        baseModel: item.baseModel,
        creator: item.author,
        previewUrl: item.previewUrl,
        pageUrl: item.pageUrl,
        tags: item.tags
      })
      try {
        if (!wholeModel && item.resolvedVersionId) await window.api.excludeVersion({
          modelId: item.modelId, versionId: item.resolvedVersionId, modelName: item.modelName,
          versionName: item.resolvedVersionName, baseModel: item.baseModel, previewUrl: item.previewUrl,
          author: item.author, sourceDomain: item.sourceDomain, modelType: item.modelType, tags: item.tags
        })
        else await window.api.banModel(item.modelId, item.modelName, {
          modelName: item.modelName,
          versionId: item.resolvedVersionId,
          previewUrl: item.previewUrl,
          pageUrl: item.pageUrl,
          sourceDomain: item.sourceDomain,
          author: item.author,
          baseModel: item.baseModel,
          modelType: item.modelType,
          tags: item.tags
        })
        await onRefresh()
      } catch {
        setTemporaryByModelId((prev) => {
          const next = new Map(prev)
          next.delete(item.modelId)
          return next
        })
        setHiddenModelIds((prev) => {
          const next = new Set(prev)
          next.delete(item.modelId)
          return next
        })
      } finally {
        endBusy(item.modelId)
      }
    },
    [beginBusy, endBusy, pasteModelId, onRefresh, onBrowseModelBanned, holdUntilLeave]
  )

  const requestBan = useCallback(
    (item: IncompleteModel) => {
      void requestBanScope({ modelId: item.modelId, modelName: item.modelName, versionId: item.resolvedVersionId,
        versionName: item.resolvedVersionName, baseModel: item.baseModel, sourceDomain: item.sourceDomain
      }, (scope, resolved) => confirmBan({ ...item, resolvedVersionId: resolved.versionId ?? item.resolvedVersionId }, scope === 'model'))
    },
    [requestBanScope, confirmBan]
  )

  const unban = async (item: IncompleteModel) => {
    if (!beginBusy(item.modelId)) return
    try {
      const wholeModel = modelBanApplies(item) || !item.resolvedVersionId
      if (wholeModel) await window.api.unbanModel(item.modelId)
      else await window.api.allowVersion({ modelId: item.modelId, versionId: item.resolvedVersionId! })
      onBrowseModelUnbanned?.(item.modelId, wholeModel ? undefined : item.resolvedVersionId)
      await onRefresh()
      setHiddenModelIds(previous => { const next = new Set(previous); next.delete(item.modelId); return next })
      setTemporaryByModelId(previous => { const next = new Map(previous); next.delete(item.modelId); return next })
    } catch (error) {
      setCardError(previous => ({ ...previous, [item.modelId]: ipcErrorText(t, locale, error) }))
    } finally { endBusy(item.modelId) }
  }

  // One Tab stop for the card grid, arrows move it (as Early access).
  useCardRoving(previewGridRef)

  const openDetails = (item: IncompleteModel) =>
    onOpenModelDetail?.({
      kind: 'browse',
      modelId: item.modelId,
      versionId: item.resolvedVersionId ?? 0,
      name: item.modelName,
      previewUrl: item.previewUrl,
      domain: item.sourceDomain
    })

  if (!items.length && !hiddenModelIds.size && !temporaryByModelId.size) {
    return (
      <div className="panel status-tab-panel">
        {listLoading ? <CardGridSkeleton /> : <EmptyState>{t('incompleteTab.emptyLead')}</EmptyState>}
        {banConfirmation}
      </div>
    )
  }

  if (!workingItems.length) {
    return (
      <div className="panel status-tab-panel">
        <EmptyState>{t('incompleteTab.emptyAfterBan')}</EmptyState>
        {banConfirmation}
      </div>
    )
  }

  // The state and props the card list renders from. Not listed (accepted): the handlers and the
  // props they close over (onRefresh, onQueueRefresh, onItemsReplace, onBrowseModelBanned, …) and the wait text's
  // clock; a reused list keeps those of the last committed render until the deferred render (which always builds the
  // list again) commits.
  const listDeps: readonly unknown[] = [
    sorted, listLoading, items.length, deferredSearch, temporaryByModelId, pasteModelId, pastedUrl, cardError,
    browseCards, ownedByModel, previewOverrides, isBusy, recheckCheckingModelId, banMode, browseVideoPreviews,
    onOpenModelDetail, t, markPreviewBroken
  ]
  const listNode = (build: () => ReactNode): ReactNode => {
    const cached = listCacheRef.current
    if (typingAhead && cached && cached.deps.length === listDeps.length && cached.deps.every((d, i) => Object.is(d, listDeps[i])))
      return cached.node
    const node = build()
    pendingListRef.current = { deps: listDeps, node }
    return node
  }

  return (
    <div className="panel status-tab-panel missing-tab-panel">
      {/* The toolbar on PageToolbar (the existing classes and order) plus the search field. */}
      <div className="gallery-panel-head library-panel-head">
        <PageToolbar
          className="library-results-title-row"
          search={{
            value: search,
            onChange: setSearch,
            placeholder: t('incompleteTab.searchPlaceholder'),
            className: 'library-model-search'
          }}
          // Recheck API sits with Ban in the right-hand button group and looks like Missing's mode buttons
          // (same classes and size), not a full-size button on the filters (left) side. As a direct child of the filters
          // row (filter actions zone) the class's lone-toggle `margin-left: auto` would split the row's free space.
          modes={
            <>
              <button
                type="button"
                className="btn-sm browse-ban-toggle browse-ban-toggle-off"
                disabled={recheckBusy || !onRecheck}
                onClick={() => onRecheck?.()}
                title={
                  recheckBusy
                    ? t('incompleteTab.recheckBusy')
                    : t('incompleteTab.recheck')
                }
              >
                {recheckBusy ? t('incompleteTab.recheckBusy') : t('incompleteTab.recheck')}
              </button>
              {onBanFunctionModeChange ? (
                <button
                  type="button"
                  className={`btn-sm browse-ban-toggle ${banMode ? 'browse-ban-toggle-on' : 'browse-ban-toggle-off'}`}
                  onClick={toggleBanMode}
                  title={t('browse.banModeTitle')}
                  aria-pressed={banMode}
                >
                  {banMode ? t('browse.banModeOn') : t('browse.banModeOff')}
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

      <div className="gallery-layout missing-gallery-layout">
        <div className="gallery-body-row">
          <div className="gallery-main">
            <div className="gallery-panel">
              <div className="gallery-main-scroll missing-main-scroll">
                {listNode(() => listLoading && !items.length ? (
                  <CardGridSkeleton />
                ) : !sorted.length ? (
                  // A search with no match and no other filter names the search (the deferred search, as the
                  // list it describes).
                  <EmptyState>
                    {deferredSearch.trim() && sideFilter === 'all' && !modelTypeFilter && !baseModelFilter && ratingFilter === 'all'
                      ? t('incompleteTab.emptySearch')
                      : t('incompleteTab.emptyFiltered')}
                  </EmptyState>
                ) : (
                  <div ref={previewGridRef} className="gallery-grid status-card-grid incomplete-card-grid">
                    {sorted.map((item) => {
                      const waiting = formatWaitDuration(item.detectedAt, new Date().toISOString())
                      const ready = Boolean(item.resolvedVersionId)
                      const hold = temporaryByModelId.get(item.modelId)
                      const temporary = Boolean(hold)
                      const queuedHold = hold?.kind === 'queued'
                      const showPaste = pasteModelId === item.modelId && !temporary
                      const errorText = incompleteReasonText(t, cardError[item.modelId] || item.lastError)
                      const nsfwFields = resolveIncompleteNsfw(item, browseCards, ownedByModel)
                      const ratingInfo = describeNsfwRatingForCard(
                        nsfwFields.nsfw,
                        nsfwFields.nsfwLevel
                      )
                      const versionId = item.resolvedVersionId ?? 0
                      const browseCard = versionId > 0 ? browseCards[versionId] : undefined
                      const previewSource: ModelCardPreviewSource = {
                        modelId: item.modelId,
                        versionId,
                        previewUrl: item.previewUrl,
                        sourceDomain: item.sourceDomain,
                        ...nsfwFields
                      }
                      const trackKey = modelCardPreviewTrackKey(previewSource)
                      const cardThumb = resolveModelCardThumb(
                        previewSource, previewOverrides[trackKey], browseCard
                      )
                      const videoAvailability = videoPreviewAvailabilityFor(
                        previewSource, previewOverrides[trackKey]
                      )
                      // Enter = what the ℹ button does, Q = what the Download button does; each only while
                      // that button is shown and enabled.
                      const canOpenDetails = Boolean(onOpenModelDetail) && hold?.kind !== 'banned'
                      const canQueue = !temporary && !showPaste && !isBusy(item.modelId)
                      return (
                        <StatusModelCard
                          key={item.modelId}
                          cardPage="incomplete"
                          cardFocus="roving"
                          cardActions={{
                            details: canOpenDetails ? () => openDetails(item) : undefined,
                            queue: canQueue ? () => void runDownload(item) : undefined
                          }}
                          className={temporary ? 'pending-card-temporary' : undefined}
                          onContextMenu={(e) => openContextMenu(e, item)}
                          title={item.modelName}
                          badges={
                            ratingInfo ? <RatingBadge rating={ratingInfo} className="gallery-card-rating" /> : null
                          }
                          thumbChecking={recheckCheckingModelId === item.modelId}
                          meta={
                            <ModelCardInfo
                              versionName={item.resolvedVersionName}
                              versionSource={{
                                modelName: item.modelName,
                                versionName: item.resolvedVersionName
                              }}
                              baseModel={item.baseModel}
                              modelType={item.modelType}
                              authorLine={item.author || undefined}
                              statusChips={
                                hold?.kind === 'banned' ? (
                                  <span className="status-card-skipped-badge">
                                    {t('pending.temporaryBadge')}
                                  </span>
                                ) : (
                                  <span className="status-card-skipped-badge">
                                    {item.failureKind === 'invalid_file'
                                      ? t('incompleteTab.badgeInvalidFile')
                                      : ready
                                      ? t('incompleteTab.badgeReady')
                                      : t('incompleteTab.badgeWaiting')}
                                  </span>
                                )
                              }
                            >
                              {ready && hold?.kind !== 'banned' ? (
                                <div className="muted status-card-detail">
                                  v{item.resolvedVersionId}
                                </div>
                              ) : null}
                            </ModelCardInfo>
                          }
                          details={
                            hold?.kind === 'banned' ? null : (
                              <>
                                <div className="muted status-card-detail">
                                  {t('incompleteTab.waiting', { duration: waiting })}
                                </div>
                                {errorText && !showPaste && (
                                  <div className="status-card-detail status-tab-error">{errorText}</div>
                                )}
                              </>
                            )
                          }
                          previewUrl={cardThumb.urls[0]}
                          previewVersionId={trackKey}
                          previewUrls={cardThumb.urls}
                          previewUnavailable={cardThumb.unavailable}
                          videoUrl={cardThumb.videoUrl}
                          videoPreviews={browseVideoPreviews}
                          videoAvailability={videoAvailability}
                          videoFetch={previewSource}
                          onPreviewAllFailed={() => markPreviewBroken(trackKey)}
                          titleActions={
                            hold?.kind === 'banned' ? null : (
                              <>
                                {onOpenModelDetail ? (
                                  <CardDetailButton
                                    title={t('gallery.modelDetails')}
                                    onClick={() => openDetails(item)}
                                  />
                                ) : null}
                                <CardWebButton
                                  title={t('gallery.openOnCivitai')}
                                  onClick={() => void window.api.openExternal(item.pageUrl)}
                                />
                                {banMode && !queuedHold ? (
                                  <CardBanButton
                                    className="electron-no-drag"
                                    disabled={isBusy(item.modelId)}
                                    title={t('incompleteTab.banHint')}
                                    onClick={() => requestBan(item)}
                                  />
                                ) : null}
                              </>
                            )
                          }
                          actions={
                            hold?.kind === 'banned' ? null : queuedHold ? (
                              <button type="button" className="status-queue-btn" disabled>
                                {t('incompleteTab.queued')}
                              </button>
                            ) : (
                              <>
                                {showPaste ? (
                                  <div className="incomplete-url-prompt">
                                    <input
                                      type="text"
                                      value={pastedUrl}
                                      onChange={(e) => setPastedUrl(e.target.value)}
                                      placeholder="https://civitai.red/api/download/models/…?fileId=…"
                                      className="incomplete-url-input"
                                      autoFocus
                                    />
                                    <div className="row incomplete-url-actions">
                                      <button
                                        type="button"
                                        className="status-queue-btn"
                                        disabled={!pastedUrl.trim() || isBusy(item.modelId)}
                                        onClick={() => void runDownload(item, pastedUrl.trim())}
                                      >
                                        {t('incompleteTab.downloadWithUrl')}
                                      </button>
                                      <button type="button" onClick={clearPaste}>
                                        {t('common.cancel')}
                                      </button>
                                    </div>
                                  </div>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      className="status-queue-btn"
                                      disabled={isBusy(item.modelId)}
                                      onClick={() => void runDownload(item)}
                                    >
                                      {isBusy(item.modelId)
                                        ? t('common.loading')
                                        : t('incompleteTab.download')}
                                    </button>
                                    {!ready ? (
                                      <button
                                        type="button"
                                        disabled={isBusy(item.modelId)}
                                        onClick={() => {
                                          setPasteModelId(item.modelId)
                                          setPastedUrl('')
                                        }}
                                        title={t('incompleteTab.pasteUrlHint')}
                                      >
                                        {t('incompleteTab.pasteUrl')}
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
                ))}
              </div>
            </div>
          </div>

          {sidebarExpanded ? (
            <aside className="tag-sidebar">
              <div className="tag-sidebar-head">
                <div className="tag-sidebar-head-row">
                  <h3>{t('incompleteTab.sidebarTitle')}</h3>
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
                  className={`sidebar-tag ${sideFilter === 'all' && !modelTypeFilter && !baseModelFilter ? 'active' : ''}`}
                  onClick={() => {
                    setSideFilter('all')
                    setModelTypeFilter(null)
                    setBaseModelFilter(null)
                  }}
                >
                  <span className="tag-name">{t('missingTab.sidebarAll')}</span>
                  <span className="muted tag-count-inline">
                    {workingItems.filter((m) => !temporaryByModelId.has(m.modelId)).length}
                  </span>
                </button>
                <button
                  type="button"
                  className={`sidebar-tag ${sideFilter === 'waiting' ? 'active' : ''}`}
                  onClick={() => setSideFilter((prev) => (prev === 'waiting' ? 'all' : 'waiting'))}
                >
                  <span className="tag-name">{t('incompleteTab.filterWaiting')}</span>
                  <span className="muted tag-count-inline">{waitingCount}</span>
                </button>
                <button
                  type="button"
                  className={`sidebar-tag ${sideFilter === 'ready' ? 'active' : ''}`}
                  onClick={() => setSideFilter((prev) => (prev === 'ready' ? 'all' : 'ready'))}
                >
                  <span className="tag-name">{t('incompleteTab.filterReady')}</span>
                  <span className="muted tag-count-inline">{readyCount}</span>
                </button>

                {modelTypeCounts.length > 0 ? (
                  <>
                    <h4 className="sidebar-section-title">{t('missingTab.sidebarTypes')}</h4>
                    {modelTypeCounts.map(({ name, count }) => (
                      <button
                        key={name}
                        type="button"
                        className={`sidebar-tag ${
                          modelTypeFilter && modelTypeFilter.toLowerCase() === name.toLowerCase()
                            ? 'active'
                            : ''
                        }`}
                        onClick={() =>
                          setModelTypeFilter((prev) =>
                            prev && prev.toLowerCase() === name.toLowerCase() ? null : name
                          )
                        }
                      >
                        <span className="tag-name">{name === UNKNOWN_MODEL_TYPE ? t('incompleteTab.modelTypeUnknown') : name}</span>
                        <span className="muted tag-count-inline">{count}</span>
                      </button>
                    ))}
                  </>
                ) : null}

                {baseModelOptions.length > 0 ? (
                  <>
                    <h4 className="sidebar-section-title">{t('gallery.baseModels')}</h4>
                    {baseModelOptions.slice(0, 48).map(({ name, count }) => (
                      <button
                        key={name}
                        type="button"
                        className={`sidebar-tag ${
                          baseModelFilter && baseModelsMatch(baseModelFilter, name) ? 'active' : ''
                        }`}
                        onClick={() =>
                          setBaseModelFilter((prev) =>
                            prev && baseModelsMatch(prev, name) ? null : baseModelLabel(name)
                          )
                        }
                      >
                        <span className="tag-name">{name}</span>
                        <span className="muted tag-count-inline">{count}</span>
                      </button>
                    ))}
                  </>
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
          {contextMenu.item.pageUrl ? (
            <button
              {...contextMenuButtonProps(() => {
                void window.api.openExternal(contextMenu.item.pageUrl)
              }, () => setContextMenu(null))}
            >
              {t('gallery.openOnCivitai')}
            </button>
          ) : null}
          {onOpenModelDetail ? (
            <button
              {...contextMenuButtonProps(() => {
                onOpenModelDetail({
                  kind: 'browse',
                  modelId: contextMenu.item.modelId,
                  versionId: contextMenu.item.resolvedVersionId ?? 0,
                  name: contextMenu.item.modelName,
                  previewUrl: contextMenu.item.previewUrl,
                  domain: contextMenu.item.sourceDomain
                })
              }, () => setContextMenu(null))}
            >
              {t('gallery.modelDetails')}
            </button>
          ) : null}
          {banApplies(contextMenu.item) ? (
            <button disabled={isBusy(contextMenu.item.modelId)}
              {...contextMenuButtonProps(() => void unban(contextMenu.item), () => setContextMenu(null))}>
              {t('modelActions.unban')}
            </button>
          ) : <BanMenuRow target={{ modelId: contextMenu.item.modelId, modelName: contextMenu.item.modelName,
            versionId: contextMenu.item.resolvedVersionId, baseModel: contextMenu.item.baseModel,
            sourceDomain: contextMenu.item.sourceDomain }} onClose={() => setContextMenu(null)}
            onDefault={() => requestBan(contextMenu.item)}
            disabled={isBusy(contextMenu.item.modelId)}
            onSelect={(scope, resolved) => confirmBan({ ...contextMenu.item,
              resolvedVersionId: resolved.versionId ?? contextMenu.item.resolvedVersionId }, scope === 'model')} />}
          <button className="context-menu-danger" {...contextMenuButtonProps(() => requestForget({
            modelId: contextMenu.item.modelId, versionId: contextMenu.item.resolvedVersionId || undefined, modelName: contextMenu.item.modelName
          }), () => setContextMenu(null))}>{t('modelActions.forget')}</button>
        </ContextMenuPortal>
      )}

      {forgetConfirmation}
      {banConfirmation}
    </div>
  )
}
