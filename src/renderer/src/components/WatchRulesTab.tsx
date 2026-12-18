import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type {
  AppSettingsPublic,
  AppSettingsSave,
  AppStatus,
  CivitaiDomain,
  CivitaiEnums,
  ContentFilter,
  InventoryRecord,
  TagFolderRule,
  DeferredDownload,
  WatchRule,
  WatchRuleSearchOptions,
  WatchRuleTestModel,
  WatchRuleTestResult,
  RuleCrawlStatus,
  CrawlProgressPayload,
  AppLocale
} from '../../../shared/types'
import {
  aggregateResultTags,
  browseHasMorePages,
  browseModelDedupeKey,
  parseCivitaiApiError,
  parseRuleFilterTags,
  preferBrowseModel,
  resolveSearchDomains
} from '../../../shared/utils'
import { canWaitForDeferredUnlock } from '../../../shared/early-access'
import { collectTagSuggestions } from '../../../shared/tag-routing'
import { BaseModelPicker, parseBaseModelList } from './BaseModelPicker'
import { SearchBrowsePanel } from './SearchBrowsePanel'
import { patchBrowseModelPreview } from '../utils/browse-preview-patch'
import type { ModelDetailTarget } from './ModelDetailModal'
import { NightCrawlQuietPanel } from './NightCrawlQuietPanel'
import { SkippedTagsPanel } from './SkippedTagsPanel'
import { useI18n, useT, type TranslateFn } from '../i18n/context'
import { ipcErrorText } from '../utils/ipc-error'
import { useUnsavedEditor } from '../hooks/useUnsavedGuard'
import { FieldHint } from './FieldHint'
import { watchRulesEqual } from '../utils/watch-rules-equal'
import { filterBrowseResultForWatchRules } from '../../../shared/watch-rule-crawl'
import { useQueuePaused } from '../hooks/useDownloadQueue'
import { useSameContent, sameFields, sameItems, sameMap, sameRecord, sameSet } from '../hooks/useSameContent'
import { useStableCallback } from '../hooks/useStableCallback'
import { useOnModelForgotten } from '../hooks/useForgetModel'
import { matchesSelection } from '../../../shared/model-actions'
import { getToasts, notify } from './ui/notify'

/** The one "rule removed" toast; a later removal replaces it (Undo brings back the last one). */
const RULE_REMOVED_TOAST = 'browse-rule-removed'
/** Focus target after a removal when no rule is left. */
const FOCUS_ADD_RULE = '\u0000add-rule'
const NO_TAGS: string[] = []

/** Ctrl+Z inside a field that edits text stays the field's own undo. */
function editsText(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) return true
  if (target instanceof HTMLInputElement) {
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image'].includes(target.type)
  }
  return target instanceof HTMLElement && target.isContentEditable
}

function previewErrorMessage(t: TranslateFn, locale: AppLocale, raw: string): string {
  const { status, detail } = parseCivitaiApiError(raw)
  if (status === 503 || status === 502 || status === 504) return t('browse.previewError503')
  if (status === 429) return t('browse.previewError429')
  if (status != null) return t('browse.previewErrorApi', { status, detail })
  return ipcErrorText(t, locale, detail)
}

function ruleSummaryPlain(t: TranslateFn, rule: WatchRule): string {
  const baseModels = parseBaseModelList(rule.baseModels)
  const queryTags = parseRuleFilterTags(rule.query)
  const parts = [
    rule.name,
    rule.modelType,
    rule.modelId ? `#${rule.modelId}` : null,
    rule.modelId ? null : baseModels.join(', ') || t('browseRules.anyBase'),
    rule.modelId ? null : queryTags.join(', ') || t('browseRules.noKeywords')
  ].filter(Boolean)
  return parts.join(' · ')
}

function RuleSummaryView({ rule }: { rule: WatchRule }) {
  const t = useT()
  const baseModels = parseBaseModelList(rule.baseModels)
  const queryTags = parseRuleFilterTags(rule.query)

  return (
    <span className="browse-rule-summary">
      <span className="browse-rule-summary-part">{rule.name}</span>
      <span className="browse-rule-summary-sep" aria-hidden>
        ·
      </span>
      <span className="browse-rule-summary-part">{rule.modelType}</span>
      {rule.modelId ? (
        <>
          <span className="browse-rule-summary-sep" aria-hidden>
            ·
          </span>
          <span className="browse-rule-summary-part">#{rule.modelId}</span>
        </>
      ) : (
        <>
          <span className="browse-rule-summary-sep" aria-hidden>
            ·
          </span>
          <span className="browse-rule-summary-part">
            {baseModels.length > 0 ? baseModels.join(', ') : t('browseRules.anyBase')}
          </span>
          <span className="browse-rule-summary-sep" aria-hidden>
            ·
          </span>
          {queryTags.length > 0 ? (
            <span className="browse-rule-summary-tags">
              {queryTags.map((tag) => (
                <span key={tag} className="tag-chip browse-rule-query-tag">
                  {tag}
                </span>
              ))}
            </span>
          ) : (
            <span className="browse-rule-summary-empty">{t('browseRules.noKeywords')}</span>
          )}
        </>
      )}
    </span>
  )
}

function emptyCrawlBrowsePlaceholder(): WatchRuleTestResult {
  return {
    sampleModels: [],
    tagsInResults: [],
    baseModelsInResults: [],
    pageSize: 0,
    currentPage: 0,
    nextCursor: null,
    // Do not set crawlSource — that made Browse think a night fetch was in progress.
    enums: {
      modelTypes: [],
      baseModels: [],
      sortOptions: ['Newest', 'Most Downloaded', 'Highest Rated']
    }
  }
}

