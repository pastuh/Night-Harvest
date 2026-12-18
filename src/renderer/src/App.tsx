import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, startTransition } from 'react'
import { flushSync } from 'react-dom'
import type {
  ActivityEntry,
  AppSettingsPublic,
  AppSettingsSave,
  AppStatus,
  DownloadQueueItem,
  DownloadQueueProgressRow,
  DownloadQueueState,
  DownloadStripVisibility,
  InventoryGetResult,
  InventoryRecord,
  LibrarySyncProgress,
  PendingVersion,
  DeferredDownload,
  IncompleteModel,
  MissingModel,
  ExclusionReviewItem,
  LibraryVersionScanProgress,
  ScanScheduleInfo,
  SettingsForcedNotice,
  TagFolderRule,
  WatchRule,
  WatchRuleTestResult,
  WatchRuleTestModel,
  CrawlProgressPayload,
  CrawlPagePayload
} from '../../shared/types'
import { GlobalStatusBar } from './components/GlobalStatusBar'
import { SettingsTab } from './components/SettingsTab'
import { TagsTab } from './components/TagsTab'
import { WatchRulesTab } from './components/WatchRulesTab'
import { ActivityTab } from './components/ActivityTab'
import { PendingTab } from './components/PendingTab'
import { DeferredTab } from './components/DeferredTab'
import { IncompleteTab } from './components/IncompleteTab'
import { MissingTab } from './components/MissingTab'
import { GalleryTab } from './components/GalleryTab'
import { HelpTab } from './components/HelpTab'
import { useEaFavorites } from './hooks/useEaFavorites'
import { useViewPrefsPersistence } from './hooks/useViewPrefsPersistence'
import { useStableCallback } from './hooks/useStableCallback'
import { useSameContent, sameSet } from './hooks/useSameContent'
import { refreshAutoUpdateModels } from './hooks/useAutoUpdateModels'
import { countPendingBadgeOffers } from './utils/pending-always-update'
import { PERSIST_VIEW_PREFS } from '../../shared/persisted-ui'
import { forcedPauseReason } from '../../shared/settings-forced-reason'
import { isDeferredVisibleInAwaitingTab, deferredBlockedByPolicyTags } from '../../shared/deferred-visibility'
import { NightModeBanner } from './components/NightModeBanner'
import { NetworkStatusBanner } from './components/NetworkStatusBanner'
import { CrawlStatusIndicator, getCrawlLiveState } from './components/CrawlStatusIndicator'
import { ActiveDownloadsStrip } from './components/ActiveDownloadsStrip'
import { AppBusyOverlay } from './components/AppBusyOverlay'
import { ConfirmModal } from './components/ConfirmModal'
import { Toaster } from './components/ui/Toaster'
import { useNotify } from './components/ui/notify'
import { ModelDetailPage, type ModelDetailTarget } from './components/ModelDetailPage'
import { ScrollToTopButton } from './components/ScrollToTopButton'
import {
  UnsavedChangesBanner,
  UnsavedChangesPrompt,
  UnsavedGuardContext,
  useGuardedTab,
  useQuitRequestAnswer
} from './hooks/useUnsavedGuard'
import {
  createUnsavedGuardRegistry,
  editorSurvivesTab,
  type AppTab,
  type NavigationContext
} from './utils/unsaved-guard'
import {
  hydrateViewPrefs,
  withoutSessionOnlyViewPrefs,
  type BrowseViewPrefs,
  type PersistedViewPrefs
} from './view-prefs'
import { usePageView } from './hooks/usePageView'
import { hydratePageViews, resetPageViewStore } from './utils/page-view-store'
import { I18nProvider, getMessages, translate, type MessageKey, type TranslateFn } from './i18n/context'
import { TagVisibilityProvider, makeTagVisibility, visibleTags } from './tag-visibility'
import { storageNotSavedCode } from '../../shared/settings-save-result'
import type { SettingsImportPart } from '../../shared/settings-transfer'
import { aggregateResultTags, browseModelDedupeKey, hasAllOutputFolders, preferBrowseModel } from '../../shared/utils'
import { formatLibrarySyncSummary } from './utils/library-sync-summary'
import { mergeInventoryDelta, mergeInventoryPreserveIdentity, planInventoryDelta } from './utils/inventory-merge'
import { wholeModelForgottenIds } from './utils/forgotten-selection'
import { isStaleServerSettings, reduceServerSettings } from './utils/server-settings'
import { patchBrowseModelPreview } from './utils/browse-preview-patch'
import { applyCrawlPageToLiveGallery } from './utils/crawl-gallery-merge'
import {
  setDownloadQueueState,
  useHasPipelineQueue,
  useHasStatusPipeline,
  useQueueStructureKey
} from './hooks/useDownloadQueue'
import { applyDownloadQueueProgress, getDownloadQueueSnapshot, queueStructureKey } from './utils/download-queue-store'
// app:storageError sends a frozen DOWNLOAD_REASON_TEXT sentence (output-paths.ts); popup and banner translate it.
import { downloadReasonText } from './utils/download-reason'
import { ipcErrorText } from './utils/ipc-error'
import { tagApplyText } from './utils/tag-apply-message'
import { tagFoldersText } from './utils/tag-folders-message'
import { busyAction } from '../../shared/busy-action'
import { collectTagSuggestions } from '../../shared/tag-routing'
import { applyAppearanceToDocument, appearanceFromSettings } from '../../shared/appearance'
import { applyAppHidden } from './utils/app-visibility'
import type { AppLocale } from '../../shared/locale'
import { FirstRunDialog, type FirstRunChoice } from './components/FirstRunDialog'
import { installShortcuts, focusPageSearch, likeTabClick } from './shortcuts'
import { ShortcutSheet } from './components/ShortcutSheet'

/** Wall-clock when this renderer session started — Activity log default filter. */
const APP_SESSION_STARTED_AT = Date.now()
/** Max time old Browse cards stay after a crawl-changing Save while the new first page loads. */
const BROWSE_RESET_KEEP_MS = 15_000
/** Toast id of the App action error (one slot: a new error replaces the shown one). */
const ACTION_ERROR_TOAST = 'app-action-error'
const INCOMPLETE_READ_TOAST = 'incomplete-read'
/** First read of each page list after startup answered (or failed). */
type ListsLoaded = { inventory: boolean; pending: boolean; deferred: boolean; incomplete: boolean; exclusions: boolean }
const LISTS_NOT_LOADED: ListsLoaded = { inventory: false, pending: false, deferred: false, incomplete: false, exclusions: false }
const LISTS_LOADED: ListsLoaded = { inventory: true, pending: true, deferred: true, incomplete: true, exclusions: true }

/** Session bans (Missing / EA) — manual or ban-by-tag this session. Not pause. */
function collectSessionBanIds(
  items: Array<{ kind: string; modelId: number; at: string }>,
  prev: number[] = []
): number[] {
  const next = new Set(prev)
  for (const x of items) {
    // Forget is not a Ban: forgotten rows never count as session bans.
    if (x.kind !== 'bannedManual' && x.kind !== 'bannedByTag') continue
    const ts = Date.parse(x.at)
    if (Number.isFinite(ts) && ts >= APP_SESSION_STARTED_AT) next.add(x.modelId)
  }
  return [...next]
}

/** Session pause (Missing / EA) — pausedByTag rows from this session. Same rule as MissingTab. */
function collectSessionPauseIds(
  items: Array<{ kind: string; modelId: number; at: string }>,
  prev: number[] = []
): number[] {
  const next = new Set(prev)
  for (const x of items) {
    if (x.kind !== 'pausedByTag') continue
    const ts = Date.parse(x.at)
    if (Number.isFinite(ts) && ts >= APP_SESSION_STARTED_AT) next.add(x.modelId)
  }
  return [...next]
}

type Tab = AppTab

const EMPTY_STRING_LIST: string[] = []

function shouldShowDownloadStrip(visibility: DownloadStripVisibility, tab: Tab): boolean {
  switch (visibility) {
    case 'browse':
      return tab === 'watch'
    case 'browseAndLibrary':
      return tab === 'watch' || tab === 'gallery'
    case 'always':
      return true
    case 'off':
    default:
      return false
  }
}

type InventoryRevisionBase = { epoch: string; revision: number; previewsMasked: boolean } | null

/** The inventory state now equals this full getInventory result's revision (even when older). */
function noteFullInventoryRevision(ref: { current: InventoryRevisionBase }, inv: InventoryGetResult): void {
  ref.current = typeof inv.epoch === 'string' && inv.epoch && typeof inv.revision === 'number'
    ? { epoch: inv.epoch, revision: inv.revision, previewsMasked: inv.previewsMasked === true }
    : null
}

interface BusyState {
  message: string
  subMessage?: string
  /** Persistent counts under the current step (stays visible while next IPC runs). */
  statsLine?: string
  syncProgress?: LibrarySyncProgress | null
  /** A Cancel button for a maintenance job (Sync, Rename). */
  onCancel?: () => void
}

/** Where to restore UI after opening Tag folders from a tag chip. */
type TagFoldersReturnTo =
  | { kind: 'modelDetail'; target: ModelDetailTarget; previousTab: Tab }
  | { kind: 'gallery'; modelId: number; versionId: number; modelName: string }
  | { kind: 'missing' }
  | { kind: 'awaiting' }
  | { kind: 'pending' }

/** Why a settings or rules save did not reach the settings file. */
function notSavedMessage(locale: AppSettingsPublic['locale'], code: 'storageReadOnly' | 'storageWriteFailed'): string {
  return translate(locale, code === 'storageReadOnly' ? 'settings.storage.readOnlyNotSaved' : 'settings.storage.writeFailed')
}

/** The Clear queue confirm text from the queue as it is now (the App re-renders on structure changes). */
function clearQueueConfirmMessage(locale: AppSettingsPublic['locale']): string {
  const { items } = getDownloadQueueSnapshot()
  const open = items.filter((item) => item.status !== 'done' && item.status !== 'skipped').length
  const text = translate(locale, 'downloadsStrip.clearQueueConfirm', { count: open })
  return items.some((item) => item.status === 'downloading')
    ? `${text} ${translate(locale, 'downloadsStrip.clearQueueConfirmDownloading')}`
    : text
}

/** What decides whether Browse rules stay mounted under Tag Folders. */
function tagFoldersNavigationContext(returnTo: TagFoldersReturnTo | null): NavigationContext {
  if (!returnTo) return { tagFoldersReturnTo: null }
  return {
    tagFoldersReturnTo: returnTo.kind === 'modelDetail'
      ? { kind: 'modelDetail', targetKind: returnTo.target.kind }
      : { kind: returnTo.kind }
  }
}

/** An element that can hold the focus now: connected, shown (not in a hidden kept-alive tab), not inert. */
function canTakeFocus(el: Element | null): el is HTMLElement {
  return (
    el instanceof HTMLElement &&
    el !== document.body &&
    el.isConnected &&
    !el.closest('[inert], [aria-hidden="true"]') &&
    el.getClientRects().length > 0 &&
    getComputedStyle(el).visibility !== 'hidden'
  )
}

function focusIfUsable(el: Element | null): boolean {
  if (!canTakeFocus(el)) return false
  el.focus({ preventScroll: true })
  return document.activeElement === el
}