interface Props {
  rules: WatchRule[]
  settings: AppSettingsPublic
  tagRules: TagFolderRule[]
  inventory: InventoryRecord[]
  /** Precomputed owned version ids — avoids rebuilding from inventory on every Browse render. */
  ownedVersionIds?: Set<number>
  status: AppStatus
  deferred?: DeferredDownload[]
  liveCrawlBrowse?: WatchRuleTestResult | null
  /** When quiet, only show cards if user requested Show Browse snapshot. */
  allowQuietBrowseCards?: boolean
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
  crawlProgress?: CrawlProgressPayload | null
  browseGalleryAwaiting?: boolean
  onSaveStateChange?: (state: 'saved' | 'saving' | 'unsaved') => void
  onSave: (rules: WatchRule[]) => Promise<void>
  onStartDownloads: () => Promise<void>
  onRetryDeferred?: () => Promise<void>
  onJumpToGallery?: (modelId: number, modelName?: string) => void
  onOpenModelDetail?: (target: ModelDetailTarget) => void
  onOpenTagFolders?: (tag: string) => void
  /** Jump to Missing → Session bans / Session pause. */
  onOpenMissingSession?: () => void
  onSaveTagRules: (rules: TagFolderRule[]) => Promise<void>
  onRefreshInventory?: () => Promise<void>
  onSaveSettings: (partial: AppSettingsSave) => Promise<void>
  /** Forgotten models — always hidden in Browse results. */
  forgottenModelIds?: Set<number>
  incompleteModelIds?: Set<number>
  unavailableModelIds?: ReadonlySet<number>
  onBrowseModelBanChange?: (
    modelId: number,
    banned: boolean,
    stub?: { versionId?: number }
  ) => void
  onSeedBrowseModels?: (models: import('../../../shared/types').WatchRuleTestModel[]) => void
  onBrowseSnapshot?: (gallery: WatchRuleTestResult) => void | Promise<void>
  /** Preserve filters on - Browse opens with its view from the page view store (App stores it). */
  preserveBrowseView?: boolean
  /** Values over the Browse defaults while Preserve filters is off (App: Hide awaiting from settings). */
  browseDefaults?: Partial<import('../view-prefs').BrowseViewPrefs>
  onBrowseViewPrefsChange?: (prefs: import('../view-prefs').BrowseViewPrefs) => void
  /** Session Yield — models that entered the download pipeline (only grows). */
  sessionYieldCount?: number
  /** All actionable Early access versions, independent of the current Browse catalog. */
  activeAwaitingCount?: number
  /** Skipped Updates version IDs — hidden on Browse unless Show skipped. */
  skippedPendingVersionIds?: Set<number>
  /** Forgotten Updates version IDs — always hidden on Browse. */
  bannedVersionIds?: Set<number>
  /** Active Updates offers — hide on Browse unless Show updates is on. */
  pendingUpdateVersionIds?: Set<number>
  /** False while keep-alive offscreen — pause Browse scroll observers. */
  isActive?: boolean
}

function newId(): string {
  return crypto.randomUUID()
}

function activeDomainCursors(
  prev: WatchRuleTestResult,
  domainSetting: AppSettingsPublic['domain']
): Partial<Record<CivitaiDomain, string>> | undefined {
  const allowed = new Set(resolveSearchDomains(domainSetting))
  if (prev.domainCursors) {
    const active = Object.fromEntries(
      Object.entries(prev.domainCursors).filter(
        ([d, c]) => Boolean(c) && allowed.has(d as CivitaiDomain)
      )
    ) as Partial<Record<CivitaiDomain, string>>
    if (Object.keys(active).length > 0) return active
  }
  if (prev.nextCursor && prev.nextCursor !== 'both') {
    const d: CivitaiDomain = domainSetting === 'red' ? 'red' : 'com'
    if (allowed.has(d)) return { [d]: prev.nextCursor }
  }
  return undefined
}

function contentFilterLabel(t: TranslateFn, f: ContentFilter): string {
  if (f === 'all') return t('browseRules.filterAll')
  if (f === 'nsfw') return t('browseRules.filterNsfw')
  return t('browseRules.filterSfw')
}

function WatchRulesTabView({
  rules,
  settings,
  tagRules,
  inventory,
  ownedVersionIds: ownedVersionIdsProp,
  status,
  deferred = [],
  liveCrawlBrowse = null,
  allowQuietBrowseCards = false,
  crawlPageMeta = null,
  crawlProgress = null,
  browseGalleryAwaiting = false,
  onSaveStateChange,
  onSave,
  onStartDownloads,
  onRetryDeferred,
  onJumpToGallery,
  onOpenModelDetail,
  onOpenTagFolders,
  onOpenMissingSession,
  onSaveTagRules,
  onRefreshInventory,
  onSaveSettings,
  forgottenModelIds,
  incompleteModelIds,
  unavailableModelIds,
  onBrowseModelBanChange,
  onSeedBrowseModels,
  onBrowseSnapshot,
  preserveBrowseView = false,
  browseDefaults,
  onBrowseViewPrefsChange,
  sessionYieldCount = 0,
  activeAwaitingCount,
  skippedPendingVersionIds,
  bannedVersionIds,
  pendingUpdateVersionIds,
  isActive = true
}: Props) {
  const queuePaused = useQueuePaused()
  const { t, locale } = useI18n()
  const [draft, setDraft] = useState<WatchRule[]>(rules)
  const [enums, setEnums] = useState<CivitaiEnums | null>(null)
  const [testResult, setTestResult] = useState<WatchRuleTestResult | null>(null)
  useOnModelForgotten(selection => {
    setTestResult(prev => prev ? {
      ...prev,
      sampleModels: prev.sampleModels.filter(row => !matchesSelection(selection, row.id, row.versionId))
    } : prev)
  })
  const [browseFilter, setBrowseFilter] = useState<ContentFilter>('all')
  const [testingId, setTestingId] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [queueAllLoading, setQueueAllLoading] = useState(false)
  const [queueAllNotice, setQueueAllNotice] = useState<string | null>(null)
  const [searchingTag, setSearchingTag] = useState<string | null>(null)
  const [testRuleId, setTestRuleId] = useState<string | null>(null)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [expandedRuleIds, setExpandedRuleIds] = useState<Set<string>>(() => new Set())
  const [crawlStatus, setCrawlStatus] = useState<RuleCrawlStatus | null>(null)
  const [crawlByRule, setCrawlByRule] = useState<Record<string, RuleCrawlStatus>>({})
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'unsaved'>('saved')
  const userEditedRef = useRef(false)
  const testResultRef = useRef(testResult)
  const testRuleIdRef = useRef(testRuleId)
  const loadingMoreRef = useRef(false)
  testResultRef.current = testResult
  testRuleIdRef.current = testRuleId

  // Quiet (👁): hide all cards unless Show Browse snapshot explicitly allowed them.
  const quietHideGallery =
    settings.updateBrowseOnCrawl === false && !allowQuietBrowseCards
  // Defer heavy gallery merges so status-bar / chrome stay responsive on each page.
  // First non-null paint uses live data; later page merges keep showing the previous gallery
  // until React catches up (avoids a blank flash on the first page).
  const deferredLiveCrawlBrowse = useDeferredValue(liveCrawlBrowse)
  const effectiveLiveCrawlBrowse = !liveCrawlBrowse
    ? deferredLiveCrawlBrowse
    : !deferredLiveCrawlBrowse
      ? liveCrawlBrowse
      : deferredLiveCrawlBrowse
  const browseResult = quietHideGallery
    ? null
    : settings.updateBrowseOnCrawl === false
      ? effectiveLiveCrawlBrowse
      : effectiveLiveCrawlBrowse ?? testResult

  /** Harvest grid: hide cards that no longer match draft-enabled rules (before Save). */
  const harvestScopedBrowseResult = useMemo(() => {
    if (!browseResult?.crawlSource || !browseResult.sampleModels?.length) return browseResult
    const scopeRules = draft.filter((r) => r.enabled)
    return filterBrowseResultForWatchRules(browseResult, scopeRules)
  }, [browseResult, draft])

  const browseResultRef = useRef(harvestScopedBrowseResult)
  browseResultRef.current = harvestScopedBrowseResult

  useEffect(() => {
    if (settings.updateBrowseOnCrawl !== false) return
    setTestResult(null)
  }, [settings.updateBrowseOnCrawl])

  useEffect(() => {
    return window.api.onBrowsePreviewPref(({ modelId, versionId, previewUrl }) => {
      setTestResult((prev) => patchBrowseModelPreview(prev, modelId, versionId, previewUrl))
    })
  }, [])

  const hasEnabledRules = draft.some((r) => r.enabled)
  // Empty gallery banner only while Civitai is actively fetching a page —
  // never for "awaiting first crawl" / peek wait (that left a stuck Loading above the bar).
  const showBrowseLoading =
    !quietHideGallery &&
    hasEnabledRules &&
    !harvestScopedBrowseResult?.sampleModels?.length &&
    (testingId != null ||
      crawlProgress?.phase === 'fetching' ||
      crawlProgress?.phase === 'fetching-tags' ||
      crawlProgress?.phase === 'processing')
  // Quiet actions strip — also when harvest runs with cards hidden (not only night mode).
  const harvestFetching =
    crawlProgress?.phase === 'fetching' ||
    crawlProgress?.phase === 'fetching-tags' ||
    crawlProgress?.phase === 'processing'
  const showQuietHarvestHint =
    quietHideGallery && hasEnabledRules && (harvestFetching || (crawlPageMeta?.galleryTotal ?? 0) > 0)
  const showQuietActions =
    Boolean(settings.nightMode) &&
    hasEnabledRules &&
    quietHideGallery &&
    testingId == null

  const browsePanelResult = quietHideGallery
    ? null
    : harvestScopedBrowseResult ??
      (hasEnabledRules &&
      (showBrowseLoading ||
        testingId != null ||
        crawlProgress?.phase === 'fetching' ||
        crawlProgress?.phase === 'fetching-tags' ||
        crawlProgress?.phase === 'processing' ||
        status === 'scanning' ||
        Boolean(settings.nightMode))
        ? emptyCrawlBrowsePlaceholder()
        : null)
  const crawlFetching =
    testingId != null ||
    crawlProgress?.phase === 'fetching' ||
    crawlProgress?.phase === 'fetching-tags' ||
    crawlProgress?.phase === 'processing'

  const activeRules = useSameContent(draft.filter((r) => r.enabled), sameItems)
  const hiddenTags = useSameContent(settings.hiddenTags ?? NO_TAGS, sameItems)
  const bannedTags = useSameContent(settings.bannedTags ?? NO_TAGS, sameItems)
  const activeRule =
    draft.find((r) => r.id === testRuleId) ?? activeRules[0] ?? draft[0] ?? null
  const collapsedRuleSummaries = activeRules.length > 0 ? activeRules : activeRule ? [activeRule] : []
  const collapsedRulesTitle = collapsedRuleSummaries.map((rule) => ruleSummaryPlain(t, rule)).join(' ··· ')

  const browseRule =
    draft.find((r) => r.id === crawlPageMeta?.ruleId) ??
    draft.find((r) => r.id === crawlProgress?.ruleId) ??
    draft.find((r) => r.id === testRuleId) ??
    activeRule

  // A new Early access list mostly has the same ids (only row details change) — Browse and its cards keep the sets.
  const deferredVersionIds = useSameContent(useMemo(
    () => new Set(deferred.filter((d) => d.failureKind !== 'not_found').map((d) => d.versionId)),
    [deferred]
  ), sameSet)
  const unavailableVersionIds = useSameContent(useMemo(
    () => new Set(deferred.filter((d) => d.failureKind === 'not_found').map((d) => d.versionId)),
    [deferred]
  ), sameSet)
  const deferredWaitVersionIds = useSameContent(useMemo(
    () => new Set(deferred.filter((d) => canWaitForDeferredUnlock(d)).map((d) => d.versionId)),
    [deferred]
  ), sameSet)
  // 401 / 403-other rows are a key / access problem — the Browse card says so, not "Paid" / "early access".
  const deferredKeyKindByVersion = useSameContent(useMemo(
    () => new Map(deferred.filter((d) => d.failureKind === 'auth' || d.failureKind === 'forbidden')
      .map((d) => [d.versionId, d.failureKind] as const)),
    [deferred]
  ), sameMap)

  // The Paused / Banned tag fields ask for these only while one of them is in use (not on every crawl page).
  const harvestSampleModels = harvestScopedBrowseResult?.sampleModels
  const getTagSuggestions = useCallback(
    () =>
      collectTagSuggestions({
        inventoryRecords: inventory,
        tagRules,
        browseModels: harvestSampleModels
      }),
    [inventory, tagRules, harvestSampleModels]
  )

  useEffect(() => {
    setDraft(rules)
    userEditedRef.current = false
    setSaveState('saved')
  }, [rules])

  const dirty = useMemo(() => !watchRulesEqual(draft, rules), [draft, rules])

  useEffect(() => {
    if (!userEditedRef.current) return
    setSaveState(dirty ? 'unsaved' : 'saved')
  }, [dirty])

  useEffect(() => {
    onSaveStateChange?.(saveState)
  }, [saveState, onSaveStateChange])

  useEffect(() => {
    setBrowseFilter(settings.contentFilter ?? 'all')
  }, [settings.contentFilter])

  const rulesFilterMismatch =
    settings.contentFilter === 'all' &&
    draft.some((r) => r.enabled && r.contentFilter !== 'all')

  const syncRuleFiltersToSettings = () => {
    userEditedRef.current = true
    const next = settings.contentFilter ?? 'all'
    setDraft((prev) => prev.map((r) => ({ ...r, contentFilter: next })))
    setBrowseFilter(next)
  }

  useEffect(() => {
    void window.api.getCivitaiEnums().then(setEnums).catch(() => setEnums(null))
  }, [])

  useEffect(() => {
    return window.api.onCrawlBrowseReset(() => {
      setTestResult(null)
      setLoadMoreError(null)
      setPreviewError(null)
    })
  }, [])

  useEffect(() => {
    const refreshCrawl = () => {
      void window.api.getCrawlStatus().then((all) => {
        // Re-read on each crawl page / phase change, mostly unchanged — keep the state (no tab / Browse render).
        setCrawlByRule((prev) => (sameRecord(prev, all, sameFields) ? prev : all))
        const id =
          testRuleIdRef.current ??
          draft.find((r) => r.enabled)?.id ??
          draft[0]?.id ??
          null
        const next = id ? all[id] ?? all[`${id}:red`] ?? all[`${id}:com`] ?? null : null
        setCrawlStatus((prev) => (sameFields(prev, next) ? prev : next))
      })
    }
    refreshCrawl()
    // Quiet harvest needs fresher status than 30s — page/cursor otherwise stuck on "starting…".
    const ms =
      settings.nightMode && !testResult && settings.updateBrowseOnCrawl === false
        ? 5_000
        : settings.nightMode && !testResult
          ? 15_000
          : 60_000
    const t = setInterval(refreshCrawl, ms)
    return () => clearInterval(t)
  }, [testRuleId, draft, settings.nightMode, settings.updateBrowseOnCrawl, testResult, crawlProgress?.pageNumber, crawlProgress?.phase])

  const add = () => {
    userEditedRef.current = true
    setDraft([
      ...draft,
      {
        id: newId(),
        name: t('browseRules.newRuleName'),
        enabled: true,
        query: '',
        baseModels: '',
        modelType: 'LORA',
        contentFilter: settings.contentFilter ?? 'all',
        autoDownloadNew: false
      }
    ])
  }

  const update = (id: string, patch: Partial<WatchRule>) => {
    userEditedRef.current = true
    setDraft(draft.map((r) => (r.id === id ? { ...r, ...patch } : r)))
  }

  // × takes the rule out of the draft (Save still needed) and offers Undo in a toast
  // (and Ctrl+Z in the rules list while that toast is shown). The focus stays in the list: the × now at that index,
  // else the previous rule's ×, else Add rule; Undo puts the rule back at its index and focuses its ×.
  const removeButtonsRef = useRef(new Map<string, HTMLButtonElement>())
  const addRuleButtonRef = useRef<HTMLButtonElement>(null)
  const focusAfterDraftRef = useRef<string | null>(null)
  const removedRuleRef = useRef<{ rule: WatchRule; index: number } | null>(null)

  useLayoutEffect(() => {
    const target = focusAfterDraftRef.current
    if (target == null) return
    focusAfterDraftRef.current = null
    const el = target === FOCUS_ADD_RULE ? addRuleButtonRef.current : removeButtonsRef.current.get(target)
    el?.focus()
  }, [draft])

  const dropRemovedRule = useCallback(() => {
    if (!removedRuleRef.current) return
    removedRuleRef.current = null
    notify.dismiss(RULE_REMOVED_TOAST)
  }, [])

  // The draft starts again from the stored rules (save, discard, a new list): an older removal has nothing to undo.
  useEffect(() => dropRemovedRule, [rules, dropRemovedRule])
  // Undo only while the rules list is on screen (Browse kept alive under another page, model detail over
  // it, or the panel collapsed: the toast closes; the rule stays removed in the draft, Save still needed).
  useEffect(() => {
    if (!isActive || !filtersOpen) dropRemovedRule()
  }, [isActive, filtersOpen, dropRemovedRule])

  const undoRemove = () => {
    const removed = removedRuleRef.current
    if (!removed) return
    removedRuleRef.current = null
    notify.dismiss(RULE_REMOVED_TOAST)
    userEditedRef.current = true
    setDraft((prev) => {
      if (prev.some((r) => r.id === removed.rule.id)) return prev
      const at = Math.min(removed.index, prev.length)
      return [...prev.slice(0, at), removed.rule, ...prev.slice(at)]
    })
    focusAfterDraftRef.current = removed.rule.id
  }
  const undoRemoveRef = useRef(undoRemove)
  undoRemoveRef.current = undoRemove

  const remove = (id: string) => {
    const index = draft.findIndex((r) => r.id === id)
    if (index < 0) return
    const rule = draft[index]
    const next = draft.filter((r) => r.id !== id)
    userEditedRef.current = true
    setDraft(next)
    focusAfterDraftRef.current = next[index]?.id ?? next[index - 1]?.id ?? FOCUS_ADD_RULE
    removedRuleRef.current = { rule, index }
    notify.info(t('browseRules.ruleRemoved', { name: rule.name.trim() || t('browseRules.newRuleName') }), {
      id: RULE_REMOVED_TOAST,
      action: {
        label: t('common.undo'),
        title: t('browseRules.undoRemoveTitle'),
        onAction: () => undoRemoveRef.current()
      }
    })
  }

  const onRulesPanelKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    // e.code too: on a non-Latin layout the Z key does not give the key 'z'.
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || (e.key.toLowerCase() !== 'z' && e.code !== 'KeyZ')) return
    if (editsText(e.target) || !removedRuleRef.current) return
    // Only while the Undo toast is shown (closed by its × it has nothing to offer any more).
    if (!getToasts().some((toast) => toast.id === RULE_REMOVED_TOAST)) {
      removedRuleRef.current = null
      return
    }
    e.preventDefault()
    undoRemove()
  }

  const saveNow = async (): Promise<boolean> => {
    // The save stores the draft as it is now; an Undo during the save would be lost when it answers.
    dropRemovedRule()
    setSaveState('saving')
    try {
      await onSave(draft)
      userEditedRef.current = false
      setSaveState('saved')
      return true
    } catch {
      setSaveState('unsaved')
      return false
    }
  }

  // A navigation that unmounts Browse with unsaved rules asks first; quit asks too.
  useUnsavedEditor('browseRules', {
    labelKey: 'unsavedGuard.browseRules',
    dirty: saveState === 'unsaved',
    save: saveNow,
    discard: () => {
      dropRemovedRule()
      setDraft(rules)
      userEditedRef.current = false
      setSaveState('saved')
    }
  })

  const searchRule = useCallback(
    async (
      rule: WatchRule,
      options: WatchRuleSearchOptions & { append?: boolean } = {}
    ): Promise<WatchRuleTestResult | null> => {
      const { page = 1, cursor, apiTag, domainCursors, append = false } = options
      setTestingId(rule.id)
      setTestRuleId(rule.id)
      if (!append) {
        setTestResult(null)
        setBrowseFilter(rule.contentFilter)
        setLoadMoreError(null)
        setPreviewError(null)
      }
      try {
        const result = await window.api.testWatchRule(rule, { page, cursor, apiTag, domainCursors })
        let merged: WatchRuleTestResult = result
        setTestResult((prev) => {
          if (!append || !prev) {
            merged = result
            return result
          }
          const byKey = new Map<string, WatchRuleTestModel>()
          for (const m of prev.sampleModels) byKey.set(browseModelDedupeKey(m), m)
          for (const m of result.sampleModels) {
            const key = browseModelDedupeKey(m)
            const existing = byKey.get(key)
            byKey.set(key, existing ? preferBrowseModel(existing, m) : m)
          }
          const models = [...byKey.values()]
          merged = {
            ...result,
            currentPage: Math.max(prev.currentPage, result.currentPage),
            sampleModels: models,
            tagsInResults: aggregateResultTags(models),
            domainCursors: { ...prev.domainCursors, ...result.domainCursors },
            searchApiTag: result.searchApiTag ?? prev.searchApiTag ?? null,
            crawlSource: prev.crawlSource ?? result.crawlSource
          }
          return merged
        })
        if (!append) setFiltersOpen(false)
        return merged
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err)
        const msg = previewErrorMessage(t, locale, raw)
        if (append) {
          setLoadMoreError(msg)
        } else {
          setPreviewError(msg)
        }
        return null
      } finally {
        setTestingId(null)
        setLoadingMore(false)
        loadingMoreRef.current = false
        setSearchingTag(null)
      }
    },
    [t, locale]
  )

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current) return
    const prev = browseResultRef.current
    const ruleId =
      testRuleIdRef.current ??
      crawlPageMeta?.ruleId ??
      crawlProgress?.ruleId ??
      draft.find((r) => r.enabled)?.id ??
      null
    if (!prev || !ruleId) return
    if (!browseHasMorePages(prev)) return

    const rule = draft.find((r) => r.id === ruleId)
    if (!rule) return

    const domainCursors = activeDomainCursors(prev, settings.domain)

    loadingMoreRef.current = true
    setLoadingMore(true)
    setLoadMoreError(null)

    if (domainCursors && Object.keys(domainCursors).length > 0) {
      const merged = await searchRule(rule, {
        domainCursors,
        apiTag: prev.searchApiTag ?? undefined,
        append: true
      })
      if (merged) onBrowseSnapshot?.(merged)
      return
    }

    if (prev.nextCursor && prev.nextCursor !== 'both') {
      const merged = await searchRule(rule, {
        cursor: prev.nextCursor,
        apiTag: prev.searchApiTag ?? undefined,
        append: true
      })
      if (merged) onBrowseSnapshot?.(merged)
      return
    }

    setLoadMoreError(t('browseRules.noMorePages'))
    loadingMoreRef.current = false
    setLoadingMore(false)
  }, [draft, searchRule, settings.domain, crawlPageMeta?.ruleId, crawlProgress?.ruleId, onBrowseSnapshot, t])

  const searchWithTag = async (tag: string) => {
    const rule = draft.find((r) => r.id === testRuleId)
    if (!rule) return
    setSearchingTag(tag)
    await searchRule({ ...rule, query: rule.query || tag }, { apiTag: tag })
  }

  const queueAll = async () => {
    const rule = draft.find((r) => r.id === testRuleId)
    if (!rule) return
    setQueueAllLoading(true)
    setLoadMoreError(null)
    setQueueAllNotice(null)
    try {
      const result = await window.api.queueAllWatchRule(rule)
      if (result.queued > 0) {
        setQueueAllNotice(t('browseRules.queueAllQueued', { queued: result.queued, pages: result.pagesProcessed }))
      } else {
        setQueueAllNotice(t('browseRules.queueAllNone', { owned: result.upToDate }))
      }
      await onStartDownloads()
    } catch (err) {
      setLoadMoreError(ipcErrorText(t, locale, err))
    } finally {
      setQueueAllLoading(false)
    }
  }

  // Browse is memo'd — its handlers keep one identity and run the latest code.
  const onBrowseLoadMore = useStableCallback(() => void loadMore())
  const onBrowseSearchWithTag = useStableCallback((tag: string) => void searchWithTag(tag))
  const onBrowseQueueAll = useStableCallback(queueAll)
  const onBrowseHiddenTagsChange = useStableCallback(async (tags: string[]) => onSaveSettings({ hiddenTags: tags }))
  const onBrowseBanFunctionModeChange = useStableCallback((enabled: boolean) => onSaveSettings({ banFunctionMode: enabled }))

  const baseModels = enums?.BaseModel ?? []
  const uiExtended = settings.uiMode === 'extended'

  const toggleRuleAdvanced = (id: string) => {
    setExpandedRuleIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const saveRulesControl =
    saveState === 'unsaved' ? (
      <button
        type="button"
        className="btn-sm btn-primary browse-save-btn-pending"
        onClick={() => void saveNow()}
        title={t('browseRules.saveRulesTitle')}
      >
        {t('browseRules.saveRules')}
      </button>
    ) : null

  return (
    <div className="panel browse-tab browse-tab-compact">
      {!filtersOpen ? (
        <div className="browse-filters-bar browse-rules-bar">
          <div className="browse-filters-bar-lead">
            <button
              type="button"
              className={`browse-filters-toggle${saveState === 'unsaved' ? ' has-unsaved' : ''}`}
              onClick={() => setFiltersOpen(true)}
              title={t('browseRules.expandTitle')}
            >
              ▸ {t('browseRules.rules')}
              {draft.length > 0 ? ` (${draft.filter((r) => r.enabled).length}/${draft.length})` : ''}
            </button>
          </div>
          <span
            className="browse-filters-summary muted"
            title={collapsedRulesTitle || undefined}
          >
            {collapsedRuleSummaries.length > 0 ? (
              <span className="browse-rule-summaries-stack">
                {collapsedRuleSummaries.map((rule) => (
                  <RuleSummaryView key={rule.id} rule={rule} />
                ))}
              </span>
            ) : null}
          </span>
          <div className="browse-filters-bar-actions">
            {saveRulesControl}
            <button type="button" className="btn-sm" onClick={() => setFiltersOpen(true)}>
              {saveState === 'unsaved' ? t('browseRules.editRules') : t('browseRules.edit')}
            </button>
          </div>
        </div>
      ) : (
        <section className="browse-filters-panel browse-filters-panel-compact" onKeyDown={onRulesPanelKeyDown}>
          <div className="browse-filters-panel-head browse-filters-panel-head-compact">
            <div className="browse-filters-panel-lead">
              <button
                type="button"
                className={`browse-filters-toggle${saveState === 'unsaved' ? ' has-unsaved' : ''}`}
                onClick={() => setFiltersOpen(false)}
                title={t('browseRules.collapseTitle')}
              >
                ▾ {t('browseRules.rules')}
              </button>
              <span className="browse-rules-count muted">{draft.length}</span>
            </div>
            <div className="browse-filters-panel-actions">
              {saveRulesControl}
              <button ref={addRuleButtonRef} type="button" className="btn-sm" onClick={add}>
                {t('browseRules.addRule')}
              </button>
            </div>
          </div>

          <div className="browse-rule-list browse-rule-list-compact">
            {draft.map((rule) => {
              const advancedOpen = expandedRuleIds.has(rule.id)
              const isActive = testRuleId === rule.id
              return (
                <div
                  key={rule.id}
                  className={`browse-rule-row ${isActive ? 'is-active' : ''} ${!rule.enabled ? 'is-off' : ''}`}
                >
                  <div className="browse-rule-main-row">
                    <input
                      className="browse-rule-field browse-rule-name"
                      value={rule.name}
                      onChange={(e) => update(rule.id, { name: e.target.value })}
                      placeholder={t('browseRules.ruleName')}
                      aria-label={t('browseRules.ruleName')}
                    />
                    <div className="browse-rule-base-group">
                      <div className="browse-rule-field browse-rule-base-field">
                        <BaseModelPicker
                          compact
                          showChips={false}
                          options={baseModels}
                          value={rule.baseModels}
                          onChange={(v) => update(rule.id, { baseModels: v })}
                          placeholder={t('browseRules.addBase')}
                          disabled={Boolean(rule.modelId)}
                        />
                      </div>
                      {parseBaseModelList(rule.baseModels).map((name) => (
                        <span key={name} className="browse-rule-base-tag">
                          {name}
                          <button
                            type="button"
                            className="chip-remove"
                            disabled={Boolean(rule.modelId)}
                            onClick={() => {
                              const next = parseBaseModelList(rule.baseModels).filter((n) => n !== name)
                              update(rule.id, { baseModels: next.join(', ') })
                            }}
                            aria-label={t('browseRules.removeBase', { name })}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                    <select
                        className="browse-rule-field browse-rule-select"
                        value={rule.modelType}
                        onChange={(e) =>
                          update(rule.id, { modelType: e.target.value as WatchRule['modelType'] })
                        }
                        aria-label={t('browseRules.modelType')}
                      >
                        <option value="LORA">LoRA</option>
                        <option value="Checkpoint">{t('browseRules.checkpointShort')}</option>
                      </select>
                      <select
                        className="browse-rule-field browse-rule-select browse-rule-filter-select"
                        value={rule.contentFilter}
                        onChange={(e) =>
                          update(rule.id, { contentFilter: e.target.value as ContentFilter })
                        }
                        aria-label={t('browseRules.contentFilter')}
                      >
                        <option value="all">{t('browseRules.contentAll')}</option>
                        <option value="sfw">SFW</option>
                        <option value="nsfw">NSFW</option>
                      </select>
                      <input
                        className="browse-rule-field browse-rule-id"
                        type="number"
                        min={1}
                        value={rule.modelId ?? ''}
                        onChange={(e) => {
                          const v = e.target.value.trim()
                          update(rule.id, { modelId: v ? Number(v) : undefined })
                        }}
                        placeholder="ID"
                        aria-label={t('browseRules.modelId')}
                        title={t('browseRules.modelIdTitle')}
                      />
                      <label className="checkbox-field browse-rule-on" title={t('browseRules.enabledTitle')}>
                        <input
                          type="checkbox"
                          checked={rule.enabled}
                          onChange={(e) => update(rule.id, { enabled: e.target.checked })}
                        />
                        {t('browseRules.enabled')}
                      </label>
                      <div className="browse-rule-toolbar-actions">
                        <button
                          type="button"
                          className="btn-sm btn-ghost browse-rule-more"
                          onClick={() => toggleRuleAdvanced(rule.id)}
                          title={advancedOpen ? t('browseRules.moreHide') : t('browseRules.moreShow')}
                          aria-expanded={advancedOpen}
                        >
                          {advancedOpen ? '▾' : '▸'}
                        </button>
                        <button
                          ref={(el) => {
                            if (el) removeButtonsRef.current.set(rule.id, el)
                            else removeButtonsRef.current.delete(rule.id)
                          }}
                          type="button"
                          className="btn-sm btn-ghost browse-rule-remove"
                          onClick={() => remove(rule.id)}
                          title={t('browseRules.removeRule')}
                        >
                          ×
                        </button>
                      </div>
                    </div>

                  <input
                    className="browse-rule-keywords-row"
                    value={rule.query}
                    onChange={(e) => update(rule.id, { query: e.target.value })}
                    placeholder={t('browseRules.keywordsPlaceholder')}
                    disabled={Boolean(rule.modelId)}
                    aria-label={t('browseRules.keywordsLabel')}
                  />

                  {advancedOpen && !rule.modelId && (
                    <div className="browse-rule-advanced browse-rule-advanced-compact">
                      <input
                        value={rule.username ?? ''}
                        onChange={(e) => update(rule.id, { username: e.target.value || undefined })}
                        placeholder={t('browseRules.creator')}
                      />
                      <select
                        value={rule.sort ?? 'Newest'}
                        onChange={(e) =>
                          update(rule.id, { sort: e.target.value as WatchRule['sort'] })
                        }
                        aria-label={t('browseRules.sortOrder')}
                      >
                        <option value="Newest">{t('browseRules.sortNewest')}</option>
                        <option value="Most Downloaded">{t('browseRules.sortDownloads')}</option>
                        <option value="Highest Rated">{t('browseRules.sortRating')}</option>
                      </select>
                      {(rule.sort ?? 'Newest') !== 'Newest' && (
                        <select
                          value={rule.period ?? 'AllTime'}
                          onChange={(e) =>
                            update(rule.id, { period: e.target.value as WatchRule['period'] })
                          }
                          aria-label={t('browseRules.period')}
                        >
                          <option value="AllTime">{t('browseRules.periodAll')}</option>
                          <option value="Year">{t('browseRules.periodYear')}</option>
                          <option value="Month">{t('browseRules.periodMonth')}</option>
                        </select>
                      )}
                      {rule.modelType === 'Checkpoint' && (
                        <select
                          value={rule.checkpointType ?? ''}
                          onChange={(e) =>
                            update(rule.id, {
                              checkpointType: (e.target.value || undefined) as WatchRule['checkpointType']
                            })
                          }
                          aria-label={t('browseRules.checkpointType')}
                        >
                          <option value="">{t('browseRules.checkpointAny')}</option>
                          <option value="Standard">{t('browseRules.checkpointStandard')}</option>
                          <option value="Trained">{t('browseRules.checkpointTrained')}</option>
                          <option value="Merge">{t('browseRules.checkpointMerge')}</option>
                        </select>
                      )}
                    </div>
                  )}

                  {uiExtended && rule.modelId && (
                    <p className="muted browse-rule-note">{t('browseRules.directPoll', { id: rule.modelId })}</p>
                  )}
                  {uiExtended &&
                    (rule.contentFilter === 'nsfw' || rule.contentFilter === 'all') &&
                    !settings.hasApiKey && (
                      <p className="muted browse-rule-note">{t('browseRules.nsfwNeedsKey')}</p>
                    )}
                </div>
              )
            })}
          </div>
        </section>
      )}

      {rulesFilterMismatch && (
        <div className="browse-filter-warn browse-filter-warn-compact">
          <span>
            {t('browseRules.filterMismatch', { filter: contentFilterLabel(t, settings.contentFilter) })}
          </span>
          <button type="button" className="btn-sm primary" onClick={syncRuleFiltersToSettings}>
            {t('browseRules.syncAll')}
          </button>
        </div>
      )}

      <section className="browse-blocked-tags-section" aria-label={t('browseRules.tagPolicies')}>
        <SkippedTagsPanel
          compact
          variant="paused"
          hiddenTags={settings.hiddenTags ?? []}
          getTagSuggestions={getTagSuggestions}
          onLabelClick={
            onOpenMissingSession ? () => onOpenMissingSession() : undefined
          }
          labels={{
            compactHint: t('browse.pausedTagsJumpHint')
          }}
          onChange={async (tags) => {
            const banned = settings.bannedTags ?? []
            const nextBanned = banned.filter(
              (b) => !tags.some((t) => t.toLowerCase() === b.toLowerCase())
            )
            await onSaveSettings({
              hiddenTags: tags,
              ...(nextBanned.length !== banned.length ? { bannedTags: nextBanned } : {})
            })
          }}
        />
        <SkippedTagsPanel
          compact
          variant="banned"
          hiddenTags={settings.bannedTags ?? []}
          getTagSuggestions={getTagSuggestions}
          onLabelClick={
            onOpenMissingSession ? () => onOpenMissingSession() : undefined
          }
          labels={{
            compactLabel: t('browse.bannedTagsLabel'),
            compactEmpty: t('browse.bannedTagsEmpty'),
            compactHint: t('browse.bannedTagsJumpHint'),
            blockPlaceholderShort: t('browse.bannedTagsPlaceholder'),
            blockBtn: t('browse.bannedTagsAdd')
          }}
          onChange={async (tags) => {
            const paused = settings.hiddenTags ?? []
            const nextPaused = paused.filter(
              (p) => !tags.some((t) => t.toLowerCase() === p.toLowerCase())
            )
            await onSaveSettings({
              bannedTags: tags,
              ...(nextPaused.length !== paused.length ? { hiddenTags: nextPaused } : {})
            })
          }}
        />
      </section>

      {previewError && (
        <div className="action-error-bar browse-preview-error" role="alert">
          <span>{previewError}</span>
          <button type="button" onClick={() => setPreviewError(null)} aria-label={t('common.dismiss')}>
            ×
          </button>
        </div>
      )}

      {showQuietHarvestHint && (
        <div className="panel browse-quiet-harvest-hint" role="status">
          <p>
            {harvestFetching && crawlPageMeta?.pageNumber
              ? t('browse.quietHarvestFetchingPage', {
                  page: crawlPageMeta.pageNumber,
                  rule: crawlPageMeta.ruleName ?? browseRule?.name ?? '—'
                })
              : t('browse.quietHarvestCardsHidden')}
          </p>
          <p className="muted">{t('browse.quietHarvestHint')}</p>
          {onBrowseSnapshot && (
            <button
              type="button"
              className="btn-sm primary"
              onClick={() => {
                void window.api.getBrowseGallery().then((gallery) => {
                  if (gallery) void onBrowseSnapshot(gallery)
                })
              }}
            >
              {t('nightQuiet.showBrowseSnapshot')}
            </button>
          )}
        </div>
      )}

      {showQuietActions && (
        <NightCrawlQuietPanel
          settings={settings}
          enabledRules={draft.filter((r) => r.enabled)}
          queuePaused={queuePaused}
          onStartDownloads={onStartDownloads}
          onShowBrowseSnapshot={async () => {
            const gallery = await window.api.getBrowseGallery()
            if (gallery) await onBrowseSnapshot?.(gallery)
          }}
          galleryStats={crawlPageMeta?.galleryStats ?? crawlProgress?.galleryStats ?? null}
          sessionYieldCount={sessionYieldCount}
        />
      )}

      {browsePanelResult ? (
        <SearchBrowsePanel
          key={browsePanelResult.crawlSource ? 'harvest' : browseRule?.id ?? 'browse'}
          result={browsePanelResult}
          currentModels={liveCrawlBrowse?.sampleModels}
          crawlFetching={crawlFetching}
          crawlProgress={crawlProgress}
          tagRules={tagRules}
          inventory={inventory}
          ownedVersionIds={ownedVersionIdsProp}
          contentFilter={browseFilter}
          onContentFilterChange={setBrowseFilter}
          onLoadMore={onBrowseLoadMore}
          onRetryDeferred={onRetryDeferred}
          loadingMore={loadingMore}
          loadMoreError={loadMoreError}
          onSearchWithTag={onBrowseSearchWithTag}
          searchingTag={searchingTag}
          onJumpToGallery={onJumpToGallery}
          onOpenModelDetail={onOpenModelDetail}
          onOpenTagFolders={onOpenTagFolders}
          onSaveTagRules={onSaveTagRules}
          onQueueAll={onBrowseQueueAll}
          queueAllLoading={queueAllLoading}
          queueAllNotice={queueAllNotice}
          onRefreshInventory={onRefreshInventory}
          hiddenTags={hiddenTags}
          bannedTags={bannedTags}
          allowHighPriorityTagBypass={settings.allowHighPriorityTagBypass ?? false}
          forgottenModelIds={forgottenModelIds}
          incompleteModelIds={incompleteModelIds}
          unavailableModelIds={unavailableModelIds}
          onHiddenTagsChange={onBrowseHiddenTagsChange}
          crawlStatus={crawlStatus}
          enabledBrowseRules={activeRules}
          crawlStatusByRule={crawlByRule}
          backfillCatalog={settings.backfillCatalog ?? true}
          nightMode={settings.nightMode ?? false}
          updateBrowseOnCrawl={settings.updateBrowseOnCrawl ?? false}
          showTagStats={settings.showTagStats ?? false}
          deferredAwaitingCount={activeAwaitingCount ?? deferredVersionIds.size}
          unavailableVersionIds={unavailableVersionIds}
          deferredVersionIds={deferredVersionIds}
          deferredWaitVersionIds={deferredWaitVersionIds}
          deferredKeyKindByVersion={deferredKeyKindByVersion}
          banFunctionMode={settings.banFunctionMode ?? false}
          onBanFunctionModeChange={onBrowseBanFunctionModeChange}
          onBrowseModelBanChange={onBrowseModelBanChange}
          onSeedBrowseModels={onSeedBrowseModels}
          appStatus={status}
          uiExtended={settings.uiMode === 'extended'}
          crawlPageMeta={crawlPageMeta}
          civitaiDomain="red"
          browseRule={browseRule}
          browseGalleryAwaiting={browseGalleryAwaiting && hasEnabledRules}
          browseSettledToEnd={settings.browseSettledToEnd ?? false}
          browseSettledDimPercent={settings.browseSettledDimPercent ?? 50}
          browseVideoPreviews={settings.browseVideoPreviews ?? false}
          loraFolder={settings.loraOutputFolder}
          checkpointFolder={settings.checkpointOutputFolder}
          resultsDisplayMode={settings.resultsDisplayMode ?? 'autoAdvance'}
          resultsPageSize={settings.resultsPageSize ?? 100}
          preserveView={preserveBrowseView}
          defaultView={browseDefaults}
          onViewPrefsChange={onBrowseViewPrefsChange}
          sessionYieldCount={sessionYieldCount}
          skippedPendingVersionIds={skippedPendingVersionIds}
          bannedVersionIds={bannedVersionIds}
          pendingUpdateVersionIds={pendingUpdateVersionIds}
          isActive={isActive}
        />
      ) : settings.nightMode && !showQuietActions ? (
        <NightCrawlQuietPanel
          settings={settings}
          enabledRules={draft.filter((r) => r.enabled)}
          queuePaused={queuePaused}
          onStartDownloads={onStartDownloads}
          onShowBrowseSnapshot={async () => {
            const gallery = await window.api.getBrowseGallery()
            if (gallery) await onBrowseSnapshot?.(gallery)
          }}
          galleryStats={crawlPageMeta?.galleryStats ?? crawlProgress?.galleryStats ?? null}
          sessionYieldCount={sessionYieldCount}
        />
      ) : !settings.nightMode ? (
        <section className="browse-results-empty">
          <p className="muted">{t('browse.emptyNoResults')}</p>
        </section>
      ) : null}
    </div>
  )
}

/** App re-renders every 800 ms (activity, progress); Browse re-renders only when its props change. */
export const WatchRulesTab = memo(WatchRulesTabView)