export default function App() {
  // `setTab` is the guarded navigation; the raw tab and return-target setters live in the hook.
  const [unsavedGuard] = useState(createUnsavedGuardRegistry)
  const {
    tab,
    setTab,
    returnTo: tagFoldersReturnTo,
    prompt: unsavedPrompt
  } = useGuardedTab<TagFoldersReturnTo>({
    registry: unsavedGuard,
    initialTab: 'watch',
    initialReturnTo: null,
    toContext: tagFoldersNavigationContext
  })
  const tabRef = useRef<Tab>('watch')
  tabRef.current = tab
  const inventoryRevisionRef = useRef<InventoryRevisionBase>(null)
  const contentRef = useRef<HTMLElement | null>(null)
  const scrollTabPrevRef = useRef<Tab>(tab)
  /** Saved scroll position before opening Tag Folders — restored on back. */
  const savedScrollRef = useRef<number | null>(null)
  /**
   * Gallery/list scroll before opening Model Details.
   * Separate from savedScrollRef so openTagFolders (detail is scrolled to top) cannot wipe it.
   */
  const galleryScrollBeforeDetailRef = useRef<number | null>(null)
  /** When true, the next tab-change effect restores savedScrollRef instead of scrolling to top. */
  const restoreScrollRef = useRef(false)
  const [settings, setSettings] = useState<AppSettingsPublic | null>(null)
  const serverSettingsRef = useRef<AppSettingsPublic | null>(null)
  /**
   * The only way settings from main reach state. Applied when the epoch differs (main restarted)
   * or the revision is higher; the second echo of a save and stale broadcasts return false and change nothing.
   */
  const applyServerSettings = useCallback((next: AppSettingsPublic): boolean => {
    const current = serverSettingsRef.current
    const applied = reduceServerSettings(current, next)
    if (applied === current) return false
    serverSettingsRef.current = applied
    setSettings(applied)
    return true
  }, [])
  /** For messages from stable callbacks (rule saves). */
  const localeRef = useRef<AppSettingsPublic['locale']>('en')
  useEffect(() => {
    localeRef.current = settings?.locale ?? 'en'
  }, [settings?.locale])
  const [tagRules, setTagRules] = useState<TagFolderRule[]>([])
  const [watchRules, setWatchRules] = useState<WatchRule[]>([])
  const [activity, setActivity] = useState<ActivityEntry[]>([])
  const [pending, setPending] = useState<PendingVersion[]>([])
  // Keep the shared auto-update models fresh (Updates / Library); a new Updates list may follow a Ban that
  // cleared one. App itself does not subscribe (no render per read).
  useEffect(() => {
    void refreshAutoUpdateModels()
  }, [pending])
  const [deferred, setDeferred] = useState<DeferredDownload[]>([])
  const [incomplete, setIncomplete] = useState<IncompleteModel[]>([])
  const [missing, setMissing] = useState<MissingModel[]>([])
  const [exclusions, setExclusions] = useState<ExclusionReviewItem[]>([])
  const exclusionsRef = useRef(exclusions)
  exclusionsRef.current = exclusions
  const [inventory, setInventory] = useState<InventoryRecord[]>([])
  const [syncMessage, setSyncMessage] = useState<string | null>(null)
  const hasPipelineQueue = useHasPipelineQueue(deferred)
  const hasStatusPipeline = useHasStatusPipeline(deferred)
  const queueStructureKeyForBadge = useQueueStructureKey()
  const [status, setStatus] = useState<AppStatus>('idle')
  // The header ⏸ state a pending save asks for (null = none), and that save.
  const [downloadsPauseWanted, setDownloadsPauseWanted] = useState<boolean | null>(null)
  const pauseWantedRef = useRef<boolean | null>(null)
  const pauseSaveRef = useRef<Promise<void> | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  // An App action error is one error toast (a new one replaces it; it stays until dismissed). Storage
  // offline stays a banner with its own message.
  const notify = useNotify()
  const showActionError = useCallback(
    (message: string) => {
      notify.error(message, { id: ACTION_ERROR_TOAST })
    },
    [notify]
  )
  const clearActionError = useCallback(() => notify.dismiss(ACTION_ERROR_TOAST), [notify])
  const [storageOfflineMessage, setStorageOfflineMessage] = useState<string | null>(null)
  const [storageErrorModal, setStorageErrorModal] = useState<string | null>(null)
  const [storageOffline, setStorageOffline] = useState(false)
  // Each page list shows a skeleton until its first read after startup has answered (or failed).
  const [listsLoaded, setListsLoaded] = useState<ListsLoaded>(LISTS_NOT_LOADED)
  const markListLoaded = useCallback((key: keyof ListsLoaded) => {
    setListsLoaded((prev) => (prev[key] ? prev : { ...prev, [key]: true }))
  }, [])
  const [galleryFocusModelId, setGalleryFocusModelId] = useState<number | null>(null)
  const [galleryFocusModelName, setGalleryFocusModelName] = useState<string | null>(null)
  const [galleryFocusCivitaiTag, setGalleryFocusCivitaiTag] = useState<string | null>(null)
  const [modelDetailTarget, setModelDetailTarget] = useState<ModelDetailTarget | null>(null)
  /** What had the focus when the model detail page opened (its panel turns inert under the page). */
  const detailOpenerRef = useRef<HTMLElement | null>(null)
  /** The opener kept while Tag Folders, opened from the page, can bring the page back (status-bar Back). */
  const tagFoldersDetailOpenerRef = useRef<HTMLElement | null>(null)
  /** Set when the page closes because Tag Folders opens from it. */
  const detailClosingToTagFoldersRef = useRef(false)
  const detailWasOpenRef = useRef(false)
  const modelDetailOpen = Boolean(modelDetailTarget)
  useLayoutEffect(() => {
    if (modelDetailOpen) {
      detailWasOpenRef.current = true
      return
    }
    if (!detailWasOpenRef.current) return
    detailWasOpenRef.current = false
    const opener = detailOpenerRef.current
    detailOpenerRef.current = null
    const toTagFolders = detailClosingToTagFoldersRef.current
    detailClosingToTagFoldersRef.current = false
    if (toTagFolders) tagFoldersDetailOpenerRef.current = opener
    // After the commit (inert is off again) and after the layer's own restore: only when the focus is not on a
    // usable element. The opener when it can take the focus (not hidden, not inert), else the
    // active tab, never <body>; going to Tag Folders the opener stays hidden in its kept-alive tab.
    queueMicrotask(() => {
      if (canTakeFocus(document.activeElement)) return
      if (!toTagFolders && focusIfUsable(opener)) return
      focusIfUsable(document.querySelector('nav.tabs button.tab.active'))
    })
  }, [modelDetailOpen])
  const [libraryPreviewCacheBust, setLibraryPreviewCacheBust] = useState<Record<number, number>>({})
  const [tagsFocusSearch, setTagsFocusSearch] = useState<string | null>(null)
  const [scheduleInfo, setScheduleInfo] = useState<ScanScheduleInfo | null>(null)
  const [versionScanProgress, setVersionScanProgress] = useState<LibraryVersionScanProgress | null>(null)
  const [versionScanning, setVersionScanning] = useState(false)
  const [incompleteRecheckProgress, setIncompleteRecheckProgress] = useState<{
    current: number
    total: number
    resolved: number
    modelId?: number
  } | null>(null)
  const [busy, setBusy] = useState<BusyState | null>(null)
  const [backgroundStatus, setBackgroundStatus] = useState<string | null>(null)
  const [sessionDownloadIds, setSessionDownloadIds] = useState<number[]>([])
  /** versionId → when noted — grace before pruning orphans (inventory refresh lag). */
  const sessionDownloadNotedAtRef = useRef<Map<number, number>>(new Map())
  const [sessionBanModelIds, setSessionBanModelIds] = useState<number[]>([])
  const [sessionPauseModelIds, setSessionPauseModelIds] = useState<number[]>([])
  const [libraryHighlightIds, setLibraryHighlightIds] = useState<number[]>([])
  /** One-shot: open Library on Session downloads (badge click). Cleared after Gallery consumes it. */
  const [preferLibrarySession, setPreferLibrarySession] = useState(false)
  // The stored page prefs live in the page view store. The prefs belong to this
  // App instance, so the store is reset in App's first render (a remounted App never renders the previous instance's
  // prefs), before any page reads it; boot hydrates it once.
  useState(() => resetPageViewStore())
  // Library reports its prefs into the store itself (as Missing); App follows them only to store them.
  const libraryViewPrefs = usePageView('library', { live: settings?.preserveFilters === true }).prefs
  // Browse reports its prefs into the store itself (as Library); App follows them only to store them.
  const browseViewPrefs = usePageView('browse', { live: settings?.preserveFilters === true }).prefs
  // Missing reports its prefs into the store itself (as Updates); App follows them only to store them.
  const missingViewPrefs = usePageView('missing', { live: settings?.preserveFilters === true }).prefs
  const [missingJumpSideFilter, setMissingJumpSideFilter] = useState<{
    type: 'sessionBanPause'
  } | null>(null)
  // Updates reports its prefs into the store itself (as Early access); App follows them only to store them.
  const pendingViewPrefs = usePageView('pending', { live: settings?.preserveFilters === true }).prefs
  // Early access reports its prefs into the store itself; App follows them only to store them.
  const awaitingViewPrefs = usePageView('awaiting', { live: settings?.preserveFilters === true }).prefs
  // Incomplete the same way.
  const incompleteViewPrefs = usePageView('incomplete', { live: settings?.preserveFilters === true }).prefs
  /** The view prefs boot read from main (hydrated); not written back unchanged. */
  const storedViewPrefsRef = useRef<PersistedViewPrefs | null>(null)
  /** The last setting main switched itself, with the reason. */
  const [forcedNotice, setForcedNotice] = useState<SettingsForcedNotice | null>(null)
  useEffect(() => window.api.onSettingsForced?.(setForcedNotice), [])
  const crawlAutoDownloadNow = settings?.crawlAutoDownload
  useEffect(() => {
    // Downloads run again (any path): the forced-pause reason no longer applies.
    if (crawlAutoDownloadNow !== undefined && crawlAutoDownloadNow !== false) setForcedNotice(null)
  }, [crawlAutoDownloadNow])
  const clearPreferLibrarySession = useCallback(() => setPreferLibrarySession(false), [])
  const clearTagsFocusSearch = useCallback(() => setTagsFocusSearch(null), [])
  const [startupReady, setStartupReady] = useState(false)
  const startupReadyRef = useRef(false)
  startupReadyRef.current = startupReady
  /** The language chosen in the open first-run dialog (applied live, not saved yet); closed for this session. */
  const [firstRunLocale, setFirstRunLocale] = useState<AppLocale | null>(null)
  const [firstRunClosed, setFirstRunClosed] = useState(false)
  /** The quick-start × hides the banner at once; the stored `quickStartHidden` keeps it hidden later. */
  const [quickStartClosed, setQuickStartClosed] = useState(false)
  /** The keyboard shortcut sheet (its keys: SHORTCUT_GROUPS in shortcuts.ts). */
  const [shortcutSheetOpen, setShortcutSheetOpen] = useState(false)
  const bootStartedRef = useRef(false)
  const [browseGalleryAwaiting, setBrowseGalleryAwaiting] = useState(true)
  const [appIconUrl, setAppIconUrl] = useState<string | null>(null)
  const [windowFullscreen, setWindowFullscreen] = useState(false)
  const [clearQueueBusy, setClearQueueBusy] = useState(false)
  const [clearQueueConfirmOpen, setClearQueueConfirmOpen] = useState(false)
  const [syncProgress, setSyncProgress] = useState<LibrarySyncProgress | null>(null)
  const [liveCrawlBrowse, setLiveCrawlBrowse] = useState<WatchRuleTestResult | null>(null)
  const incompleteModelIds = useMemo(() => new Set(incomplete.map(row => row.modelId)), [incomplete])
  const unavailableModelIds = useMemo(() => new Set(missing.filter(row => row.status === 'unavailable')
    .map(row => row.modelId)), [missing])
  const applyDeferredVersions = useCallback((items: DeferredDownload[]) => {
    setDeferred(items)
    const ids = new Set(items.filter(row => row.failureKind !== 'not_found').map(row => row.versionId))
    const unavailable = new Set(items.filter(row => row.failureKind === 'not_found').map(row => row.versionId))
    setLiveCrawlBrowse(prev => {
      if (!prev?.sampleModels.length) return prev
      let changed = prev.sampleModels.some(row => unavailable.has(row.versionId))
      const sampleModels = prev.sampleModels.filter(row => !unavailable.has(row.versionId)).map(row => {
        const isAwaitingAccess = ids.has(row.versionId)
        if (Boolean(row.isAwaitingAccess) === isAwaitingAccess) return row
        changed = true
        return { ...row, isAwaitingAccess }
      })
      return changed ? { ...prev, sampleModels } : prev
    })
  }, [])
  /** While quiet (👁), cards stay hidden unless user asks for Show Browse snapshot. */
  const [allowQuietBrowseCards, setAllowQuietBrowseCards] = useState(false)
  const [crawlPageMeta, setCrawlPageMeta] = useState<{
    ruleId?: string
    ruleName?: string
    pageNumber: number
    pageModelsAdded: number
    pageModelsOnPage: number
    galleryTotal: number
    galleryStats?: import('../../shared/types').BrowseGalleryStats
    catalogComplete?: boolean
    hasMorePages?: boolean
    pageQueued?: number
  } | null>(null)
  const [crawlProgress, setCrawlProgress] = useState<CrawlProgressPayload | null>(null)
  const updateBrowseOnCrawlRef = useRef(false)
  updateBrowseOnCrawlRef.current = settings?.updateBrowseOnCrawl ?? false
  const hasEnabledWatchRulesRef = useRef(false)
  hasEnabledWatchRulesRef.current = watchRules.some((r) => r.enabled)
  const browseGalleryGenerationRef = useRef(0)
  /** Crawl-changing Save: old cards stay until the new generation's first page replaces them. */
  const browseResetPendingRef = useRef(false)
  const browseResetTimerRef = useRef<number | null>(null)
  /** True only while a Save with at least one enabled rule is in flight (the reset it causes keeps cards). */
  const watchRulesSaveKeepsCardsRef = useRef(false)
  const enabledWatchRuleIdsRef = useRef<Set<string>>(new Set())
  enabledWatchRuleIdsRef.current = new Set(watchRules.filter((r) => r.enabled).map((r) => r.id))

  // Quiet (👁 pressed): drop mounted Browse cards for a lighter renderer.
  useEffect(() => {
    if (settings?.updateBrowseOnCrawl !== false) return
    setAllowQuietBrowseCards(false)
    setLiveCrawlBrowse(null)
  }, [settings?.updateBrowseOnCrawl])

  const [previewRepairActive, setPreviewRepairActive] = useState(false)
  const busyRef = useRef(false)
  const previewRepairRef = useRef(false)
  previewRepairRef.current = previewRepairActive
  /** Session-download ids already counted toward the Library +N badge (cleared on visit). */
  const libraryBadgeSeenRef = useRef<Set<number>>(new Set())
  /** Models banned from New Versions this session — ignore stale scan echoes that re-add them. */
  const bannedPendingModelIdsRef = useRef<Set<number>>(new Set())
  /** Full banned model id set — badge must not count banned/queued leftovers. */
  const [bannedModelIds, setBannedModelIds] = useState<Set<number>>(() => new Set())
  const [forgottenModelIds, setForgottenModelIds] = useState<Set<number>>(() => new Set())
  /** Confirmed completions suppress stale Updates offers while inventory refresh catches up. */
  const sessionCompletedVersionIdsRef = useRef<Set<number>>(new Set())
  const [sessionYieldCount, setSessionYieldCount] = useState(0)
  const [libraryBadgeTick, setLibraryBadgeTick] = useState(0)

  /** Real queue completions only — disk sync / inventory import must not appear here. */
  const noteSessionDownloads = useCallback((versionIds: number[]) => {
    const unique: number[] = []
    const seen = new Set<number>()
    for (const id of versionIds) {
      if (id <= 0 || seen.has(id)) continue
      seen.add(id)
      unique.push(id)
    }
    if (!unique.length) return
    const now = Date.now()
    for (const id of unique) {
      sessionDownloadNotedAtRef.current.set(id, now)
      sessionCompletedVersionIdsRef.current.add(id)
    }
    setSessionDownloadIds((prev) => {
      const next = [...prev]
      let changed = false
      for (const id of unique) {
        if (next.includes(id)) continue
        next.push(id)
        changed = true
      }
      return changed ? next : prev
    })
    setLibraryHighlightIds((prev) => {
      const next = [...prev]
      let changed = false
      for (const id of unique) {
        if (next.includes(id)) continue
        next.push(id)
        changed = true
      }
      return changed ? next : prev
    })
    setLibraryBadgeTick((n) => n + 1)
  }, [])

  // Drop session-download IDs that never landed in inventory (cancel/ban false positives).
  useEffect(() => {
    if (!sessionDownloadIds.length) return
    const invIds = new Set(inventory.map((r) => r.versionId))
    const now = Date.now()
    const GRACE_MS = 12_000
    setSessionDownloadIds((prev) => {
      const next = prev.filter((id) => {
        if (invIds.has(id)) return true
        const notedAt = sessionDownloadNotedAtRef.current.get(id) ?? 0
        return now - notedAt < GRACE_MS
      })
      if (next.length === prev.length) return prev
      for (const id of prev) {
        if (!next.includes(id)) sessionDownloadNotedAtRef.current.delete(id)
      }
      return next
    })
  }, [inventory, sessionDownloadIds.length])

  // Main-process completions are authoritative; restored queue rows never imply a download.
  useEffect(() => {
    void queueStructureKeyForBadge
    const count = getDownloadQueueSnapshot().sessionDownloadCount
    if (count != null && Number.isSafeInteger(count) && count >= 0) {
      setSessionYieldCount(prev => Math.max(prev, count))
    }
  }, [queueStructureKeyForBadge])

  /** Keep existing row order; append newly detected offers at the bottom. */
  const applyPendingVersions = useCallback((pend: PendingVersion[]) => {
    const banned = bannedPendingModelIdsRef.current
    // Always keep skipped/forgotten offers so Show skipped / Show forgotten stay populated
    // even if the model was locally hidden after Ban earlier this session.
    const filtered = banned.size
      ? pend.filter((p) => p.skipped || p.forgotten || !banned.has(p.modelId))
      : pend
    setPending((prev) => {
      if (!prev.length) return filtered
      const incoming = new Map(filtered.map((p) => [p.versionId, p]))
      const kept: PendingVersion[] = []
      for (const p of prev) {
        const next = incoming.get(p.versionId)
        if (!next) continue
        kept.push(next)
        incoming.delete(p.versionId)
      }
      for (const p of filtered) {
        if (!incoming.has(p.versionId)) continue
        kept.push(p)
        incoming.delete(p.versionId)
      }
      return kept
    })
  }, [])

  useEffect(() => {
    if (tab !== 'gallery') {
      setLibraryHighlightIds([])
    }
  }, [tab])

  useEffect(() => {
    if (tab !== 'gallery' || !startupReady) return
    libraryBadgeSeenRef.current = new Set(sessionDownloadIds)
    setLibraryBadgeTick((n) => n + 1)
  }, [tab, sessionDownloadIds, startupReady])

  useEffect(() => {
    busyRef.current = Boolean(busy)
    if (!busy && !previewRepairRef.current) setSyncProgress(null)
  }, [busy])

  useEffect(() => {
    // Only the blocking busy overlay should force a wait cursor — background
    // tag moves / transfers keep a status message but must not lock the UI.
    const appBusy = Boolean(busy)
    document.body.classList.toggle('is-app-busy', appBusy)
    return () => {
      document.body.classList.remove('is-app-busy')
    }
  }, [busy])

  useEffect(() => {
    void window.api?.getAppIconDataUrl().then(setAppIconUrl).catch(() => {})
  }, [])

  useEffect(() => {
    if (!window.api) return
    void window.api.isFullScreen().then(setWindowFullscreen).catch(() => {})
    return window.api.onFullscreenChange(setWindowFullscreen)
  }, [])

  useEffect(() => {
    if (!window.api) return
    return window.api.onStorageError((message) => {
      setStorageErrorModal(message)
      setStorageOfflineMessage(message)
      setStorageOffline(true)
      setBrowseGalleryAwaiting(false)
      setDownloadQueueState({ ...getDownloadQueueSnapshot(), paused: true })
      setBackgroundStatus(null)
      setBusy(null)
      setSyncProgress(null)
    })
  }, [])

  useEffect(() => {
    if (!window.api) return
    return window.api.onSettingsChanged((next) => {
      // The reply of a save may be applied before its broadcast; only a stale broadcast skips the side effects.
      if (!applyServerSettings(next) && isStaleServerSettings(serverSettingsRef.current, next)) return
      if (!next.nightMode) setBrowseGalleryAwaiting(false)
      else if (!hasEnabledWatchRulesRef.current) setBrowseGalleryAwaiting(false)
      if (next.crawlAutoDownload === false) setDownloadQueueState({ ...getDownloadQueueSnapshot(), paused: true })
    })
  }, [applyServerSettings])

  useEffect(() => {
    if (!watchRules.some((r) => r.enabled)) {
      setBrowseGalleryAwaiting(false)
    }
  }, [watchRules])

  useEffect(() => {
    if (!window.api) return
    return window.api.onLibrarySyncProgress((p) => {
      setSyncProgress(p)
      if (!busyRef.current && !previewRepairRef.current) return
      setBusy((prev) => {
        if (!prev) return prev
        const loc = settings?.locale ?? 'en'
        const subMessage =
          p.phase === 'preview'
            ? translate(loc, 'app.bgCheckingPreviews')
            : p.phase === 'import'
              ? translate(loc, 'appBusy.phaseImport')
              : p.phase === 'checking'
                ? translate(loc, 'appBusy.phaseChecking')
                : p.phase === 'metadata'
                  ? translate(loc, 'appBusy.phaseMetadata')
                  : p.phase === 'identity'
                    ? translate(loc, 'appBusy.phaseIdentity')
                    : translate(loc, 'app.busySyncingLibrary')
        return { ...prev, subMessage, syncProgress: p }
      })
    })
  }, [settings?.locale])

  useEffect(() => {
    const refreshSchedule = () => {
      void window.api.getScanScheduleInfo().then((info) => {
        setScheduleInfo((prev) => {
          if (
            prev &&
            prev.nextScanAt === info.nextScanAt &&
            prev.scanIntervalMinutes === info.scanIntervalMinutes &&
            prev.nightMode === info.nightMode &&
            prev.crawlRunning === info.crawlRunning
          ) {
            return prev
          }
          return info
        })
      }).catch(() => {})
    }
    refreshSchedule()
    const id = window.setInterval(refreshSchedule, 60_000)
    return () => window.clearInterval(id)
  }, [status, settings?.nightMode])

  const withBusy = useCallback(async <T,>(
    message: string,
    action: () => Promise<T>,
    subMessage?: string,
    options?: { onCancel?: () => void }
  ): Promise<T> => {
    setBusy({ message, subMessage, onCancel: options?.onCancel })
    try {
      return await action()
    } finally {
      setBusy(null)
    }
  }, [])

  const refreshInventory = useCallback(async (syncDiskOrOpts: boolean | import('../../shared/types').InventoryGetOptions = false) => {
    try {
      const options =
        typeof syncDiskOrOpts === 'boolean' ? { syncDisk: syncDiskOrOpts } : { ...syncDiskOrOpts }
      if (options.syncDisk) setSyncProgress(null)
      const inv = await window.api.getInventory(options)
      noteFullInventoryRevision(inventoryRevisionRef, inv)
      // While on Library, apply inventory immediately so Session downloads sidebar can list new rows.
      if (tabRef.current === 'gallery') {
        setInventory((prev) => mergeInventoryPreserveIdentity(prev, inv.items))
      } else {
        startTransition(() => {
          setInventory((prev) => mergeInventoryPreserveIdentity(prev, inv.items))
        })
      }
      const q = await window.api.reconcileDownloadQueue()
      setDownloadQueueState(q)
      if (options.syncDisk && !inv.maintenanceBusy) {
        setSyncMessage(formatLibrarySyncSummary(inv, settings?.locale ?? 'en'))
        setSyncProgress(null)
      }
      return inv
    } catch {
      /* keep existing inventory on transient errors */
      return null
    }
  }, [settings?.locale])

  /** After queue completions read only the rows changed since the state's revision; full when unknown. */
  const refreshInventoryDelta = useCallback(async (): Promise<void> => {
    const base = inventoryRevisionRef.current
    if (!base) {
      await refreshInventory()
      return
    }
    try {
      const delta = await window.api.getInventoryDelta({ epoch: base.epoch, since: base.revision })
      const current = inventoryRevisionRef.current
      if (planInventoryDelta(current, delta) === 'full') {
        await refreshInventory()
        return
      }
      // A full result newer than this delta was applied meanwhile: it already holds these rows.
      if (current && delta.revision > current.revision) {
        const apply = () => setInventory((prev) => mergeInventoryDelta(prev, delta))
        if (tabRef.current === 'gallery') apply()
        else startTransition(apply)
        inventoryRevisionRef.current = { epoch: delta.epoch, revision: delta.revision, previewsMasked: delta.previewsMasked === true }
      }
      const q = await window.api.reconcileDownloadQueue()
      setDownloadQueueState(q)
    } catch {
      await refreshInventory()
    }
  }, [refreshInventory])

  const refreshLibrary = useCallback(async () => {
    await refreshInventory()
  }, [refreshInventory])

  /** Main broadcasts only the settings after an import; the Tag Folders and Browse rules are read again here.
   *  Only the lists the import wrote, so a list it did not touch keeps its state (and the Browse draft).
   *  Tag display names need nothing: TagsTab (useTagDisplayNames) is not mounted on Settings and reads them on mount. */
  const reloadRulesAfterImport = useCallback(async (written: readonly SettingsImportPart[]) => {
    const [tags, watch] = await Promise.all([
      written.includes('tagRules') ? window.api.getTagRules() : null,
      written.includes('watchRules') ? window.api.getWatchRules() : null
    ])
    if (tags) setTagRules(tags)
    if (watch) setWatchRules(watch)
  }, [])

  const refresh = useCallback(
    async (options?: { syncDisk?: boolean; busyMessage?: string; busySubMessage?: string }) => {
      const run = async () => {
        try {
          const [s, tags, watch, act, pend, def, incompleteItems, missingItems, exclusionItems, inv, q, banned] =
            await Promise.all([
            window.api.getSettings(),
            window.api.getTagRules(),
            window.api.getWatchRules(),
            window.api.getActivity(),
            window.api.getPending(),
            window.api.getDeferred(),
            window.api.getIncomplete(),
            window.api.getMissing(),
            window.api.getExclusions(),
            window.api.getInventory({ syncDisk: options?.syncDisk ?? false }),
            window.api.getDownloadQueue(),
            window.api.getBannedModels()
          ])
          applyServerSettings(s)
          setTagRules(tags)
          setWatchRules(watch)
          setActivity(act)
          applyPendingVersions(pend)
          applyDeferredVersions(def)
          setIncomplete(incompleteItems)
          setMissing(missingItems)
          setExclusions(exclusionItems)
          setSessionBanModelIds((prev) => collectSessionBanIds(exclusionItems, prev))
          setSessionPauseModelIds((prev) => collectSessionPauseIds(exclusionItems, prev))
          setBannedModelIds(new Set(banned.map((b) => b.modelId).filter((id) => id > 0)))
          setForgottenModelIds(wholeModelForgottenIds(exclusionItems))
          noteFullInventoryRevision(inventoryRevisionRef, inv)
          startTransition(() => {
            setInventory((prev) => mergeInventoryPreserveIdentity(prev, inv.items))
            setListsLoaded(LISTS_LOADED)
          })
          if (options?.syncDisk) {
            setSyncMessage(formatLibrarySyncSummary(inv, s.locale ?? 'en'))
          } else if (inv.removedMissing > 0 || inv.repairedPreviews > 0) {
            setSyncMessage(formatLibrarySyncSummary(inv, s.locale ?? 'en'))
          } else {
            setSyncMessage(null)
          }
          setDownloadQueueState(q)
          setStatus(await window.api.getScanStatus())
        } catch (err) {
          const locale = localeRef.current ?? 'en'
          showActionError(ipcErrorText((key, vars) => translate(locale, key, vars), locale, err))
        }
      }

      if (options?.busyMessage) {
        await withBusy(options.busyMessage, run, options.busySubMessage)
      } else {
        await run()
      }
    },
    [withBusy, applyPendingVersions, applyDeferredVersions, applyServerSettings, showActionError]
  )

  /** After an Early access enrich only that list changed; the whole-app refresh reads 12 lists. */
  const refreshDeferredOnly = useCallback(async () => {
    try {
      applyDeferredVersions(await window.api.getDeferred())
    } catch {
      /* keep the current list */
    }
  }, [applyDeferredVersions])

  const refreshAfterScan = useCallback(async () => {
    try {
      const [act, pend, st] = await Promise.all([
        window.api.getActivity(),
        window.api.getPending(),
        window.api.getScanStatus()
      ])
      setActivity(act)
      applyPendingVersions(pend)
      setStatus(st)
    } catch {
      /* keep UI usable if scan follow-up IPC is slow */
    }
  }, [applyPendingVersions])

  useEffect(() => {
    if (!window.api) {
      setLoadError(translate('en', 'app.apiUnavailable'))
      return
    }
    // Startup belongs to this App instance. Locale changes and StrictMode's effect
    // replay must never run it again or clear a gallery that has already painted.
    if (bootStartedRef.current) return
    bootStartedRef.current = true
    let loadedLocale: AppLocale = 'en'
    void withBusy(translate('en', 'load.starting'), async () => {
      setLoadError(null)
      setSyncProgress(null)

      const paintBusy = async (
        subMessage: string,
        loc: AppLocale = loadedLocale,
        statsLine?: string
      ) => {
        // Defer flushSync off the current React lifecycle (avoids the yellow warning),
        // then yield so the Loading card paints before the next blocking IPC.
        await new Promise<void>((resolve) => {
          queueMicrotask(() => {
            flushSync(() => {
              setBusy({
                message: translate(loc, 'load.starting'),
                subMessage,
                statsLine
              })
            })
            resolve()
          })
        })
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, 50)
        })
      }

      const setBootPhase = async (
        stepKey: MessageKey,
        loc: AppLocale = loadedLocale,
        vars?: Record<string, string | number>,
        statsLine?: string
      ) => {
        await paintBusy(translate(loc, stepKey, vars), loc, statsLine)
      }

      let statsLine = ''

      await setBootPhase('load.stepSettings', 'en')
      // Stored view prefs and a forced-pause reason, applied before the settings (the pages mount
      // with the settings and read their prefs once). Main ignores the view prefs when PERSIST_VIEW_PREFS is off.
      try {
        const stored = await window.api.getViewPrefs?.()
        if (stored) {
          // The page searches are session only; a stored one (older version) is dropped
          // here and, as nothing differs from what is saved, the file is not rewritten at boot.
          const hydrated = withoutSessionOnlyViewPrefs(hydrateViewPrefs(stored))
          storedViewPrefsRef.current = hydrated
          hydratePageViews(hydrated)
        }
      } catch {
        /* defaults */
      }
      try {
        const notice = await window.api.getSettingsForced?.()
        if (notice) setForcedNotice(notice)
      } catch {
        /* no reason shown */
      }
      const s = await window.api.getSettings()
      loadedLocale = s.locale ?? 'en'
      const loc = loadedLocale
      applyServerSettings(s)

      await setBootPhase('load.stepRules', loc, undefined, statsLine || undefined)
      const [tags, watch] = await Promise.all([
        window.api.getTagRules(),
        window.api.getWatchRules()
      ])
      setTagRules(tags)
      setWatchRules(watch)
      const enabledRules = watch.filter((r) => r.enabled).length
      statsLine = translate(loc, 'load.stepRulesCount', {
        tags: tags.length,
        rules: watch.length,
        enabled: enabledRules
      })
      // Browse starts from settings/rules/queue. Other pages' lists are hydrated
      // after the session starts and must not hold the Loading overlay open.
      await setBootPhase('load.stepLibrary', loc, undefined, statsLine)
      const libraryCount = await window.api.getInventoryCount()
      statsLine = [
        statsLine,
        translate(loc, 'load.stepLibraryCount', { count: libraryCount })
      ]
        .filter(Boolean)
        .join('\n')
      await setBootPhase('load.stepLibraryDone', loc, { count: libraryCount }, statsLine)
      // Only await Civitai crawl UI when Harvest is on AND at least one rule can crawl.
      setBrowseGalleryAwaiting(Boolean(s.nightMode) && watch.some((r) => r.enabled))

      // Restored queue items can become Browse cards before the other page lists load.
      const [q, missingItems] = await Promise.all([
        window.api.reconcileDownloadQueue(),
        window.api.getMissing()
      ])
      setMissing(missingItems)
      setDownloadQueueState({ ...q, paused: q.paused || s.crawlAutoDownload === false })
      setStatus(await window.api.getScanStatus())

      await setBootPhase(
        'load.stepSessionReady',
        loc,
        {
          tags: tags.length,
          rules: enabledRules,
          library: libraryCount
        },
        statsLine
      )
      // Do NOT notifyRendererReady / startSession here — that opens the IPC flood and
      // harvest while the Loading popup is still visible (Browse flashes behind it).
    }, translate('en', 'load.connecting'))
      .then(async () => {
        // Popup closes as soon as startupReady — heavy SELECT * must not sit under Loading.
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, 50)
        })
        try {
          await window.api.notifyRendererReady()
        } catch {
          /* ignore */
        }
        startupReadyRef.current = true
        setStartupReady(true)
        // Let the shell paint and subscriptions accept the first cached Browse page.
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
        try {
          await window.api.startSession()
        } catch {
          /* status bar / Activity will surface failures */
        }
        // Metadata-only Library read: no disk validation and no network activity.
        try {
          const inv = await window.api.getInventory({ syncDisk: false })
          noteFullInventoryRevision(inventoryRevisionRef, inv)
          // The skeleton leaves in the same render as the rows (never an empty Library in between).
          startTransition(() => {
            setInventory((prev) => mergeInventoryPreserveIdentity(prev, inv.items))
            markListLoaded('inventory')
          })
        } catch {
          /* Library tab can refresh later */
          markListLoaded('inventory')
        }
        try {
          const act = await window.api.getActivity()
          setActivity(act)
        } catch {
          /* ignore */
        }
        // Each list is marked loaded in the same synchronous step as its rows (one batched render, never an
        // empty list in between); a failed read is marked in its catch (the page then shows its empty state).
        try {
          const pend = await window.api.getPending()
          applyPendingVersions(pend)
          markListLoaded('pending')
        } catch {
          markListLoaded('pending')
        }
        // Library and Updates are in (or failed) — main starts Harvest now, not in parallel with them.
        void window.api.notifyBootListsLoaded?.().catch(() => {})
        // Each page can fail or take time independently without blocking Browse.
        const backgroundLists: [keyof ListsLoaded, () => Promise<void>][] = [
          ['deferred', async () => {
            applyDeferredVersions(await window.api.getDeferred())
            markListLoaded('deferred')
          }],
          ['incomplete', async () => {
            setIncomplete(await window.api.getIncomplete())
            markListLoaded('incomplete')
          }],
          ['exclusions', async () => {
            const items = await window.api.getExclusions()
            setExclusions(items)
            setSessionBanModelIds((prev) => collectSessionBanIds(items, prev))
            setSessionPauseModelIds((prev) => collectSessionPauseIds(items, prev))
            markListLoaded('exclusions')
          }]
        ]
        for (const [key, load] of backgroundLists) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
          try { await load() } catch { markListLoaded(key) /* other pages can still load */ }
        }
        // Let downloads / startup peek claim the network before deferred preview enrich.
        await new Promise<void>((resolve) => {
          window.setTimeout(resolve, 12_000)
        })
        // Updates is a local read; it does not wait for the Early access check with Civitai.
        try {
          const pend = await window.api.getPending()
          applyPendingVersions(pend)
        } catch {
          /* ignore */
        }
        try {
          const enrichedDeferred = await window.api.enrichDeferred()
          applyDeferredVersions(enrichedDeferred)
        } catch {
          /* ignore */
        }
      })
      .catch((err) => {
      setLoadError(err instanceof Error ? err.message : String(err))
      setListsLoaded(LISTS_LOADED)
      setBusy(null)
      void window.api
        .notifyRendererReady()
        .then(() => {
          setStartupReady(true)
          return window.api.startSession()
        })
        // The lists count as loaded here; Harvest need not wait for the 60 s fallback.
        .then(() => window.api.notifyBootListsLoaded?.())
        .catch(() => {
          setStartupReady(true)
        })
    })
  }, [withBusy, applyPendingVersions, markListLoaded])

  // Event handlers can refresh when locale-dependent callbacks change. They must
  // never re-run startup, notifyRendererReady, or reset an already visible gallery.
  useEffect(() => {
    if (!window.api) return
    const prevQueueMeta = new Map<
      string,
      { status: DownloadQueueItem['status']; versionId: number }
    >()
    let lastQueueStructureKey = ''
    let progressQueueTimer: number | null = null
    let pendingProgressQueue: DownloadQueueState | null = null
    // Latest delta row per id, applied after `pendingProgressQueue` (deltas arrive later).
    let pendingProgressRows: Map<string, DownloadQueueProgressRow> | null = null
    let inventoryRefreshTimer: number | null = null
    const scheduleProgressFlush = () => {
      if (progressQueueTimer != null) return
      progressQueueTimer = window.setTimeout(() => {
        progressQueueTimer = null
        const pending = pendingProgressQueue
        const rows = pendingProgressRows
        pendingProgressQueue = null
        pendingProgressRows = null
        if (pending) setDownloadQueueState(pending)
        if (rows) applyDownloadQueueProgress({ items: Array.from(rows.values()) })
      }, 900)
    }

    const applyQueueState = (q: DownloadQueueState) => {
      let needsInventory = false
      const completedVersionIds: number[] = []
      const hadActive = Array.from(prevQueueMeta.values()).some(
        (m) => m.status === 'queued' || m.status === 'downloading'
      )
      for (const item of q.items) {
        const prev = prevQueueMeta.get(item.id)
        // Only count transitions we observed — first snapshot seeds the map without false "new" downloads.
        if (item.status === 'done' && prev && prev.status !== 'done' && item.versionId > 0) {
          if (item.downloadedFromNetwork === true) completedVersionIds.push(item.versionId)
          needsInventory = true
        }
        if (
          prev?.status === 'downloading' &&
          (item.status === 'done' ||
            item.status === 'failed' ||
            item.status === 'skipped' ||
            item.status === 'deferred' ||
            item.status === 'queued')
        ) {
          needsInventory = true
        }
      }
      for (const [id, meta] of Array.from(prevQueueMeta.entries())) {
        if (meta.status === 'downloading' && !q.items.some((i) => i.id === id)) {
          needsInventory = true
          // Do NOT count as session download here — cancel/ban/fail can also remove a
          // downloading row. Real completions arrive via download:sessionComplete.
        }
      }
      prevQueueMeta.clear()
      for (const item of q.items) {
        prevQueueMeta.set(item.id, { status: item.status, versionId: item.versionId })
      }

      if (completedVersionIds.length) noteSessionDownloads(completedVersionIds)
      setDownloadQueueState(q)
      const hasActive = q.items.some((i) => i.status === 'queued' || i.status === 'downloading')
      if (needsInventory || (hadActive && !hasActive)) {
        if (inventoryRefreshTimer) window.clearTimeout(inventoryRefreshTimer)
        inventoryRefreshTimer = window.setTimeout(() => {
          inventoryRefreshTimer = null
          void refreshInventoryDelta()
        }, 600)
      }
    }

    let versionScanProgressTimer: number | null = null
    let pendingVersionScanProgress: LibraryVersionScanProgress | null = null
    let activityFlushTimer: number | null = null
    const pendingActivityBatch: ActivityEntry[] = []
    let crawlProgressTimer: number | null = null
    let reconcileInFlight = false
    let reconcileAgain = false
    let pendingCrawlProgress: CrawlProgressPayload | null | undefined

    const unsubs = [
      window.api.onActivity((e) => {
        pendingActivityBatch.push(e)
        if (activityFlushTimer != null) return
        activityFlushTimer = window.setTimeout(() => {
          activityFlushTimer = null
          const batch = pendingActivityBatch.splice(0)
          if (!batch.length) return
          setActivity((prev) => {
            const seen = new Set(prev.map((p) => p.id))
            const next = [...prev]
            for (const entry of batch) {
              if (seen.has(entry.id)) continue
              seen.add(entry.id)
              next.unshift(entry)
            }
            return next.slice(0, 2000)
          })
        }, 800)
      }),
      // Coalesce per-model scan ticks — each setState was re-rendering Browse/Library (hidden but mounted).
      window.api.onVersionScanProgress((p) => {
        setVersionScanning(true)
        pendingVersionScanProgress = p
        if (versionScanProgressTimer != null) return
        versionScanProgressTimer = window.setTimeout(() => {
          versionScanProgressTimer = null
          if (pendingVersionScanProgress) setVersionScanProgress(pendingVersionScanProgress)
        }, 750)
      }),
      window.api.onVersionScanComplete(() => {
        if (versionScanProgressTimer != null) {
          window.clearTimeout(versionScanProgressTimer)
          versionScanProgressTimer = null
        }
        pendingVersionScanProgress = null
        setVersionScanning(false)
        setVersionScanProgress(null)
      }),
      window.api.onAppStatus(setStatus),
      window.api.onCrawlPage((payload) => {
        // Loading popup / pre-session — never paint Browse cards behind the overlay.
        if (!startupReadyRef.current) return
        const gen = payload.galleryGeneration
        if (
          typeof gen === 'number' &&
          gen < browseGalleryGenerationRef.current
        ) {
          return
        }
        if (typeof gen === 'number' && gen > browseGalleryGenerationRef.current) {
          browseGalleryGenerationRef.current = gen
        }
        // Ignore late pages from a rule that is no longer enabled (except system stubs).
        if (
          payload.ruleId &&
          !payload.ruleId.startsWith('__') &&
          enabledWatchRuleIdsRef.current.size > 0 &&
          !enabledWatchRuleIdsRef.current.has(payload.ruleId)
        ) {
          return
        }
        setBrowseGalleryAwaiting(false)
        setCrawlPageMeta((prev) => {
          const catalogComplete =
            Boolean(payload.catalogComplete) && prev?.hasMorePages !== true
          const hasMorePages = catalogComplete
            ? false
            : Boolean(
                payload.hasMorePages ??
                  payload.result.nextCursor ??
                  (prev?.hasMorePages ? true : false)
              )
          return {
            ruleId: payload.ruleId,
            ruleName: payload.ruleName,
            pageNumber: payload.pageNumber,
            pageModelsAdded: payload.pageModelsAdded ?? 0,
            pageModelsOnPage: payload.pageModelsOnPage ?? 0,
            // Page counts describe the complete enabled-rule catalog. A real removal
            // (rule disabled, Forget, Unavailable) must be allowed to lower the total.
            galleryTotal: payload.galleryTotal ?? payload.result.sampleModels.length,
            galleryStats: payload.galleryStats ?? prev?.galleryStats,
            catalogComplete,
            hasMorePages,
            pageQueued: payload.pageQueued ?? 0
          }
        })
        // Quiet harvest: never mount crawl cards (meta above is enough for the status bar).
        if (!updateBrowseOnCrawlRef.current) return
        // Skip heavy gallery state while user is on another tab (snapshot merge on return).
        if (tabRef.current !== 'watch') return
        const normalized: CrawlPagePayload = payload.result.crawlSource
          ? payload
          : {
              ...payload,
              result: { ...payload.result, crawlSource: 'night' }
            }
        // Re-check quiet inside transition — a pending page can otherwise restore cards after 👁.
        startTransition(() => {
          if (!updateBrowseOnCrawlRef.current) return
          if (tabRef.current !== 'watch') return
          if (
            typeof normalized.galleryGeneration === 'number' &&
            normalized.galleryGeneration < browseGalleryGenerationRef.current
          ) {
            return
          }
          // A user-action patch on a kept card must not take the new first page's place.
          const replace = browseResetPendingRef.current && !normalized.galleryPatch
          if (replace) {
            browseResetPendingRef.current = false
            if (browseResetTimerRef.current != null) {
              window.clearTimeout(browseResetTimerRef.current)
              browseResetTimerRef.current = null
            }
          }
          setLiveCrawlBrowse((prev) => applyCrawlPageToLiveGallery(replace ? null : prev, normalized))
        })
      }),
      window.api.onCrawlBrowseReset((payload) => {
        if (!startupReadyRef.current) return
        if (typeof payload?.galleryGeneration === 'number') {
          browseGalleryGenerationRef.current = payload.galleryGeneration
        } else {
          browseGalleryGenerationRef.current += 1
        }
        if (browseResetTimerRef.current != null) {
          window.clearTimeout(browseResetTimerRef.current)
          browseResetTimerRef.current = null
        }
        browseResetPendingRef.current = false
        if (payload?.keepGallery) {
          setCrawlPageMeta(null)
          setCrawlProgress(null)
          setBrowseGalleryAwaiting(false)
          return
        }
        // Keep cards (and their painted previews) until the first page of the new generation
        // replaces them; models that come back are not remounted. Otherwise the cards are cleared at once.
        if (
          watchRulesSaveKeepsCardsRef.current &&
          updateBrowseOnCrawlRef.current &&
          tabRef.current === 'watch'
        ) {
          browseResetPendingRef.current = true
          browseResetTimerRef.current = window.setTimeout(() => {
            browseResetTimerRef.current = null
            if (!browseResetPendingRef.current) return
            browseResetPendingRef.current = false
            setLiveCrawlBrowse(null)
          }, BROWSE_RESET_KEEP_MS)
        } else {
          setLiveCrawlBrowse(null)
        }
        setCrawlPageMeta(null)
        setCrawlProgress(null)
        setBrowseGalleryAwaiting(hasEnabledWatchRulesRef.current)
      }),
      window.api.onCrawlProgress((payload) => {
        if (!startupReadyRef.current) return
        pendingCrawlProgress = payload
        if (
          payload?.phase === 'fetching' ||
          payload?.phase === 'fetching-tags' ||
          payload?.phase === 'page-done' ||
          payload?.phase === 'catalog-complete' ||
          payload?.phase === 'waiting' ||
          payload?.phase === 'processing'
        ) {
          setBrowseGalleryAwaiting(false)
        }
        if (payload?.phase === 'page-done' || payload?.phase === 'catalog-complete') {
          setCrawlPageMeta((prev) => {
            const incoming = payload.galleryTotal
            // Never regress gallery total from pre-merge FetchDone (stale length before page merge).
            const galleryTotal =
              incoming == null
                ? (prev?.galleryTotal ?? 0)
                : Math.max(incoming, prev?.galleryTotal ?? 0)
            return {
              ruleId: payload.ruleId,
              ruleName: payload.ruleName,
              pageNumber: payload.pageNumber ?? prev?.pageNumber ?? 1,
              pageModelsAdded: prev?.pageModelsAdded ?? 0,
              pageModelsOnPage: payload.pageModelsOnPage ?? prev?.pageModelsOnPage ?? 0,
              galleryTotal,
              galleryStats: payload.galleryStats ?? prev?.galleryStats,
              catalogComplete: payload.catalogComplete,
              hasMorePages: payload.hasMorePages,
              pageQueued: prev?.pageQueued
            }
          })
        }
        // Apply phase changes immediately — coalescing dropped "fetching-tags" / detail updates
        // so the bar stayed on "Page N" while tags or merge ran for tens of seconds.
        if (
          payload?.phase === 'page-done' ||
          payload?.phase === 'catalog-complete' ||
          payload?.phase === 'fetching' ||
          payload?.phase === 'fetching-tags' ||
          payload?.phase === 'processing' ||
          payload?.phase === 'waiting' ||
          payload == null
        ) {
          if (crawlProgressTimer != null) {
            window.clearTimeout(crawlProgressTimer)
            crawlProgressTimer = null
          }
          pendingCrawlProgress = undefined
          setCrawlProgress(payload)
          return
        }
        pendingCrawlProgress = payload
        if (crawlProgressTimer != null) return
        crawlProgressTimer = window.setTimeout(() => {
          crawlProgressTimer = null
          if (pendingCrawlProgress !== undefined) {
            setCrawlProgress(pendingCrawlProgress)
            pendingCrawlProgress = undefined
          }
        }, 200)
      }),
      window.api.onPendingVersions((pend) => {
        // Updates tab needs the drop immediately so Show-temporary can keep the card in place.
        if (tabRef.current === 'pending') {
          applyPendingVersions(pend)
          return
        }
        startTransition(() => applyPendingVersions(pend))
      }),
      window.api.onDeferredVersions((def) => {
        applyDeferredVersions(def)
        // Main pushes this list in bursts; one reconcile at a time, plus one after it for the
        // pushes that arrived meanwhile (each reconcile walks the whole queue in main).
        if (reconcileInFlight) {
          reconcileAgain = true
          return
        }
        const reconcile = (): void => {
          reconcileInFlight = true
          void window.api.reconcileDownloadQueue().then((q) => {
            lastQueueStructureKey = queueStructureKey(q)
            applyQueueState(q)
          }).catch(() => {
            /* the next push or queue event brings the state */
          }).finally(() => {
            reconcileInFlight = false
            if (!reconcileAgain) return
            reconcileAgain = false
            reconcile()
          })
        }
        reconcile()
      }),
      window.api.onIncompleteList((items) => {
        setIncomplete(items)
        const ids = new Set(items.map(row => row.modelId))
        setLiveCrawlBrowse(prev => prev ? {
          ...prev, sampleModels: prev.sampleModels.filter(row => !ids.has(row.id))
        } : prev)
      }),
      window.api.onIncompleteRecheckProgress((progress) => {
        if (progress.done) {
          setIncompleteRecheckProgress(null)
          return
        }
        setIncompleteRecheckProgress({
          current: progress.current,
          total: progress.total,
          resolved: progress.resolved,
          modelId: progress.modelId
        })
      }),
      window.api.onMissingList((items) => {
        setMissing(items)
        const unavailable = new Set(items.filter(row => row.status === 'unavailable').map(row => row.modelId))
        setLiveCrawlBrowse(previous => previous ? { ...previous,
          sampleModels: previous.sampleModels.filter(row => !unavailable.has(row.id)) } : previous)
      }),
      window.api.onModelForgotten((selection) => {
        const matches = (modelId: number, versionId?: number) => modelId === selection.modelId &&
          (selection.versionId == null || versionId === selection.versionId)
        setInventory(prev => prev.filter(row => !matches(row.modelId, row.versionId)))
        setPending(prev => prev.filter(row => !matches(row.modelId, row.versionId)))
        setDeferred(prev => prev.filter(row => !matches(row.modelId, row.versionId)))
        setIncomplete(prev => prev.filter(row => !matches(row.modelId, row.resolvedVersionId)))
        setMissing(prev => prev.filter(row => !matches(row.modelId, row.versionId)))
        setExclusions(prev => prev.filter(row => !matches(row.modelId, row.versionId)))
        setLiveCrawlBrowse(prev => prev ? { ...prev, sampleModels: prev.sampleModels.filter(row => !matches(row.id, row.versionId)) } : prev)
        if (selection.versionId == null) {
          bannedPendingModelIdsRef.current.delete(selection.modelId)
          setSessionBanModelIds(prev => prev.filter(id => id !== selection.modelId))
          setSessionPauseModelIds(prev => prev.filter(id => id !== selection.modelId))
          setBannedModelIds(prev => { const next = new Set(prev); next.delete(selection.modelId); return next })
          setForgottenModelIds(prev => { const next = new Set(prev); next.delete(selection.modelId); return next })
        }
        setSessionDownloadIds(prev => prev.filter(id => id !== selection.versionId && !selection.removedVersionIds.includes(id)))
        setModelDetailTarget(prev => {
          if (!prev) return prev
          const id = prev.kind === 'library' ? prev.record.modelId : prev.modelId
          return id === selection.modelId ? null : prev
        })
      }),
      window.api.onExclusionsList((items) => {
        setExclusions(items)
        setSessionBanModelIds((prev) => collectSessionBanIds(items, prev))
        setSessionPauseModelIds((prev) => collectSessionPauseIds(items, prev))
        // Browse hides only whole-model Forget decisions; a version Forget keeps sibling versions.
        setForgottenModelIds(wholeModelForgottenIds(items))
        // Merge — never replace the full ban set from the review list alone.
        // Forget is not a Ban, so forgotten rows never enter the ban set.
        setBannedModelIds((prev) => {
          const next = new Set(prev)
          for (const i of items) {
            if (i.kind === 'bannedManual') next.add(i.modelId)
          }
          return next
        })
      }),
      window.api.onExclusionsRemoved((payload) => {
        const modelId = payload?.modelId ?? 0
        if (modelId <= 0) return
        const versionId = payload.versionId
        const kinds = payload.kinds?.length ? new Set(payload.kinds) : null
        setExclusions((prev) => {
          const next = prev.filter((i) => {
            if (i.modelId !== modelId) return true
            if (kinds && !kinds.has(i.kind)) return true
            if (versionId != null && versionId > 0 && i.versionId !== versionId) return true
            return false
          })
          return next.length === prev.length ? prev : next
        })
        if (!kinds || kinds.has('bannedManual') || kinds.has('forgotten')) {
          bannedPendingModelIdsRef.current.delete(modelId)
          setSessionBanModelIds(previous => previous.filter(id => id !== modelId))
          setBannedModelIds((prev) => {
            if (!prev.has(modelId)) return prev
            const n = new Set(prev)
            n.delete(modelId)
            return n
          })
          setForgottenModelIds((prev) => {
            if (!prev.has(modelId)) return prev
            const n = new Set(prev)
            n.delete(modelId)
            return n
          })
        }
      }),
      window.api.onHiddenTagApplyProgress((payload) => {
        const text = tagApplyText((key, vars) => translate(localeRef.current, key, vars), payload)
        if (payload.phase === 'done') {
          setBackgroundStatus(text)
          window.setTimeout(() => {
            setBackgroundStatus((prev) => (prev === text ? null : prev))
          }, 4000)
          return
        }
        setBackgroundStatus(text)
      }),
      typeof window.api.onTagFoldersReconcileProgress === 'function'
        ? window.api.onTagFoldersReconcileProgress((payload) => {
            const text = tagFoldersText((key, vars) => translate(localeRef.current, key, vars), payload)
            if (payload.phase === 'done') {
              setBackgroundStatus(text)
              window.setTimeout(() => {
                setBackgroundStatus((prev) => (prev === text ? null : prev))
              }, 4000)
              return
            }
            setBackgroundStatus(text)
          })
        : () => {},
      window.api.onDownloadQueue((q) => {
        const key = queueStructureKey(q)
        if (key !== lastQueueStructureKey) {
          lastQueueStructureKey = key
          if (progressQueueTimer != null) {
            window.clearTimeout(progressQueueTimer)
            progressQueueTimer = null
            pendingProgressQueue = null
          }
          pendingProgressRows = null
          applyQueueState(q)
          return
        }
        // Same structure — coalesce so Browse/Library are not re-rendered every IPC tick.
        // This full state is newer than any delta that is still waiting.
        pendingProgressQueue = q
        pendingProgressRows = null
        scheduleProgressFlush()
      }),
      typeof window.api.onDownloadProgress === 'function'
        ? window.api.onDownloadProgress((delta) => {
            pendingProgressRows ??= new Map()
            for (const row of delta.items) pendingProgressRows.set(row.id, row)
            scheduleProgressFlush()
          })
        : () => {},
      typeof window.api.onDownloadSessionComplete === 'function'
        ? window.api.onDownloadSessionComplete((payload) => {
            const ids = payload?.versionIds ?? []
            if (ids.length) noteSessionDownloads(ids)
            const count = payload?.sessionDownloadCount
            if (count != null && Number.isSafeInteger(count) && count >= 0) {
              setSessionYieldCount(prev => Math.max(prev, count))
            }
          })
        : () => {},
      window.api.onScanComplete(() => {
        if (!startupReadyRef.current) return
        setBrowseGalleryAwaiting(false)
        void window.api.getBrowseGallery().then((gallery) => {
          // Quiet (👁): keep gallery empty for a light UI — use Show Browse snapshot to review.
          if (gallery && updateBrowseOnCrawlRef.current) {
            browseResetPendingRef.current = false
            setLiveCrawlBrowse(gallery)
          }
        })
        void refreshAfterScan()
      }),
      window.api.onBrowsePreviewPref(({ modelId, versionId, previewUrl }) => {
        if (!startupReadyRef.current) return
        setLiveCrawlBrowse((prev) => patchBrowseModelPreview(prev, modelId, versionId, previewUrl))
      })
    ]
    return () => {
      if (progressQueueTimer != null) window.clearTimeout(progressQueueTimer)
      if (versionScanProgressTimer != null) window.clearTimeout(versionScanProgressTimer)
      if (activityFlushTimer != null) window.clearTimeout(activityFlushTimer)
      if (crawlProgressTimer != null) window.clearTimeout(crawlProgressTimer)
      if (inventoryRefreshTimer != null) window.clearTimeout(inventoryRefreshTimer)
      if (browseResetTimerRef.current != null) {
        window.clearTimeout(browseResetTimerRef.current)
        browseResetTimerRef.current = null
      }
      browseResetPendingRef.current = false
      unsubs.forEach((u) => u())
    }
  }, [refreshAfterScan, refreshInventoryDelta, withBusy, applyPendingVersions, applyDeferredVersions, noteSessionDownloads])

  // Pending means `=== true`; until the dialog's save lands, previews are blurred whatever
  // blurPreviews holds, and the language chosen in the open dialog applies to the whole UI.
  const firstRunPending = settings?.firstRunPending === true
  const firstRunOpen = firstRunPending && startupReady && !firstRunClosed
  const liveLocale = firstRunOpen ? firstRunLocale : null
  useEffect(() => {
    if (!settings) return
    const pendingBlur = settings.firstRunPending === true
    applyAppearanceToDocument(document, appearanceFromSettings(pendingBlur || liveLocale
      ? { ...settings, blurPreviews: settings.blurPreviews || pendingBlur, locale: liveLocale ?? settings.locale }
      : settings))
  }, [settings, liveLocale])

  // Settings "Reduce animations" (absent = off) sets html.reduce-motion (components.css).
  const reduceAnimations = settings?.reduceAnimations === true
  useEffect(() => {
    document.documentElement.classList.toggle('reduce-motion', reduceAnimations)
  }, [reduceAnimations])

  // Animations pause while main reports the window hidden or minimized (html.app-hidden).
  useEffect(() => {
    const off = window.api.onWindowVisibility?.((hidden) => applyAppHidden(document.documentElement, hidden))
    return () => {
      off?.()
      applyAppHidden(document.documentElement, false)
    }
  }, [])

  useEffect(() => {
    if (!settings?.nightMode) {
      setCrawlPageMeta(null)
    }
  }, [settings?.nightMode])

  const concealedTags = settings?.concealedTags
  const showConcealedTags = settings?.showConcealedTags === true
  // Hidden tags (Tag folders ×) are left out of every tag suggestion list unless "Show hidden tags" is on.
  const tagSuggestions = useMemo(() => {
    const all = collectTagSuggestions({
      inventoryRecords: inventory,
      tagRules
    })
    return visibleTags(all, makeTagVisibility(concealedTags, showConcealedTags))
  }, [inventory, tagRules, concealedTags, showConcealedTags])

  const crawlScanning = status === 'scanning' || status === 'checking'
  const suppressIdlePipeline =
    !startupReady ||
    Boolean(busy) ||
    Boolean(backgroundStatus) ||
    crawlScanning

  const nextScanLabel = useMemo(() => {
    if (!settings?.nightMode) return null
    if (!scheduleInfo?.nextScanAt || status !== 'idle' || crawlScanning) return null
    const loc = settings?.locale ?? 'en'
    const ms = new Date(scheduleInfo.nextScanAt).getTime() - Date.now()
    if (ms <= 0) return translate(loc, 'app.nextScanSoon')
    const min = Math.ceil(ms / 60_000)
    if (min < 60) return translate(loc, 'app.nextScanMin', { min })
    const h = Math.floor(min / 60)
    const rm = min % 60
    return rm > 0
      ? translate(loc, 'app.nextScanHoursMin', { h, min: rm })
      : translate(loc, 'app.nextScanHours', { h })
  }, [scheduleInfo, status, crawlScanning, settings?.locale, settings?.nightMode])

  const awaitingVersionIds = useMemo(
    () => new Set(deferred.map((d) => d.versionId)),
    [deferred]
  )

  const newLibraryCount = useMemo(() => {
    if (tab === 'gallery' || !startupReady) return 0
    const seen = libraryBadgeSeenRef.current
    let count = 0
    for (const id of sessionDownloadIds) {
      if (!seen.has(id)) count++
    }
    return count
  }, [sessionDownloadIds, tab, startupReady, libraryBadgeTick])

  const enabledRuleNames = useMemo(
    () => watchRules.filter((r) => r.enabled).map((r) => r.name),
    [watchRules]
  )

  const saveSettings = useCallback(async (partial: AppSettingsSave) => {
    const turningQuiet =
      partial.updateBrowseOnCrawl === false && (settings?.updateBrowseOnCrawl ?? false) === true
    // Main replies { settings, warnings }. A refused or failed write still rejects here, after
    // the unchanged server settings are applied, so callers never act on a change that was not stored.
    const result = await window.api.saveSettings(partial)
    if (result?.settings) applyServerSettings(result.settings)
    const notSaved = storageNotSavedCode(result?.warnings)
    if (notSaved) throw new Error(notSavedMessage(result?.settings?.locale ?? settings?.locale ?? 'en', notSaved))
    // Quiet harvest: drop mounted cards so the renderer stays light.
    if (turningQuiet) {
      setAllowQuietBrowseCards(false)
      setLiveCrawlBrowse(null)
    }
    // Paths may point at a live drive again after Settings edit.
    if (
      partial.loraOutputFolder !== undefined ||
      partial.checkpointOutputFolder !== undefined ||
      partial.loraFolder !== undefined ||
      partial.checkpointFolder !== undefined
    ) {
      setStorageOffline(false)
      setStorageOfflineMessage(null)
      clearActionError()
    }
  }, [settings?.updateBrowseOnCrawl, settings?.locale, applyServerSettings, clearActionError])

  /** Settings' save queue also gets the server settings after the save (or newer ones). */
  const saveSettingsFromSettingsTab = useCallback(
    async (partial: AppSettingsSave): Promise<AppSettingsPublic | undefined> => {
      await saveSettings(partial)
      return serverSettingsRef.current ?? undefined
    },
    [saveSettings]
  )

  // Favorites come from the store only; a star toggle saves the store list (so an id Forget removed
  // in main never comes back). The one-time localStorage import waits for the boot handshake: an early
  // settings:save started the scheduler before it.
  const { ids: eaFavoriteIds, toggle: toggleEaFavorite } = useEaFavorites({
    storeIds: settings?.eaFavoriteModelIds,
    // Not on the boot-failure path (settings missing would look like "the store has no list").
    ready: startupReady && settings !== null,
    save: saveSettings
  })

  // With Preserve filters on, the page prefs are stored in main and restored at the next start,
  // without the page searches (session only), so typing a search writes nothing.
  const persistedViewPrefs = useMemo<PersistedViewPrefs>(
    () =>
      withoutSessionOnlyViewPrefs({
        library: libraryViewPrefs,
        browse: browseViewPrefs,
        missing: missingViewPrefs,
        pending: pendingViewPrefs,
        awaiting: awaitingViewPrefs,
        incomplete: incompleteViewPrefs
      }),
    [libraryViewPrefs, browseViewPrefs, missingViewPrefs, pendingViewPrefs, awaitingViewPrefs, incompleteViewPrefs]
  )
  useViewPrefsPersistence({
    enabled: PERSIST_VIEW_PREFS && settings?.preserveFilters === true,
    ready: startupReady,
    prefs: persistedViewPrefs,
    initialStored: storedViewPrefsRef.current,
    save: (prefs) => window.api.saveViewPrefs?.(prefs)
  })

  const onBanFunctionModeChange = useCallback(
    (enabled: boolean) => {
      void saveSettings({ banFunctionMode: enabled })
    },
    [saveSettings]
  )

  const onFastTagModeChange = useCallback(
    (enabled: boolean) => {
      void saveSettings({ fastTagMode: enabled })
    },
    [saveSettings]
  )

  const onLibraryExcludedTagsChange = useCallback(
    async (tags: string[]) => {
      await saveSettings({ libraryExcludedTags: tags })
    },
    [saveSettings]
  )

  const onBrowseViewPrefsChange = useCallback((prefs: BrowseViewPrefs) => {
    // With Preserve filters on Browse reports its prefs into the page view store itself (App follows the entry to
    // store it); this callback only handles Preserve filters off: Hide awaiting is saved in settings.
    if (settings?.preserveFilters) return
    // SearchBrowsePanel reports its initial/current filters after render. Only a
    // user change needs persistence; saving an unchanged value creates an IPC /
    // settings update / render loop (and re-runs scheduler checks on every save).
    const savedHideAwaiting = settings?.hideAwaitingAccess
    if (savedHideAwaiting !== undefined && prefs.hideAwaitingAccess !== savedHideAwaiting) {
      void saveSettings({ hideAwaitingAccess: prefs.hideAwaitingAccess })
    }
  }, [settings?.preserveFilters, settings?.hideAwaitingAccess, saveSettings])

  const foldersConfigured = settings
    ? hasAllOutputFolders(settings.loraOutputFolder, settings.checkpointOutputFolder)
    : false
  const outputFoldersReady = foldersConfigured && !storageOffline

  const promptOutputFolders = (loc: AppLocale = settings?.locale ?? 'en') => {
    // Offline: the banner says it; otherwise an action error toast.
    if (storageOffline) setStorageOfflineMessage(translate(loc, 'app.outputDriveMissing'))
    else showActionError(translate(loc, 'app.needOutputFolders'))
    setTab('settings')
  }

  const setNightMode = async (enabling: boolean): Promise<boolean> => {
    if (!settings) return false
    if (enabling && storageOffline) {
      promptOutputFolders()
      return false
    }
    if (enabling && !foldersConfigured) {
      promptOutputFolders()
      return false
    }
    // Main sets the legacy nightDownloadAll when Night mode goes on (settings-store).
    const partial: AppSettingsSave = { nightMode: enabling }
    // Default only when interval is Off — never override a user-chosen value.
    if (enabling && settings.scanIntervalMinutes <= 0) {
      partial.scanIntervalMinutes = 60
    }
    await saveSettings(partial)
    setBrowseGalleryAwaiting(enabling && watchRules.some((r) => r.enabled))
    return true
  }

  const toggleNightMode = async () => {
    if (!settings) return
    await setNightMode(!settings.nightMode)
  }

  const refreshDownloadQueueState = async () => {
    try {
      const q = await window.api.getDownloadQueue()
      setDownloadQueueState(q)
      setStatus(await window.api.getScanStatus())
    } catch {
      /* queue broadcast may have already updated state */
    }
  }

  /** Header Auto / Manual and Settings → Queue mode; Auto reconciles the queue (never resumes it). */
  const setQueueMode = async (manual: boolean) => {
    if (!settings) return
    await saveSettings({ manualQueueMode: manual })
    if (!manual) {
      try {
        const q = await window.api.reconcileDownloadQueue()
        setDownloadQueueState(q)
      } catch {
        await refreshDownloadQueueState()
      }
    } else {
      await refreshDownloadQueueState()
    }
  }

  /**
   * Header ⏸ and Settings → Downloads paused (checked = paused); the stored key is crawlAutoDownload.
   * The wanted state shows at once and every click counts while main is busy; one save runs at a time and
   * the last wanted state is saved after it (callers during a save share its promise). A failed save shows the stored
   * state again.
   */
  const setDownloadsPaused = (paused: boolean): Promise<void> => {
    if (!settings) return Promise.resolve()
    pauseWantedRef.current = paused
    setDownloadsPauseWanted(paused)
    if (pauseSaveRef.current) return pauseSaveRef.current
    const run = (async () => {
      let saved: boolean | null = null
      try {
        while (pauseWantedRef.current !== null && pauseWantedRef.current !== saved) {
          const target: boolean = pauseWantedRef.current
          await saveSettings({ crawlAutoDownload: !target })
          saved = target
          setForcedNotice(null)
        }
      } finally {
        pauseWantedRef.current = null
        pauseSaveRef.current = null
        setDownloadsPauseWanted(null)
      }
      await refreshDownloadQueueState()
    })()
    pauseSaveRef.current = run
    return run
  }

  const toggleBlurPreviews = async () => {
    if (!settings) return
    await saveSettings({ blurPreviews: !settings.blurPreviews })
  }

  /**
   * Every close of the first-run dialog (a user action; never an unmount) saves what it shows in
   * one save. A failed save keeps `firstRunPending` (blur stays forced, the dialog returns at the next start).
   */
  const closeFirstRun = useCallback(async (choice: FirstRunChoice) => {
    try {
      await saveSettings({
        locale: choice.locale,
        contentFilter: choice.contentFilter,
        blurPreviews: choice.blurPreviews,
        firstRunPending: false
      })
    } catch {
      // In the language the user chose; the UI itself goes back to the stored one.
      showActionError(translate(choice.locale, 'firstRun.notSaved'))
    }
    setFirstRunClosed(true)
    setFirstRunLocale(null)
  }, [saveSettings, showActionError])

  /** The quick-start × closes the banner for good (one save; a failed save shows it again at the next start). */
  const hideQuickStart = () => {
    setQuickStartClosed(true)
    void saveSettings({ quickStartHidden: true }).catch(() => {})
  }

  const toggleBrowseLiveGrid = async () => {
    if (!settings) return
    const next = !(settings.updateBrowseOnCrawl ?? false)
    if (!next) {
      setAllowQuietBrowseCards(false)
      setLiveCrawlBrowse(null)
    }
    await saveSettings({ updateBrowseOnCrawl: next })
    if (next) {
      const gallery = await window.api.getBrowseGallery()
      if (gallery && updateBrowseOnCrawlRef.current) {
        browseResetPendingRef.current = false
        setLiveCrawlBrowse(gallery)
      }
    }
  }

  const applyBrowseSnapshot = useCallback(
    async (gallery: WatchRuleTestResult) => {
      setAllowQuietBrowseCards(true)
      browseResetPendingRef.current = false
      setLiveCrawlBrowse(gallery)
      setBrowseGalleryAwaiting(false)
      // Snapshot means leave quiet mode — turn the 👁 off (live Browse updates).
      if (settings && settings.updateBrowseOnCrawl === false) {
        await saveSettings({ updateBrowseOnCrawl: true })
      }
    },
    [settings, saveSettings]
  )

  // Clear queue asks first. The clear removes every row; the message names how many are not finished
  // (queued, downloading, failed, deferred: not 'done' / 'skipped'), read from the queue while the confirm is open.
  const requestClearDownloadQueue = () => setClearQueueConfirmOpen(true)

  const clearDownloadQueue = async () => {
    setClearQueueBusy(true)
    try {
      const result = await window.api.clearDownloadQueue()
      setDownloadQueueState(result.queue)
      applyServerSettings(result.settings)
      setStatus(await window.api.getScanStatus())
    } catch (err) {
      showActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setClearQueueBusy(false)
    }
  }

  const toggleWindowFullscreen = async () => {
    try {
      setWindowFullscreen(await window.api.toggleFullscreen())
    } catch {
      /* ignore */
    }
  }

  const saveTagRules = useCallback(async (rules: TagFolderRule[]) => {
    const result = await window.api.saveTagRules(rules)
    const notSaved = storageNotSavedCode(result?.warnings)
    if (notSaved) throw new Error(notSavedMessage(localeRef.current, notSaved))
    const next = result.rules
    setTagRules(next)
    const hasCustomPath = next.some((r) => r.customAssignment && r.folderPath.trim())
    try {
      // Import models from custom assignment folders (incl. subfolders, no swarm required).
      const inv = await window.api.getInventory(
        hasCustomPath
          ? { syncDisk: true, diskImportOnly: true, skipHashBackfill: true }
          : { syncDisk: false }
      )
      noteFullInventoryRevision(inventoryRevisionRef, inv)
      setInventory((prev) => mergeInventoryPreserveIdentity(prev, inv.items))
    } catch {
      /* ignore */
    }
  }, [])

  const saveWatchRules = useCallback(async (rules: WatchRule[]) => {
    watchRulesSaveKeepsCardsRef.current = rules.some((r) => r.enabled)
    let next: WatchRule[]
    try {
      const result = await window.api.saveWatchRules(rules)
      const notSaved = storageNotSavedCode(result?.warnings)
      if (notSaved) throw new Error(notSavedMessage(localeRef.current, notSaved))
      next = result.rules
    } finally {
      watchRulesSaveKeepsCardsRef.current = false
    }
    setWatchRules(next)
    const anyEnabled = next.some((r) => r.enabled)
    if (!anyEnabled && browseResetPendingRef.current) {
      browseResetPendingRef.current = false
      setLiveCrawlBrowse(null)
    }
    if (!anyEnabled) {
      setBrowseGalleryAwaiting(false)
      setCrawlProgress(null)
    } else if (settings?.nightMode) {
      setBrowseGalleryAwaiting(true)
    }
  }, [settings?.nightMode])

  const markBrowseModelBan = useCallback(
    (
      modelId: number,
      banned: boolean,
      stub?: {
        name?: string
        versionId?: number
        type?: string
        baseModel?: string
        creator?: string
        previewUrl?: string
        pageUrl?: string
        tags?: string[]
      }
    ) => {
      const versionId = stub?.versionId && stub.versionId > 0 ? stub.versionId : 0
      const otherVersionBans = !versionId && !banned
        ? new Set(exclusionsRef.current.filter(row => row.kind === 'excludedVersion').map(row => row.versionId))
        : new Set<number | undefined>()
      // Whole-model ban still tracks modelId; version-scoped exclude does not.
      if (!versionId) {
        setBannedModelIds((prev) => {
          const next = new Set(prev)
          if (banned) next.add(modelId)
          else next.delete(modelId)
          return next
        })
        if (banned) {
          bannedPendingModelIdsRef.current.add(modelId)
          setSessionBanModelIds((prev) => (prev.includes(modelId) ? prev : [...prev, modelId]))
        } else {
          bannedPendingModelIdsRef.current.delete(modelId)
          setSessionBanModelIds(previous => previous.filter(id => id !== modelId))
        }
      }
      startTransition(() => {
        setLiveCrawlBrowse((prev) => {
          if (!prev?.sampleModels?.length) {
            return prev
          }
          let changed = false
          const sampleModels = prev.sampleModels.map((m) => {
            if (m.id !== modelId) return m
            if (versionId > 0 && m.versionId !== versionId) return m
            const nextBanned = banned || (!versionId && otherVersionBans.has(m.versionId))
            if (m.isBanned === nextBanned) return m
            changed = true
            return { ...m, isBanned: nextBanned }
          })
          if (!changed) return prev
          return { ...prev, sampleModels }
        })
      })
    },
    []
  )

  const seedBrowseModels = useCallback((models: WatchRuleTestModel[]) => {
    if (!models.length) return
    setLiveCrawlBrowse((prev) => {
      if (!prev?.sampleModels?.length) {
        return {
          sampleModels: models,
          pageSize: models.length,
          currentPage: 1,
          nextCursor: null,
          totalItems: models.length,
          tagsInResults: aggregateResultTags(models),
          baseModelsInResults: [...new Set(models.map((m) => m.baseModel).filter(Boolean))],
          enums: prev?.enums ?? {
            modelTypes: [],
            baseModels: [],
            sortOptions: []
          },
          crawlSource: 'night'
        }
      }
      const byKey = new Map(
        prev.sampleModels.map((m) => [browseModelDedupeKey(m), m] as const)
      )
      let changed = false
      for (const m of models) {
        const key = browseModelDedupeKey(m)
        const existing = byKey.get(key)
        if (!existing) {
          byKey.set(key, m)
          changed = true
          continue
        }
        const merged = preferBrowseModel(existing, m)
        if (merged !== existing) {
          byKey.set(key, merged)
          changed = true
        }
      }
      if (!changed) return prev
      const sampleModels = [...prev.sampleModels]
      const seen = new Set(sampleModels.map((m) => browseModelDedupeKey(m)))
      for (const m of models) {
        const key = browseModelDedupeKey(m)
        if (seen.has(key)) {
          const idx = sampleModels.findIndex((x) => browseModelDedupeKey(x) === key)
          if (idx >= 0) sampleModels[idx] = byKey.get(key)!
          continue
        }
        sampleModels.push(byKey.get(key)!)
        seen.add(key)
      }
      return {
        ...prev,
        sampleModels,
        totalItems: sampleModels.length,
        tagsInResults: aggregateResultTags(sampleModels)
      }
    })
  }, [])

  const jumpToGallery = useCallback((modelId: number, modelName?: string) => {
    // Show List / Open in Library — pin model under All models, never Session.
    setTab('gallery', {
      before: () => {
        setPreferLibrarySession(false)
        setGalleryFocusModelId(modelId)
        setGalleryFocusModelName(modelName ?? null)
        setModelDetailTarget(null)
      }
    })
  }, [setTab])

  const openModelDetail = useCallback((target: ModelDetailTarget) => {
    // The panel under the page becomes inert (focus falls to <body>); closing gives the focus back.
    const active = document.activeElement
    if (!detailOpenerRef.current && active instanceof HTMLElement && active !== document.body) detailOpenerRef.current = active
    // Save scroll position so the back button returns to the exact spot, not the top.
    const el = contentRef.current
    if (el) {
      galleryScrollBeforeDetailRef.current = el.scrollTop
      // Overlay is positioned at the top of the scrollable content — scroll there first.
      el.scrollTop = 0
      window.requestAnimationFrame(() => {
        el.scrollTop = 0
      })
    }
    setModelDetailTarget(target)
  }, [])

  const closeModelDetail = useCallback(() => {
    setModelDetailTarget(null)
    // Model Details opens as an overlay on top of the current tab — the tab doesn't change.
    // Restore scroll position directly since tab-change effects don't fire for overlay close.
    if (galleryScrollBeforeDetailRef.current != null && contentRef.current) {
      const target = galleryScrollBeforeDetailRef.current
      const el = contentRef.current
      el.scrollTop = target
      window.requestAnimationFrame(() => {
        el.scrollTop = target
      })
    }
    galleryScrollBeforeDetailRef.current = null
  }, [])

  const openTagFolders = useCallback(
    (
      tag: string,
      returnTo?: TagFoldersReturnTo | null
    ) => {
      // When opening from Model Details, keep galleryScrollBeforeDetailRef for the eventual close.
      // Detail overlay is scrolled to top — do not overwrite the gallery scroll with 0.
      if (!modelDetailTarget && contentRef.current) {
        savedScrollRef.current = contentRef.current.scrollTop
      }
      const nextReturnTo: TagFoldersReturnTo | null = returnTo
        ? returnTo
        : modelDetailTarget
          ? { kind: 'modelDetail', target: modelDetailTarget, previousTab: tab }
          : null
      setTab('tags', {
        returnTo: nextReturnTo,
        before: () => {
          if (modelDetailTarget) detailClosingToTagFoldersRef.current = true
          setModelDetailTarget(null)
          setTagsFocusSearch(tag)
        }
      })
    },
    [modelDetailTarget, tab, setTab]
  )

  const returnFromTagFolders = useCallback(() => {
    const ret = tagFoldersReturnTo
    if (!ret) {
      setTab('gallery', { returnTo: null, before: () => setTagsFocusSearch(null) })
      return
    }
    // Indicate that the next tab-switch effect should restore the saved scroll position.
    const leave = (extra?: () => void) => () => {
      setTagsFocusSearch(null)
      restoreScrollRef.current = true
      extra?.()
    }
    if (ret.kind === 'modelDetail') {
      const target = ret.target
      setTab(ret.previousTab, {
        returnTo: null,
        before: leave(() => {
          // The page comes back; closing it later gives the focus to the opener of the first opening.
          detailOpenerRef.current = tagFoldersDetailOpenerRef.current
          tagFoldersDetailOpenerRef.current = null
          if (target.kind === 'library') {
            const fresh = inventory.find((r) => r.versionId === target.record.versionId)
            setModelDetailTarget(
              fresh ? { ...target, record: fresh, siblingRecords: undefined } : target
            )
          } else {
            setModelDetailTarget(target)
          }
        })
      })
      return
    }
    // Library stayed laid out under Tag folders overlay — restore tab only (no search/pin).
    const back: Tab = ret.kind === 'missing' || ret.kind === 'awaiting' || ret.kind === 'pending' ? ret.kind : 'gallery'
    setTab(back, { returnTo: null, before: leave() })
  }, [tagFoldersReturnTo, inventory, setTab])

  const clearGalleryFocusModel = useCallback(() => {
    setGalleryFocusModelId(null)
    setGalleryFocusModelName(null)
  }, [])
  const clearGalleryFocusTag = useCallback(() => setGalleryFocusCivitaiTag(null), [])

  /** Badge must match what New Versions actually lists (hide already-owned version rows). */
  const ownedVersionIds = useMemo(
    () => new Set(inventory.map((r) => r.versionId)),
    [inventory]
  )

  /** Updates already handled this session — exclude so badge does not bounce done→inventory lag. */
  const pendingBadgeCount = useMemo(() => {
    void queueStructureKeyForBadge
    void sessionYieldCount
    const inPipeline = new Set<number>()
    for (const item of getDownloadQueueSnapshot().items) {
      if (item.versionId <= 0) continue
      if (
        item.status === 'queued' ||
        item.status === 'downloading' ||
        item.status === 'done'
      ) {
        inPipeline.add(item.versionId)
      }
    }
    // The offers Updates hides (Always update, in the strip) are the in-pipeline ones, never counted here.
    const n = countPendingBadgeOffers(pending, {
      ownedVersionIds,
      inPipelineVersionIds: inPipeline,
      completedVersionIds: sessionCompletedVersionIdsRef.current,
      bannedModelIds
    })
    return n || undefined
  }, [pending, ownedVersionIds, queueStructureKeyForBadge, bannedModelIds, sessionYieldCount])

  // A new pending list mostly has the same skipped / offered ids — Browse keeps the sets then.
  const skippedPendingVersionIds = useSameContent(useMemo(() => {
    const ids = new Set<number>()
    for (const p of pending) {
      // Per-version Skip only (not Forget) — Browse “Show skipped” and auto-queue gates.
      if (p.skipped && !p.forgotten && p.versionId > 0) ids.add(p.versionId)
    }
    return ids
  }, [pending]), sameSet)

  /** Individual version bans are independent from temporary Updates skips. */
  const bannedVersionIds = useMemo(() => {
    const ids = new Set<number>()
    for (const row of exclusions) {
      if (row.kind === 'excludedVersion' && row.versionId && row.versionId > 0) ids.add(row.versionId)
    }
    return ids
  }, [exclusions])

  /** Active Updates offers — Browse hides these unless Show updates is on. */
  const pendingUpdateVersionIds = useSameContent(useMemo(() => {
    const ids = new Set<number>()
    for (const p of pending) {
      if (!p.skipped && !p.forgotten && p.versionId > 0 && !ownedVersionIds.has(p.versionId)) {
        ids.add(p.versionId)
      }
    }
    return ids
  }, [pending, ownedVersionIds]), sameSet)

  const pendingOwnedInventory = useMemo(() => {
    const ids = new Set(pending.map((p) => p.modelId))
    if (!ids.size) return [] as InventoryRecord[]
    return inventory.filter((r) => ids.has(r.modelId))
  }, [pending, inventory])

  /** Owned modelIds for immediate Browse → Updates sync (with pack fixup, same as Browse badge). */
  const ownedModelIdsForSync = useMemo(() => {
    const ids = new Set<number>()
    for (const r of inventory) {
      if (r.modelId > 0) ids.add(r.modelId)
    }
    // Pack pages: owning any versionId on a Browse card marks that modelId as owned,
    // even if the library row still has a stale/missing modelId.
    const gallery = liveCrawlBrowse?.sampleModels
    if (gallery?.length) {
      for (const m of gallery) {
        if (m.id > 0 && (m.hasOwnedVersion || (m.versionId > 0 && ownedVersionIds.has(m.versionId)))) {
          ids.add(m.id)
        }
      }
    }
    return ids
  }, [inventory, liveCrawlBrowse?.sampleModels, ownedVersionIds])

  /** VersionIds already pushed via pending:syncBrowse this session — never resend. */
  const browseUpdateSyncSentRef = useRef<Set<number>>(new Set())

  // Immediate Browse → Updates: Browse badge ("Update") is computed from owned modelIds,
  // but Updates rows need pending_versions rows. Push owned-model newer versions seen in
  // the Browse gallery (incl. search pack extras merged into liveCrawlBrowse) to main
  // without waiting for the Library scan cooldown or crawl position.
  useEffect(() => {
    if (!startupReady) return
    const gallery = liveCrawlBrowse?.sampleModels
    if (!gallery?.length) return
    if (typeof window.api.syncBrowseUpdates !== 'function') return
    const pendingIds = new Set(pending.map((p) => p.versionId).filter((id) => id > 0))
    const candidates: typeof gallery = []
    for (const m of gallery) {
      if (!m || m.id <= 0 || !(m.versionId > 0)) continue
      if (m.inInventory || ownedVersionIds.has(m.versionId)) continue
      if (!ownedModelIdsForSync.has(m.id)) continue
      if (pendingIds.has(m.versionId)) continue
      if (m.isBanned || bannedModelIds.has(m.id)) continue
      if (skippedPendingVersionIds.has(m.versionId)) continue
      if (bannedVersionIds.has(m.versionId)) continue
      if (browseUpdateSyncSentRef.current.has(m.versionId)) continue
      candidates.push(m)
    }
    if (!candidates.length) return
    const batch = candidates.slice(0, 100)
    for (const m of batch) browseUpdateSyncSentRef.current.add(m.versionId)
    if (browseUpdateSyncSentRef.current.size > 5000) {
      browseUpdateSyncSentRef.current = new Set(batch.map((m) => m.versionId))
    }
    const timer = window.setTimeout(() => {
      void window.api.syncBrowseUpdates(batch).catch(() => {
        /* main not ready — Library scan covers these in background */
      })
    }, 800)
    return () => window.clearTimeout(timer)
  }, [
    startupReady,
    liveCrawlBrowse?.sampleModels,
    inventory,
    pending,
    ownedVersionIds,
    ownedModelIdsForSync,
    bannedModelIds,
    skippedPendingVersionIds,
    bannedVersionIds
  ])

  // Browse was unmounted / gallery updates skipped while away — refresh snapshot when returning.
  useEffect(() => {
    if (!startupReady) return
    if (tab !== 'watch') return
    if (!(settings?.updateBrowseOnCrawl ?? false)) return
    let cancelled = false
    void window.api.getBrowseGallery().then((gallery) => {
      if (cancelled || !gallery) return
      const replace = browseResetPendingRef.current
      browseResetPendingRef.current = false
      setLiveCrawlBrowse((prev) => {
        if (replace || !prev?.sampleModels?.length) return gallery
        // Merge — never wipe pack sibling cards that live UI still has if main snapshot is thinner.
        const fromGallery = new Map(
          gallery.sampleModels.map((m) => [browseModelDedupeKey(m), m] as const)
        )
        const seen = new Set<string>()
        const merged: typeof gallery.sampleModels = []
        for (const m of prev.sampleModels) {
          const key = browseModelDedupeKey(m)
          seen.add(key)
          const g = fromGallery.get(key)
          if (!g) {
            merged.push(m)
            continue
          }
          merged.push({
            ...m,
            ...g,
            // Keep richer live metadata when snapshot is sparse
            name: g.name || m.name,
            versionName: g.versionName || m.versionName,
            tags: g.tags?.length ? g.tags : m.tags,
            previewUrl: g.previewUrl || m.previewUrl,
            previewUrls: g.previewUrls?.length ? g.previewUrls : m.previewUrls,
            isBanned: g.isBanned,
            inInventory: g.inInventory
          })
        }
        for (const g of gallery.sampleModels) {
          const key = browseModelDedupeKey(g)
          if (seen.has(key)) continue
          merged.push(g)
          seen.add(key)
        }
        return {
          ...gallery,
          sampleModels: merged,
          totalItems: merged.length,
          tagsInResults: aggregateResultTags(merged)
        }
      })
    })
    return () => {
      cancelled = true
    }
  }, [tab, settings?.updateBrowseOnCrawl])

  const retryDeferred = useStableCallback(async () => {
    try {
      clearActionError()
      const result = await window.api.retryAllDeferred()
      setDownloadQueueState(result.queue)
      applyDeferredVersions(result.deferred)
    } catch (err) {
      showActionError(err instanceof Error ? err.message : String(err))
    }
  })

  // Stable props for the memo'd Browse page.
  const openMissingSession = useCallback(() => {
    setMissingJumpSideFilter({ type: 'sessionBanPause' })
    setTab('missing')
  }, [setTab])
  const hasSettings = settings != null
  const hideAwaitingAccess = settings?.hideAwaitingAccess
  const browseDefaults = useMemo(
    () => (hasSettings ? { hideAwaitingAccess } : undefined),
    [hasSettings, hideAwaitingAccess]
  )

  const startDownloads = useStableCallback(async () => {
    if (!settings || !hasAllOutputFolders(settings.loraOutputFolder, settings.checkpointOutputFolder)) {
      promptOutputFolders()
      return
    }
    try {
      clearActionError()
      // Same as header Resume: keep harvest auto-queueing + downloading in the background.
      if (settings.crawlAutoDownload === false) {
        await saveSettings({ crawlAutoDownload: true })
      }
      const state = await window.api.startDownloads()
      setDownloadQueueState(state)
      setStatus(await window.api.getScanStatus())
    } catch (err) {
      const t: TranslateFn = (key, vars) => translate(locale, key, vars)
      showActionError(ipcErrorText(t, locale, err))
    }
  })

  const repairLibraryPreviews = useCallback(async () => {
    if (previewRepairActive || !inventory.length) return
    const loc = settings?.locale ?? 'en'
    setPreviewRepairActive(true)
    setSyncProgress({
      phase: 'preview',
      current: 0,
      total: inventory.length,
      modelName: inventory[0]?.modelName ?? '…',
      ...busyAction('previewStart')
    })
    try {
      clearActionError()
      const result = await window.api.getInventory({
        repairPreviews: true,
        syncDisk: false
      })
      noteFullInventoryRevision(inventoryRevisionRef, result)
      startTransition(() => {
        setInventory((prev) => mergeInventoryPreserveIdentity(prev, result.items))
      })
      const ratingCount = result.repairedRatings ?? 0
      if (result.repairedPreviews > 0 || ratingCount > 0) {
        const parts: string[] = []
        if (result.repairedPreviews > 0) {
          parts.push(translate(loc, 'app.previewsRestored', { count: result.repairedPreviews }))
        }
        if (ratingCount > 0) {
          parts.push(translate(loc, 'app.ratingsRestored', { count: ratingCount }))
        }
        setSyncMessage(parts.join(' · '))
      } else {
        setSyncMessage(translate(loc, 'gallery.repairPreviewsNone'))
      }
    } catch (err) {
      showActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setPreviewRepairActive(false)
      setSyncProgress(null)
    }
  }, [inventory, previewRepairActive, settings?.locale, showActionError, clearActionError])

  const scanLibraryVersions = async () => {
    setVersionScanning(true)
    setVersionScanProgress(null)
    try {
      await window.api.scanLibraryVersions()
      // Pending updates arrive via pending:versions — avoid full inventory refresh here.
      await refreshAfterScan()
    } finally {
      setVersionScanning(false)
      setVersionScanProgress(null)
    }
  }

  const refreshQueueOnly = useCallback(async () => {
    try {
      const q = await window.api.getDownloadQueue()
      setDownloadQueueState(q)
    } catch {
      /* keep existing queue */
    }
  }, [])

  // A failed read keeps the list, shows one error toast and ends the first-load skeleton.
  const refreshIncomplete = useCallback(async () => {
    try {
      const items = await window.api.getIncomplete()
      setIncomplete(items)
      markListLoaded('incomplete')
    } catch (err) {
      markListLoaded('incomplete')
      notify.error(
        translate(localeRef.current, 'incompleteTab.readFailed', {
          message: err instanceof Error ? err.message : String(err)
        }),
        { id: INCOMPLETE_READ_TOAST }
      )
    }
  }, [markListLoaded, notify])

  const incompleteRecheckBusy = incompleteRecheckProgress != null
  const incompleteRecheckBusyRef = useRef(false)
  incompleteRecheckBusyRef.current = incompleteRecheckBusy

  const startIncompleteRecheck = useCallback(async () => {
    if (incompleteRecheckBusyRef.current) return
    setIncompleteRecheckProgress({ current: 0, total: 0, resolved: 0 })
    try {
      const result = await window.api.recheckIncomplete()
      if (result.items) setIncomplete(result.items)
      else setIncomplete(await window.api.getIncomplete())
    } catch {
      try {
        setIncomplete(await window.api.getIncomplete())
      } catch {
        /* keep list */
      }
    } finally {
      setIncompleteRecheckProgress(null)
    }
  }, [])

  const refreshMissingExclusions = useCallback(async () => {
    const [missingItems, exclusionItems, banned] = await Promise.all([
      window.api.getMissing(),
      window.api.getExclusions(),
      window.api.getBannedModels()
    ])
    setMissing(missingItems)
    setExclusions(exclusionItems)
    setSessionBanModelIds((prev) => collectSessionBanIds(exclusionItems, prev))
    setSessionPauseModelIds((prev) => collectSessionPauseIds(exclusionItems, prev))
    setBannedModelIds(new Set(banned.map((b) => b.modelId).filter((id) => id > 0)))
    setForgottenModelIds(wholeModelForgottenIds(exclusionItems))
  }, [])

  const removePendingVersionLocal = useCallback((versionId: number) => {
    setPending((prev) => prev.filter((p) => p.versionId !== versionId))
  }, [])

  const removePendingModelLocal = useCallback((modelId: number) => {
    bannedPendingModelIdsRef.current.add(modelId)
    setPending((prev) => prev.filter((p) => p.modelId !== modelId))
  }, [])

  const patchPendingVersionLocal = useCallback(
    (versionId: number, patch: Partial<PendingVersion>) => {
      setPending((prev) =>
        prev.map((p) => (p.versionId === versionId ? { ...p, ...patch } : p))
      )
    },
    []
  )

  const locale = liveLocale ?? settings?.locale ?? 'en'
  useQuitRequestAnswer(unsavedGuard, locale)
  const m = getMessages(locale)
  const theme = settings?.theme ?? 'dark'
  const uiExtended = settings?.uiMode === 'extended'
  const showBusyOverlay =
    (Boolean(busy) || !settings || !startupReady) && !storageErrorModal
  /** Boot Loading — hide the shell so Browse cannot flash behind a translucent popup. */
  const hideShellForBoot = !startupReady

  const downloadModeManual = settings?.manualQueueMode ?? false
  const downloadsPaused = downloadsPauseWanted ?? settings?.crawlAutoDownload === false
  // The reason applies only while downloads are still paused.
  const downloadsPausedReason = forcedPauseReason(forcedNotice, settings?.crawlAutoDownload)
  const downloadsPauseTitle = !downloadsPaused
    ? m.header.tooltipDownloadsPause
    : downloadsPausedReason
      ? `${m.header.tooltipDownloadsResume}. ${m.settings.forced[downloadsPausedReason]}`
      : m.header.tooltipDownloadsResume
  const showDownloadsToggle = outputFoldersReady
  const enabledRulesCount = watchRules.filter((r) => r.enabled).length
  const crawlLiveState = getCrawlLiveState({
    // A red spinner until the boot lists (Library, Updates) are loaded; Harvest waits for them.
    loading: !listsLoaded.inventory || !listsLoaded.pending,
    nightMode: settings?.nightMode ?? false,
    crawlAutoDownload: settings?.crawlAutoDownload ?? true,
    hasOutputFolder: outputFoldersReady,
    enabledRulesCount
  })

  const showGlobalStatus =
    Boolean(backgroundStatus) ||
    crawlScanning ||
    status === 'downloading' ||
    Boolean(crawlProgress) ||
    hasStatusPipeline ||
    (startupReady && Boolean(settings?.nightMode) && !storageOffline && !busy) ||
    Boolean(tagFoldersReturnTo) ||
    Boolean(modelDetailTarget)

  /** EA badge: versionIds already reviewed (persisted — survives restart). */
  const eaBadgeSeenRef = useRef<Set<number>>(new Set())
  const [eaBadgeTick, setEaBadgeTick] = useState(0)
  const eaSeenLoadedRef = useRef(false)

  useEffect(() => {
    if (!startupReady || eaSeenLoadedRef.current) return
    if (typeof window.api.getEaAccessSeen !== 'function') {
      eaSeenLoadedRef.current = true
      return
    }
    void window.api.getEaAccessSeen().then((snap) => {
      eaSeenLoadedRef.current = true
      const ids = Object.keys(snap?.byVersionId ?? {})
        .map(Number)
        .filter((id) => id > 0)
      eaBadgeSeenRef.current = new Set(ids)
      setEaBadgeTick((n) => n + 1)
    })
  }, [startupReady])

  // The Paused / Banned tag hold of each Early access row only changes with the rows or the tag settings, not with
  // the library, bans or rules that make actionableAwaiting run again; one options object lets the per-tag-array memo hit.
  const deferredTagPolicyOptions = useMemo(
    () => ({ highPriorityBypass: settings?.allowHighPriorityTagBypass === true, tagRules }),
    [settings?.allowHighPriorityTagBypass, tagRules]
  )
  const policyBlockedDeferred = useMemo(() => {
    const blocked = new Set<DeferredDownload>()
    for (const d of deferred) {
      if (deferredBlockedByPolicyTags(d, settings?.hiddenTags, settings?.bannedTags, undefined, deferredTagPolicyOptions)) blocked.add(d)
    }
    return blocked
  }, [deferred, settings?.hiddenTags, settings?.bannedTags, deferredTagPolicyOptions])

  const actionableAwaiting = useMemo(
    () =>
      deferred.filter((d) => {
        if (d.failureKind === 'not_found') return false
        if (ownedVersionIds.has(d.versionId) || bannedModelIds.has(d.modelId) || bannedVersionIds.has(d.versionId)) return false
        if (!isDeferredVisibleInAwaitingTab(d, watchRules, eaFavoriteIds)) return false
        if (sessionBanModelIds.includes(d.modelId)) return false
        if (sessionPauseModelIds.includes(d.modelId)) return false
        if (policyBlockedDeferred.has(d)) return false
        return d.versionId > 0
      }),
    [
      deferred,
      watchRules,
      eaFavoriteIds,
      sessionBanModelIds,
      sessionPauseModelIds,
      policyBlockedDeferred,
      ownedVersionIds,
      bannedModelIds,
      bannedVersionIds
    ]
  )

  /** Unreviewed actionable EA — drives badge + "Unseen" filter (persisted seen). */
  const awaitingNewVersionIds = useMemo(() => {
    void eaBadgeTick
    if (!eaSeenLoadedRef.current) return []
    const seen = eaBadgeSeenRef.current
    return actionableAwaiting
      .filter((d) => !seen.has(d.versionId))
      .map((d) => d.versionId)
  }, [actionableAwaiting, eaBadgeTick])

  const awaitingBadgeCount = awaitingNewVersionIds.length || undefined

  // Visiting Early access marks current actionable as seen (persisted).
  useEffect(() => {
    if (tab !== 'awaiting' || !startupReady || !eaSeenLoadedRef.current) return
    const seen = eaBadgeSeenRef.current
    const toMark: number[] = []
    for (const d of actionableAwaiting) {
      if (seen.has(d.versionId)) continue
      seen.add(d.versionId)
      toMark.push(d.versionId)
    }
    if (toMark.length === 0) return
    setEaBadgeTick((n) => n + 1)
    if (typeof window.api.markEaAccessSeen !== 'function') return
    const d = new Date()
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    void window.api.markEaAccessSeen(toMark, day)
  }, [tab, actionableAwaiting, startupReady, eaBadgeTick])

  // Drop seen rows for versions that left Early access (downloaded / dismissed).
  useEffect(() => {
    if (!startupReady || !eaSeenLoadedRef.current) return
    if (typeof window.api.pruneEaAccessSeen !== 'function') return
    const keep = deferred.map((d) => d.versionId).filter((id) => id > 0)
    void window.api.pruneEaAccessSeen(keep).then((snap) => {
      const ids = Object.keys(snap?.byVersionId ?? {})
        .map(Number)
        .filter((id) => id > 0)
      eaBadgeSeenRef.current = new Set(ids)
    })
  }, [deferred, startupReady])

  const mainTabs: { id: Tab; label: string; badge?: number; badgePrefix?: string; title?: string }[] = [
    // No Browse counter; the strip shows the queue and Library what arrived.
    { id: 'watch', label: m.tabs.browse },
    { id: 'gallery', label: m.tabs.library, badge: newLibraryCount || undefined, badgePrefix: '+', title: m.tabs.libraryBadgeTitle },
    { id: 'pending', label: m.tabs.newVersions, badge: pendingBadgeCount, title: m.tabs.updatesBadgeTitle },
    { id: 'awaiting', label: m.tabs.awaitingAccess, badge: awaitingBadgeCount, badgePrefix: '+', title: m.tabs.awaitingBadgeTitle },
    { id: 'missing', label: m.tabs.missing, badge: missing.filter((x) => !x.acknowledged).length || undefined, title: m.tabs.missingBadgeTitle },
    { id: 'incomplete', label: m.tabs.incomplete, badge: incomplete.length || undefined, title: m.tabs.incompleteBadgeTitle },
    { id: 'tags', label: m.tabs.tagFolders }
  ]
  const endTabs: { id: Tab; label: string }[] = [
    { id: 'activity', label: m.tabs.activity },
    { id: 'help', label: m.tabs.help },
    { id: 'settings', label: m.tabs.settings }
  ]

  /**
   * A tab button's click; Ctrl+1 … 9 and Ctrl+, take this same path, so they ask the unsaved-changes
   * guard and close model detail like a click.
   */
  const activateTab = (id: Tab) => {
    // Badge = new downloads since last Library visit → open Session filter.
    // Capture before tab change zeros newLibraryCount.
    const preferSession = id === 'gallery' && newLibraryCount > 0
    setTab(id, {
      ...(id !== 'tags' ? { returnTo: null } : {}),
      before: () => {
        setModelDetailTarget(null)
        if (preferSession) setPreferLibrarySession(true)
      }
    })
  }
  const activateTabRef = useRef(activateTab)
  activateTabRef.current = activateTab
  /** The tab bar's order (main tabs, then end tabs): Ctrl+n = the n-th button. */
  const tabOrderRef = useRef<Tab[]>([])
  tabOrderRef.current = [...mainTabs, ...endTabs].map((t) => t.id)
  const shortcutsBlockedRef = useRef(true)
  shortcutsBlockedRef.current = showBusyOverlay || hideShellForBoot
  // One window-level listener for the App's life; the layer rule lives in shortcuts.ts.
  useEffect(
    () =>
      installShortcuts(window, {
        openSheet: () => setShortcutSheetOpen(true),
        focusSearch: () => {
          focusPageSearch(document)
        },
        openTab: (index) => {
          const id = tabOrderRef.current[index]
          if (id) likeTabClick(document, () => activateTabRef.current(id))
        },
        openSettings: () => likeTabClick(document, () => activateTabRef.current('settings')),
        blocked: () => shortcutsBlockedRef.current
      }),
    []
  )

  // Keep Library/Browse/Missing mounted under model-detail / Tag folders overlay so scroll/filters survive.
  const keepLibraryMounted =
    tab === 'gallery' ||
    tagFoldersReturnTo?.kind === 'gallery' ||
    (tagFoldersReturnTo?.kind === 'modelDetail' &&
      tagFoldersReturnTo.target.kind === 'library')
  // Keep Browse mounted on Settings / Library so Unban optimistic state and painted previews
  // survive a round-trip.
  // The same rule decides when leaving with unsaved Browse rules asks first.
  const navigationContext = tagFoldersNavigationContext(tagFoldersReturnTo)
  const keepWatchMounted = editorSurvivesTab('browseRules', tab, navigationContext)
  // Tag Folders opened from a model detail page keeps the list page under that page mounted (offscreen), so the
  // status-bar Back and then the detail's Back return to the same view.
  const detailTagsFrom = tagFoldersReturnTo?.kind === 'modelDetail' ? tagFoldersReturnTo.previousTab : null
  const keepMissingMounted =
    tab === 'missing' || tagFoldersReturnTo?.kind === 'missing' || detailTagsFrom === 'missing'
  const keepAwaitingMounted =
    tab === 'awaiting' || tagFoldersReturnTo?.kind === 'awaiting' || detailTagsFrom === 'awaiting'
  const keepIncompleteMounted = tab === 'incomplete' || incompleteRecheckBusy || detailTagsFrom === 'incomplete'
  const keepPendingMounted = tab === 'pending' || detailTagsFrom === 'pending'
  /** Tag folders opened from Library — show as overlay, keep grid laid out underneath. */
  const tagsCoveringLibrary =
    tab === 'tags' && tagFoldersReturnTo?.kind === 'gallery'
  const tagsCoveringMissing = tab === 'tags' && tagFoldersReturnTo?.kind === 'missing'
  const galleryOnTab = tab === 'gallery'
  const watchOnTab = tab === 'watch'
  const missingOnTab = tab === 'missing'
  const awaitingOnTab = tab === 'awaiting'
  const incompleteOnTab = tab === 'incomplete'
  const galleryInteractive = galleryOnTab && !modelDetailTarget
  const watchInteractive = watchOnTab && !modelDetailTarget
  const missingInteractive = missingOnTab && !modelDetailTarget && !tagsCoveringMissing
  const awaitingInteractive = awaitingOnTab && !modelDetailTarget
  const incompleteInteractive = incompleteOnTab && !modelDetailTarget
  // A panel under the model detail page or the Tag Folders cover (`tab-panel-under-overlay`) is inert:
  // Tab, pointer and screen readers never reach it.
  const inertWhen = (under: boolean): '' | undefined => (under ? '' : undefined)

  // Shared `.content` scroller across keep-alive tabs. Open a tab at the top —
  // unless returning from Tag Folders / Model Details where we restore the saved position.
  useLayoutEffect(() => {
    const el = contentRef.current
    if (!el) return
    const prev = scrollTabPrevRef.current
    if (prev === tab) return
    scrollTabPrevRef.current = tab
    if (restoreScrollRef.current && savedScrollRef.current != null) {
      el.scrollTop = savedScrollRef.current
    } else {
      el.scrollTop = 0
    }
  }, [tab])

  // Win over late scroll-anchoring / child effects after the tab panel swaps in.
  useEffect(() => {
    const el = contentRef.current
    if (!el) return
    const shouldRestore = restoreScrollRef.current && savedScrollRef.current != null
    if (shouldRestore && savedScrollRef.current != null) {
      el.scrollTop = savedScrollRef.current
    } else {
      el.scrollTop = 0
    }
    const a = window.requestAnimationFrame(() => {
      if (shouldRestore && savedScrollRef.current != null) {
        el.scrollTop = savedScrollRef.current
      } else {
        el.scrollTop = 0
      }
    })
    const b = window.setTimeout(() => {
      if (shouldRestore && savedScrollRef.current != null) {
        el.scrollTop = savedScrollRef.current
        savedScrollRef.current = null
        restoreScrollRef.current = false
      } else {
        el.scrollTop = 0
      }
    }, 50)
    return () => {
      window.cancelAnimationFrame(a)
      window.clearTimeout(b)
    }
  }, [tab])

  // After every hook: an earlier return changes the hook count and React throws.
  if (loadError) {
    const m = getMessages('en')
    return (
      <I18nProvider locale="en">
        <div className="content" style={{ padding: 24 }}>
          <h2>{m.load.failed}</h2>
          <p style={{ color: 'var(--error)' }}>{loadError}</p>
          <button
            className="primary"
            onClick={() => {
              setLoadError(null)
              void refresh({ syncDisk: true, busyMessage: translate('en', 'app.busyRetrying') })
            }}
          >
            {m.common.retry}
          </button>
        </div>
      </I18nProvider>
    )
  }

  const tagsTab = (
    <TagsTab
      rules={tagRules}
      tagSuggestions={tagSuggestions}
      inventory={inventory}
      loraFolder={settings?.loraOutputFolder ?? ''}
      checkpointFolder={settings?.checkpointOutputFolder ?? ''}
      confirmTagFolderMoves={settings?.confirmTagFolderMoves !== false}
      bannedTags={settings?.bannedTags ?? []}
      onBannedTagsChange={async (tags) => {
        await saveSettings({ bannedTags: tags })
      }}
      banFunctionMode={settings?.banFunctionMode ?? false}
      onBanFunctionModeChange={onBanFunctionModeChange}
      showTagStats={settings?.showTagStats ?? false}
      concealedTags={concealedTags}
      showConcealedTags={showConcealedTags}
      onConcealedTagsChange={async (tags) => {
        await saveSettings({ concealedTags: tags })
      }}
      defaultLinkDomain={settings?.domain === 'red' ? 'red' : 'com'}
      detailOpen={Boolean(modelDetailTarget)}
      onOpenModelDetail={openModelDetail}
      onSave={saveTagRules}
      onRefresh={refreshLibrary}
      onMoveStatus={setBackgroundStatus}
      focusSearchTag={tagsFocusSearch}
      onFocusSearchHandled={clearTagsFocusSearch}
      onFilterLibrary={(tag) => {
        setTab('gallery', {
          returnTo: null,
          before: () => {
            setPreferLibrarySession(false)
            setGalleryFocusCivitaiTag(tag)
          }
        })
      }}
    />
  )

  return (
    <I18nProvider locale={locale}>
      <TagVisibilityProvider concealedTags={concealedTags} showConcealedTags={showConcealedTags}>
      <UnsavedGuardContext.Provider value={unsavedGuard}>
      {showBusyOverlay && (
        <AppBusyOverlay
          message={busy?.message ?? m.load.starting}
          subMessage={busy?.subMessage ?? m.load.loadingSettings}
          statsLine={busy?.statsLine}
          syncProgress={busy?.syncProgress ?? syncProgress}
          onCancel={busy?.onCancel}
        />
      )}
      {settings && (
    <div
      className={`app ${settings.blurPreviews || firstRunPending ? 'blur-previews' : ''}${
        (settings.blurPreviews || firstRunPending) && settings.blurVideoPreviews ? ' blur-previews-video' : ''
      } ${theme === 'light' ? 'theme-light' : theme === 'gothic' ? 'theme-gothic' : theme === 'candy' ? 'theme-candy' : theme === 'aroma' ? 'theme-aroma' : ''} ${uiExtended ? 'ui-extended' : 'ui-minimal'} ${showGlobalStatus ? 'has-global-status' : ''}${
        hideShellForBoot ? ' app-boot-hidden' : ''
      }`}
      aria-hidden={hideShellForBoot || undefined}
    >
      <header className="header">
        <div className="header-brand">
          {appIconUrl && (
            <img src={appIconUrl} className="header-app-icon" width={28} height={28} alt="" aria-hidden />
          )}
          <h1>{m.header.appTitle}</h1>
        </div>
        <div className="header-actions">
          <div className="header-status-group">
            <CrawlStatusIndicator
              state={crawlLiveState}
              scanning={crawlScanning}
              compact
            />
            {nextScanLabel && status === 'idle' && !crawlScanning && (
              <span className="header-next-scan muted" title={m.header.tooltipScheduledScan}>
                {nextScanLabel}
              </span>
            )}
          </div>
          <button
            type="button"
            className={`btn-sm header-harvest-btn ${settings.nightMode ? 'primary toggle-on' : 'btn-ghost'}`}
            onClick={() => void toggleNightMode()}
            title={
              settings.nightMode ? m.header.tooltipNightTagsOn : m.header.tooltipNightOff
            }
          >
            <span className="moon-flip" aria-hidden>
              🌙
            </span>{' '}
            {settings.nightMode ? m.header.nightTags : m.header.nightOff}
          </button>
          {showDownloadsToggle && (
            <div className="downloads-header-controls">
              <button
                type="button"
                className={`btn-sm downloads-toggle ${
                  downloadModeManual ? 'downloads-toggle-manual' : 'downloads-toggle-auto'
                }`}
                onClick={() => void setQueueMode(!downloadModeManual)}
                title={
                  downloadModeManual ? m.header.tooltipDownloadsManual : m.header.tooltipDownloadsAuto
                }
              >
                {downloadModeManual ? m.header.downloadsManual : m.header.downloadsAuto}
              </button>
              <button
                type="button"
                className={`btn-sm downloads-pause-btn ${downloadsPaused ? 'is-paused' : 'is-idle'}`}
                onClick={() =>
                  void setDownloadsPaused(!downloadsPaused).catch((err: unknown) =>
                    showActionError(err instanceof Error ? err.message : String(err))
                  )
                }
                title={downloadsPauseTitle}
                aria-pressed={downloadsPaused}
                aria-label={downloadsPauseTitle}
              >
                <span className="downloads-pause-glyph" aria-hidden="true" />
              </button>
            </div>
          )}
          <button
            type="button"
            className={`btn-sm ${settings.blurPreviews ? 'toggle-on' : 'btn-ghost'}`}
            onClick={() => void toggleBlurPreviews()}
            title={m.header.tooltipBlur}
          >
            {m.header.blur}
          </button>
          <button
            type="button"
            className={`btn-sm ${settings.updateBrowseOnCrawl ? 'btn-ghost' : 'toggle-on'}`}
            onClick={() => void toggleBrowseLiveGrid()}
            title={
              settings.updateBrowseOnCrawl
                ? m.header.tooltipBrowseLiveOn
                : m.header.tooltipBrowseLiveOff
            }
            aria-pressed={!settings.updateBrowseOnCrawl}
            aria-label={
              settings.updateBrowseOnCrawl
                ? m.header.tooltipBrowseLiveOn
                : m.header.tooltipBrowseLiveOff
            }
          >
            {settings.updateBrowseOnCrawl ? m.header.browseLiveOn : m.header.browseLiveOff}
          </button>
          <UnsavedChangesBanner registry={unsavedGuard} locale={locale} />
        </div>
        <div className="header-window-controls">
          <button
            type="button"
            className="header-window-btn"
            onClick={() => void toggleWindowFullscreen()}
            title={windowFullscreen ? m.header.tooltipWindowed : m.header.tooltipFullscreen}
            aria-label={windowFullscreen ? m.header.windowed : m.header.fullscreen}
          >
            {windowFullscreen ? '❐' : '⛶'}
          </button>
          <button
            type="button"
            className="header-window-close"
            onClick={() => void window.api.hideWindow()}
            title={m.header.tooltipHideWindow}
            aria-label={m.header.hideWindow}
          >
            ×
          </button>
        </div>
      </header>

      {storageOffline ? (
        <div className="get-started-banner get-started-banner-error" role="alert">
          {storageOfflineMessage != null ? downloadReasonText((key, vars) => translate(locale, key, vars), { reason: storageOfflineMessage }) : m.app.outputDriveMissing}
          <div className="get-started-banner-actions">
            <button type="button" className="btn-sm" onClick={() => setTab('settings')}>
              {m.common.openSettings}
            </button>
          </div>
        </div>
      ) : (
        !settings.nightMode &&
        settings.quickStartHidden !== true &&
        !quickStartClosed &&
        (!foldersConfigured || enabledRulesCount === 0) && (
          <div className="get-started-banner get-started-banner-quick" role="status">
            <span className="get-started-banner-text">
              <strong>{m.header.quickStart}</strong>{' '}
              {!foldersConfigured ? m.header.setOutputFolders : m.header.enableBrowseRule}
            </span>
            <button
              type="button"
              className="get-started-banner-close"
              onClick={hideQuickStart}
              title={m.header.quickStartHide}
              aria-label={m.header.quickStartHide}
            >
              ×
            </button>
          </div>
        )
      )}

      <NetworkStatusBanner
        onTryNow={() => {
          void window.api.clearDownloadRateLimit().then(setDownloadQueueState).catch(() => {})
        }}
      />

      {settings.nightMode && !storageOffline && (
        <NightModeBanner
          hasOutputFolder={outputFoldersReady}
          enabledRulesCount={enabledRulesCount}
        />
      )}

      <nav className="tabs" aria-label={m.tabs.navigation}>
        <div className="tabs-list">
          {mainTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`tab ${tab === t.id ? 'active' : ''} ${t.id !== 'tags' ? 'tab-counted' : ''} ${t.id === 'watch' ? 'tab-browse' : ''}`}
              title={t.title ? `${t.title}${t.badge ? ` (${t.badgePrefix ?? ''}${t.badge})` : ''}` : undefined}
              aria-current={tab === t.id ? 'page' : undefined}
              onClick={() => activateTab(t.id)}
            >
              {t.label}
              {t.badge != null && t.badge > 0 ? (
                <span className="tab-badge">
                  {t.badge > 999 ? '999+' : `${t.badgePrefix ?? ''}${t.badge}`}
                </span>
              ) : null}
            </button>
          ))}
        </div>
        <div className="tabs-list tabs-list-end">
          {endTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`tab ${tab === t.id ? 'active' : ''}`}
              aria-current={tab === t.id ? 'page' : undefined}
              onClick={() => activateTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </nav>

      {hasPipelineQueue &&
        shouldShowDownloadStrip(settings.downloadStripVisibility ?? 'off', tab) && (
          <div className="downloads-strip-dock">
            <ActiveDownloadsStrip
              deferred={deferred}
              stripLayout={settings.downloadStripLayout ?? 'minimal'}
              banFunctionMode={settings.banFunctionMode ?? false}
              onClearQueue={requestClearDownloadQueue}
              clearQueueBusy={clearQueueBusy}
              onRetryFailed={async (id) => {
                const state = await window.api.retryFailedDownload(id)
                setDownloadQueueState(state)
                if (!state.paused) setStatus(await window.api.getScanStatus())
              }}
              onDismissFailed={async (id) => {
                const state = await window.api.dismissDownload(id)
                setDownloadQueueState(state)
              }}
              onPrioritizeDownload={async (id) => {
                const state = await window.api.prioritizeDownload(id)
                setDownloadQueueState(state)
                if (!state.paused) setStatus(await window.api.getScanStatus())
              }}
              onBrowseModelBanChange={markBrowseModelBan}
              bannedModelIds={bannedModelIds}
              bannedVersionIds={bannedVersionIds}
              onJumpToGallery={jumpToGallery}
              onOpenModelDetail={openModelDetail}
            />
          </div>
        )}

      <main
        ref={contentRef}
        className={`content${
          galleryOnTab ||
          tagsCoveringLibrary ||
          missingOnTab ||
          tagsCoveringMissing ||
          (keepLibraryMounted && modelDetailTarget?.kind === 'library') ||
          (keepMissingMounted && Boolean(modelDetailTarget)) ||
          (keepAwaitingMounted && Boolean(modelDetailTarget))
            ? ' content-gallery'
            : ''
        }${modelDetailTarget || tagsCoveringLibrary || tagsCoveringMissing ? ' content-with-overlay' : ''}${
          modelDetailTarget ? ' content-detail-open' : ''
        }${keepLibraryMounted || keepWatchMounted || keepMissingMounted || keepAwaitingMounted || keepIncompleteMounted ? ' content-stack' : ''}`}
      >
        {keepLibraryMounted ? (
          <div
            className={`gallery-layout-host${
              galleryOnTab || tagsCoveringLibrary
                ? modelDetailTarget || tagsCoveringLibrary
                  ? ' tab-panel-under-overlay'
                  : ''
                : ' tab-keepalive-offscreen'
            }`}
            aria-hidden={!galleryInteractive}
            inert={inertWhen((galleryOnTab || tagsCoveringLibrary) && Boolean(modelDetailTarget || tagsCoveringLibrary))}
          >
            <GalleryTab
              inventory={inventory}
              listLoading={!listsLoaded.inventory}
              tagRules={tagRules}
              domain="red"
              defaultLinkDomain="red"
              uiExtended={uiExtended}
              banFunctionMode={settings.banFunctionMode ?? false}
              onBanFunctionModeChange={onBanFunctionModeChange}
              fastTagMode={settings.fastTagMode ?? false}
              onFastTagModeChange={onFastTagModeChange}
              libraryExcludedTags={settings.libraryExcludedTags ?? EMPTY_STRING_LIST}
              onLibraryExcludedTagsChange={onLibraryExcludedTagsChange}
              blockedTags={settings.bannedTags ?? EMPTY_STRING_LIST}
              pausedTags={settings.hiddenTags ?? EMPTY_STRING_LIST}
              tagSuggestions={tagSuggestions}
              confirmTagFolderMoves={settings.confirmTagFolderMoves !== false}
              showCustomAssignmentSubfolders={settings.showCustomAssignmentSubfolders !== false}
              onSaveTagRules={saveTagRules}
              focusModelId={galleryFocusModelId}
              focusModelName={galleryFocusModelName}
              onFocusHandled={clearGalleryFocusModel}
              focusCivitaiTag={galleryFocusCivitaiTag}
              onFocusTagHandled={clearGalleryFocusTag}
              onOpenTagFolders={openTagFolders}
              onRefresh={refreshLibrary}
              onBusyAction={withBusy}
              onRepairPreviews={repairLibraryPreviews}
              previewRepairBusy={previewRepairActive}
              syncMessage={syncMessage}
              loraFolder={settings.loraOutputFolder}
              checkpointFolder={settings.checkpointOutputFolder}
              sessionDownloadIds={sessionDownloadIds}
              highlightVersionIds={libraryHighlightIds}
              preferSessionFilter={preferLibrarySession}
              onPreferSessionHandled={clearPreferLibrarySession}
              preserveView={settings.preserveFilters === true}
              isActive={galleryOnTab}
              resultsDisplayMode={settings.resultsDisplayMode ?? 'autoAdvance'}
              resultsPageSize={settings.resultsPageSize ?? 100}
              onOpenModelDetail={openModelDetail}
              eaFavoriteIds={eaFavoriteIds}
              onToggleEaFavorite={toggleEaFavorite}
              libraryPreviewCacheBust={libraryPreviewCacheBust}
              browseVideoPreviews={settings.browseVideoPreviews ?? false}
              showTagStats={settings.showTagStats ?? false}
              onBannedChange={(modelId, banned, stub) =>
                markBrowseModelBan(modelId, banned, stub)
              }
              onInventoryVersionsRemoved={(versionIds) => {
                if (!versionIds.length) return
                const drop = new Set(versionIds)
                setInventory((prev) => prev.filter((r) => !drop.has(r.versionId)))
              }}
            />
          </div>
        ) : null}
        {keepWatchMounted ? (
          <div
            className={
              watchOnTab
                ? modelDetailTarget
                  ? 'tab-panel-under-overlay'
                  : undefined
                : 'tab-keepalive-offscreen'
            }
            aria-hidden={!watchInteractive}
            inert={inertWhen(watchOnTab && Boolean(modelDetailTarget))}
          >
            <WatchRulesTab
              rules={watchRules}
              onSave={saveWatchRules}
              settings={settings}
              tagRules={tagRules}
              inventory={inventory}
              ownedVersionIds={ownedVersionIds}
              status={status}
              deferred={deferred}
              liveCrawlBrowse={liveCrawlBrowse}
              activeAwaitingCount={actionableAwaiting.length}
              allowQuietBrowseCards={allowQuietBrowseCards}
              crawlPageMeta={crawlPageMeta}
              crawlProgress={crawlProgress}
              onStartDownloads={startDownloads}
              onRetryDeferred={retryDeferred}
              onJumpToGallery={jumpToGallery}
              onOpenTagFolders={openTagFolders}
              onOpenMissingSession={openMissingSession}
              onSaveTagRules={saveTagRules}
              onRefreshInventory={refreshLibrary}
              onSaveSettings={saveSettings}
              forgottenModelIds={forgottenModelIds}
              incompleteModelIds={incompleteModelIds}
              unavailableModelIds={unavailableModelIds}
              onBrowseModelBanChange={markBrowseModelBan}
              onSeedBrowseModels={seedBrowseModels}
              onBrowseSnapshot={applyBrowseSnapshot}
              browseGalleryAwaiting={browseGalleryAwaiting && !storageOffline}
              onOpenModelDetail={openModelDetail}
              preserveBrowseView={settings.preserveFilters === true}
              browseDefaults={browseDefaults}
              onBrowseViewPrefsChange={onBrowseViewPrefsChange}
              sessionYieldCount={sessionYieldCount}
              skippedPendingVersionIds={skippedPendingVersionIds}
              bannedVersionIds={bannedVersionIds}
              pendingUpdateVersionIds={pendingUpdateVersionIds}
              isActive={watchInteractive}
            />
          </div>
        ) : null}
        {modelDetailTarget ? (
          <div className="model-detail-overlay">
            <ModelDetailPage
              target={modelDetailTarget}
              onClose={closeModelDetail}
              ownedVersionIds={[...ownedVersionIds]}
              ownedRecords={inventory.filter((r) => {
                const mid =
                  modelDetailTarget.kind === 'library'
                    ? modelDetailTarget.record.modelId
                    : modelDetailTarget.modelId
                return r.modelId === mid && r.modelId > 0
              })}
              onShowInLibrary={jumpToGallery}
              onOpenTagFolders={openTagFolders}
              onBannedChange={(modelId, banned, stub) => markBrowseModelBan(modelId, banned, stub)}
              onInventoryRefresh={refreshLibrary}
              onSeedBrowseModels={seedBrowseModels}
              exclusions={listsLoaded.exclusions ? exclusions : undefined}
              onQueueRefresh={refreshQueueOnly}
              onShowInFolder={(path) => void window.api.showInFolder(path)}
              inventory={inventory}
              tagRules={tagRules}
              tagSuggestions={tagSuggestions}
              bannedTags={settings.bannedTags ?? []}
              pausedTags={settings.hiddenTags ?? []}
              confirmTagFolderMoves={settings.confirmTagFolderMoves !== false}
              loraFolder={settings.loraOutputFolder}
              checkpointFolder={settings.checkpointOutputFolder}
              fastTagMode={settings.fastTagMode ?? false}
              onFastTagModeChange={(enabled) => void saveSettings({ fastTagMode: enabled })}
              onSaveTagRules={saveTagRules}
              browseVideoPreviews={settings.browseVideoPreviews ?? false}
              onLibraryPreviewSaved={(versionId) => {
                setLibraryPreviewCacheBust((prev) => ({ ...prev, [versionId]: Date.now() }))
              }}
              awaitingVersionIds={awaitingVersionIds}
              civitaiUsername={settings.civitaiUsername}
              onOpenSettings={() => {
                closeModelDetail()
                setTab('settings')
              }}
              onSelectLibraryRecord={(rec) => {
                setModelDetailTarget((prev) =>
                  prev?.kind === 'library'
                    ? {
                        ...prev,
                        record: rec,
                        siblingRecords: inventory.filter(
                          (r) =>
                            r.modelId === rec.modelId &&
                            r.versionId !== rec.versionId &&
                            r.modelId > 0
                        )
                      }
                    : prev
                )
              }}
            />
          </div>
        ) : null}
        {editorSurvivesTab('tagFolders', tab, navigationContext) ? (
          <div
            className={modelDetailTarget ? 'tab-panel-under-overlay' : undefined}
            aria-hidden={Boolean(modelDetailTarget)}
            inert={inertWhen(Boolean(modelDetailTarget))}
          >
            {tagsCoveringLibrary || tagsCoveringMissing ? (
              <div className="tab-cover-overlay" role="presentation">
                {tagsTab}
              </div>
            ) : (
              tagsTab
            )}
          </div>
        ) : null}
        {keepPendingMounted ? (
          <div
            className={tab === 'pending' ? (modelDetailTarget ? 'tab-panel-under-overlay' : undefined) : 'tab-keepalive-offscreen'}
            aria-hidden={tab !== 'pending' || Boolean(modelDetailTarget)}
            inert={inertWhen(tab === 'pending' && Boolean(modelDetailTarget))}
          >
            <PendingTab
              pending={pending}
              listLoading={!listsLoaded.pending}
              bannedModelIds={bannedModelIds}
              bannedVersionIds={bannedVersionIds}
              inventory={pendingOwnedInventory}
              libraryInventory={inventory}
              versionScanProgress={versionScanProgress}
              versionScanning={versionScanning}
              inventoryModelCount={inventory.length}
              resultsDisplayMode={settings.resultsDisplayMode}
              resultsPageSize={settings.resultsPageSize}
              preserveView={settings.preserveFilters === true}
              onQueueRefresh={refreshQueueOnly}
              onLibraryRefresh={refreshLibrary}
              onPendingRemoved={removePendingVersionLocal}
              onPendingModelRemoved={removePendingModelLocal}
              onPendingPatched={patchPendingVersionLocal}
              onScanLibrary={scanLibraryVersions}
              banFunctionMode={settings.banFunctionMode ?? false}
              onBanFunctionModeChange={(enabled) => void saveSettings({ banFunctionMode: enabled })}
              onBrowseModelBanned={(modelId, stub) => {
                markBrowseModelBan(modelId, true, stub)
              }}
              onOpenInLibrary={jumpToGallery}
              onOpenModelDetail={openModelDetail}
              isActive={tab === 'pending' && !modelDetailTarget}
              browseVideoPreviews={settings.browseVideoPreviews ?? false}
              showTemporaryUpdates={settings.showTemporaryUpdates !== false}
              badgeCount={pendingBadgeCount}
              tagRules={tagRules}
              loraFolder={settings.loraOutputFolder}
              checkpointFolder={settings.checkpointOutputFolder}
              bannedTags={settings.bannedTags ?? EMPTY_STRING_LIST}
              pausedTags={settings.hiddenTags ?? EMPTY_STRING_LIST}
              fastTagMode={settings.fastTagMode ?? false}
              tagSuggestions={tagSuggestions}
              onSaveTagRules={saveTagRules}
              onOpenTagFolders={(tag) => openTagFolders(tag, { kind: 'pending' })}
            />
          </div>
        ) : null}
        {keepAwaitingMounted ? (
          <div
            className={`gallery-layout-host${
              awaitingOnTab
                ? modelDetailTarget
                  ? ' tab-panel-under-overlay'
                  : ''
                : ' tab-keepalive-offscreen'
            }`}
            aria-hidden={!awaitingInteractive}
            inert={inertWhen(awaitingOnTab && Boolean(modelDetailTarget))}
          >
            <DeferredTab
              deferred={deferred}
              listLoading={!listsLoaded.deferred}
              bannedModelIds={bannedModelIds}
              bannedVersionIds={bannedVersionIds}
              watchRules={watchRules}
              domain="red"
              hasApiKey={settings.hasApiKey}
              onRefresh={refresh}
              onRefreshDeferred={refreshDeferredOnly}
              onBrowseModelBanned={(modelId, stub) => {
                markBrowseModelBan(modelId, true, stub)
              }}
              banFunctionMode={settings.banFunctionMode ?? false}
              onBanFunctionModeChange={onBanFunctionModeChange}
              onShowInLibrary={jumpToGallery}
              onOpenModelDetail={openModelDetail}
              eaFavoriteIds={eaFavoriteIds}
              onToggleEaFavorite={toggleEaFavorite}
              tagRules={tagRules}
              tagSuggestions={tagSuggestions}
              inventory={inventory}
              loraFolder={settings.loraOutputFolder}
              checkpointFolder={settings.checkpointOutputFolder}
              hiddenTags={settings.hiddenTags ?? EMPTY_STRING_LIST}
              bannedTags={settings.bannedTags ?? EMPTY_STRING_LIST}
              fastTagMode={settings.fastTagMode ?? false}
              confirmTagFolderMoves={settings.confirmTagFolderMoves !== false}
              onSaveTagRules={saveTagRules}
              onOpenTagFolders={(tag) => openTagFolders(tag, { kind: 'awaiting' })}
              sessionBanModelIds={sessionBanModelIds}
              sessionPauseModelIds={sessionPauseModelIds}
              onBrowseModelUnbanned={(modelId, versionId) => markBrowseModelBan(modelId, false, versionId ? { versionId } : undefined)}
              isActive={awaitingOnTab}
              isOpen={awaitingOnTab || detailTagsFrom === 'awaiting'}
              preserveView={settings.preserveFilters === true}
              badgeCount={awaitingBadgeCount}
              sessionNewVersionIds={awaitingNewVersionIds}
              browseVideoPreviews={settings.browseVideoPreviews ?? false}
              civitaiUsername={settings.civitaiUsername}
              onOpenSettings={() => setTab('settings')}
              resultsDisplayMode={settings.resultsDisplayMode ?? 'autoAdvance'}
              resultsPageSize={settings.resultsPageSize ?? 100}
            />
          </div>
        ) : null}
        {keepIncompleteMounted ? (
          <div
            className={`gallery-layout-host${
              incompleteOnTab
                ? modelDetailTarget
                  ? ' tab-panel-under-overlay'
                  : ''
                : ' tab-keepalive-offscreen'
            }`}
            aria-hidden={!incompleteInteractive}
            inert={inertWhen(incompleteOnTab && Boolean(modelDetailTarget))}
          >
            <IncompleteTab
              items={incomplete}
              listLoading={!listsLoaded.incomplete}
              bannedModelIds={bannedModelIds}
              bannedVersionIds={bannedVersionIds}
              onBrowseModelUnbanned={(modelId, versionId) => markBrowseModelBan(modelId, false, versionId ? { versionId } : undefined)}
              inventory={inventory}
              onRefresh={refreshIncomplete}
              onQueueRefresh={refreshQueueOnly}
              onItemsReplace={setIncomplete}
              onBrowseModelBanned={(modelId, stub) => {
                markBrowseModelBan(modelId, true, stub)
              }}
              banFunctionMode={settings.banFunctionMode ?? false}
              onBanFunctionModeChange={onBanFunctionModeChange}
              onOpenModelDetail={openModelDetail}
              isActive={incompleteOnTab && !modelDetailTarget}
              preserveView={settings.preserveFilters === true}
              browseVideoPreviews={settings.browseVideoPreviews ?? false}
              recheckBusy={incompleteRecheckBusy}
              recheckCheckingModelId={incompleteRecheckProgress?.modelId ?? null}
              onRecheck={() => void startIncompleteRecheck()}
            />
          </div>
        ) : null}
        {keepMissingMounted ? (
          <div
            className={`gallery-layout-host${
              missingOnTab || tagsCoveringMissing
                ? modelDetailTarget || tagsCoveringMissing
                  ? ' tab-panel-under-overlay'
                  : ''
                : ' tab-keepalive-offscreen'
            }`}
            aria-hidden={!missingInteractive}
            inert={inertWhen((missingOnTab || tagsCoveringMissing) && Boolean(modelDetailTarget || tagsCoveringMissing))}
          >
            <MissingTab
              items={exclusions}
              listLoading={!listsLoaded.exclusions}
              inventory={inventory}
              hiddenTags={settings?.hiddenTags ?? EMPTY_STRING_LIST}
              bannedTags={settings?.bannedTags ?? EMPTY_STRING_LIST}
              tagRules={tagRules}
              loraFolder={settings?.loraOutputFolder}
              checkpointFolder={settings?.checkpointOutputFolder}
              sessionStartedAt={APP_SESSION_STARTED_AT}
              sessionBanModelIds={sessionBanModelIds}
              resultsDisplayMode={settings?.resultsDisplayMode ?? 'autoAdvance'}
              resultsPageSize={settings?.resultsPageSize ?? 100}
              preserveView={settings.preserveFilters === true}
              onRefresh={refreshMissingExclusions}
              onOpenModelDetail={openModelDetail}
              onOpenTagFolders={(tag) => openTagFolders(tag, { kind: 'missing' })}
              jumpSideFilter={missingJumpSideFilter}
              onJumpSideFilterConsumed={() => setMissingJumpSideFilter(null)}
              isActive={missingInteractive}
              isOpen={missingOnTab || tagsCoveringMissing || detailTagsFrom === 'missing'}
              browseVideoPreviews={settings.browseVideoPreviews ?? false}
              fastTagMode={settings.fastTagMode ?? false}
              onFastTagModeChange={onFastTagModeChange}
              tagSuggestions={tagSuggestions}
              onSaveTagRules={saveTagRules}
            />
          </div>
        ) : null}
        {!modelDetailTarget && tab === 'activity' ? (
          <ActivityTab
            entries={activity}
            status={status}
            inventory={inventory}
            watchRules={watchRules}
            sessionStartedAt={APP_SESSION_STARTED_AT}
            activityLogVerbosity={settings?.activityLogVerbosity}
            onOpenSettings={() => setTab('settings')}
            onJumpToModel={(modelId) => {
              setPreferLibrarySession(false)
              setGalleryFocusModelId(modelId)
              setTab('gallery')
            }}
          />
        ) : null}
        {!modelDetailTarget && tab === 'help' ? (
          <HelpTab onOpenSettings={() => setTab('settings')} />
        ) : null}
        {!modelDetailTarget && tab === 'settings' ? (
          <SettingsTab
            settings={settings}
            onSave={saveSettingsFromSettingsTab}
            onSetNightMode={setNightMode}
            onSetDownloadsPaused={setDownloadsPaused}
            downloadsPausedReason={downloadsPausedReason}
            onSetQueueMode={setQueueMode}
            onOpenTab={(next) => setTab(next)}
            onOpenHelp={() => setTab('help')}
            onRefreshInventory={refreshInventory}
            onWithBusy={withBusy}
            onSettingsImported={reloadRulesAfterImport}
          />
        ) : null}
      </main>

      <GlobalStatusBar
        deferred={deferred}
        status={status}
        uiExtended={uiExtended}
        onNavigateBack={
          modelDetailTarget
            ? closeModelDetail
            : tagFoldersReturnTo
              ? returnFromTagFolders
              : undefined
        }
        navigateBackTitle={
          modelDetailTarget
            ? missingOnTab
              ? translate(locale, 'tagsTab.backToMissing')
              : modelDetailTarget.kind === 'library'
                ? translate(locale, 'tagsTab.backToLibrary')
                : translate(locale, 'tagsTab.backToBrowse')
            : tagFoldersReturnTo?.kind === 'modelDetail'
              ? translate(locale, 'tagsTab.backToModelDetail')
              : tagFoldersReturnTo?.kind === 'gallery'
                ? translate(locale, 'tagsTab.backToLibrary')
                : tagFoldersReturnTo?.kind === 'missing'
                  ? translate(locale, 'tagsTab.backToMissing')
                  : tagFoldersReturnTo?.kind === 'awaiting'
                    ? translate(locale, 'tagsTab.backToAwaiting')
                    : tagFoldersReturnTo?.kind === 'pending'
                      ? translate(locale, 'tagsTab.backToPending')
                      : undefined
        }
        extraMessage={
          storageOffline
            ? null
            : backgroundStatus
        }
        syncProgress={busy || previewRepairActive || backgroundStatus ? syncProgress : null}
        showReadyIdle={
          startupReady &&
          settings.nightMode &&
          status === 'idle' &&
          !busy &&
          !storageOffline &&
          !crawlProgress &&
          !browseGalleryAwaiting &&
          (liveCrawlBrowse?.sampleModels?.length ?? 0) > 0
        }
        suppressIdlePipeline={suppressIdlePipeline}
        versionScanning={versionScanning}
        versionScanProgress={versionScanProgress}
        incompleteRecheckProgress={incompleteRecheckProgress}
        scanningRuleNames={enabledRuleNames}
        crawlPageNumber={crawlPageMeta?.pageNumber ?? crawlProgress?.pageNumber ?? null}
        crawlGalleryTotal={crawlPageMeta?.galleryTotal ?? crawlProgress?.galleryTotal ?? null}
        crawlCatalogComplete={crawlPageMeta?.catalogComplete ?? crawlProgress?.catalogComplete ?? false}
        crawlHasMorePages={crawlPageMeta?.hasMorePages ?? crawlProgress?.hasMorePages ?? false}
        crawlProgress={crawlProgress}
        galleryAwaiting={
          browseGalleryAwaiting && !storageOffline && Boolean(settings?.nightMode)
        }
      />

      {firstRunOpen && (
        <FirstRunDialog
          initialLocale={settings.locale}
          onLocaleChange={setFirstRunLocale}
          onClose={(choice) => void closeFirstRun(choice)}
        />
      )}
      {shortcutSheetOpen && <ShortcutSheet onClose={() => setShortcutSheetOpen(false)} />}
      {/* On a new profile the output-folder notice waits until the first-run dialog is closed. */}
      {storageErrorModal && !firstRunOpen && (
        <ConfirmModal
          title={m.app.outputDriveMissingTitle}
          message={downloadReasonText((key, vars) => translate(locale, key, vars), { reason: storageErrorModal })}
          confirmLabel={m.common.openSettings}
          cancelLabel={m.common.dismiss}
          onConfirm={() => {
            setStorageErrorModal(null)
            setTab('settings')
          }}
          onCancel={() => setStorageErrorModal(null)}
        />
      )}
      {clearQueueConfirmOpen && (
        <ConfirmModal
          title={m.downloadsStrip.clearQueueConfirmTitle}
          message={clearQueueConfirmMessage(locale)}
          confirmLabel={m.downloadsStrip.clearQueue}
          danger
          onConfirm={() => {
            setClearQueueConfirmOpen(false)
            void clearDownloadQueue()
          }}
          onCancel={() => setClearQueueConfirmOpen(false)}
        />
      )}
      <UnsavedChangesPrompt prompt={unsavedPrompt} />
      <ScrollToTopButton />
    </div>
      )}
      <Toaster />
      </UnsavedGuardContext.Provider>
      </TagVisibilityProvider>
    </I18nProvider>
  )
}
