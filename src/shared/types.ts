import type { DownloadReasonCode, DownloadReasonParams } from './download-reasons'

export type CivitaiDomain = 'com' | 'red'

/** Which Civitai site(s) to search and download from */
export type CivitaiDomainSetting = CivitaiDomain | 'both'

export type ContentFilter = 'all' | 'sfw' | 'nsfw'

/** Minimal = compact UI, less duplicate status; Extended = all hints and stats */
export type UiMode = 'minimal' | 'extended'

export type AppTheme = 'dark' | 'light' | 'gothic' | 'candy' | 'aroma'

/** Download strip card layout */
export type DownloadStripLayout = 'horizontal' | 'grid' | 'minimal'

/** Where the top download-queue card strip is shown. Clear queue is only in the strip (none in the header). */
export type DownloadStripVisibility = 'off' | 'browse' | 'browseAndLibrary' | 'always'

/** Filename slug pattern for downloads and rename sync */
export type SlugFormat = 'compact' | 'versionName' | 'modelTitle'
/** How to decide if an on-disk file is already the Civitai version we want. */
export type OnDiskVerifyMode = 'auto' | 'sha256' | 'sidecar'

export type { ActivityLogTopicFlags, ActivityLogVerbosity } from './activity-log-policy'
import type { ActivityLogTopicFlags, ActivityLogVerbosity } from './activity-log-policy'

export type { AppLocale } from './locale'
import type { AppLocale } from './locale'
import type { CrawlDetailFields } from './crawl-detail'
import type { BusyActionFields } from './busy-action'
import type { TagApplyMessageFields } from './tag-apply-message'
import type { ActivityMessage, ActivityText } from './activity-message'

export interface AppSettings {
  apiKey: string
  domain: CivitaiDomainSetting
  scanIntervalMinutes: number
  downloadConcurrency: number
  /** Parallel HTTP connections per file (range requests). */
  downloadStreams: number
  /**
   * Kill switch, no UI: true sends Civitai downloads the old way (browser User-Agent, redirect
   * follow) instead of the one-request download link resolver. Set it in the settings file only.
   */
  legacyDownloadPath?: boolean
  /** @deprecated Migrated to loraOutputFolder + checkpointOutputFolder */
  defaultOutputFolder: string
  loraOutputFolder: string
  checkpointOutputFolder: string
  scanOnStartup: boolean
  /** Default content filter for Civitai API searches */
  contentFilter: ContentFilter
  /** Show banned models in gallery (still highlighted in red) */
  showBannedInGallery: boolean
  /** Re-queue awaiting-access downloads after each watch scan */
  autoRetryDeferred: boolean
  /** Periodic scan + auto-download models matching tags you already use */
  nightMode: boolean
  /** Kept for settings compat; Harvest always queues all Browse matches (tag filter retired). */
  nightDownloadAll: boolean
  /**
   * When true, Harvest/Check library auto-queues newer versions of models you already own.
   * When false, they appear on New Versions for manual Queue / Ban / Dismiss.
   */
  autoDownloadNewVersions: boolean
  /** When crawl/scan queues models, start downloads automatically (off = queue only, graceful stop) */
  crawlAutoDownload: boolean
  /** Only user-activated downloads enter the queue (no auto-detect from crawl/scan) */
  manualQueueMode: boolean
  /** Blur preview thumbnails in the UI */
  blurPreviews: boolean
  /**
   * When blurPreviews is on, also blur hover video previews.
   * Default off — images stay blurred, video can still play clear on hover.
   */
  blurVideoPreviews: boolean
  /**
   * Keep Browse / Library filter, sort, and show/hide checkboxes when switching tabs
   * (until you change them yourself).
   */
  preserveFilters: boolean
  /** Hover × on gallery/download cards to exclude models */
  banFunctionMode: boolean
  /**
   * Ask before bulk library moves when assigning a tag folder (Tag folders / Fast tag).
   * Off = move immediately without the count confirmation dialog.
   */
  confirmTagFolderMoves: boolean
  /**
   * Library: for Custom folder assignments, show tag + relative subfolder path
   * (e.g. randoms/cars). Off = show only the custom tag name.
   */
  showCustomAssignmentSubfolders: boolean
  /** Library: click a card tag → assign folder popup (default off). */
  fastTagMode: boolean
  /** Civitai tags to temporarily pause (Browse exclude) — skip auto-download while listed */
  hiddenTags: string[]
  /** Permanent ban-by-tag (Missing) — skip auto-download until unbanned */
  bannedTags: string[]
  /**
   * When true, pause/ban tags do not block auto-download if the model also matches
   * a Tag Folders rule with priority ≥ 2 (or fixed priority 0).
   */
  allowHighPriorityTagBypass: boolean
  /**
   * Library: folder-assigned tags to ignore when “Ignore excluded” is on
   * (e.g. concept) so Hide folder-assigned still shows those models.
   */
  libraryExcludedTags: string[]
  /** Start minimized to tray when Windows logs in */
  launchAtLogin: boolean
  /** Keep Windows awake while downloads or a harvest scan run (default on) */
  keepAwakeWhileRunning: boolean
  /** Min minutes between newest-page peeks during fast night crawl (scan always peeks) */
  newestPeekIntervalMinutes: number
  /** Walk API pages beyond newest (page 1) to find older models you never downloaded */
  backfillCatalog: boolean
  /** Refresh Browse grid on each automated crawl page (off = Activity log only, less CPU/API) */
  updateBrowseOnCrawl: boolean
  /**
   * Library / Browse sidebar tag counts and clusters.
   * Default off — expensive with large libraries (O(n × tags) + folder route counts).
   */
  showTagStats: boolean
  /** Cached from GET /me when API key is set */
  civitaiUsername?: string
  civitaiUserTier?: string
  uiMode: UiMode
  theme: AppTheme
  /** UI language */
  locale: AppLocale
  /** Min gallery card column width (px) — Browse & Library grids */
  galleryGridMinPx: number
  /** Min download-strip card width (px) — queue row / grid layout */
  queueGridMinPx: number
  /** Download strip cards: horizontal scroll row or wrapped grid */
  downloadStripLayout: DownloadStripLayout
  /** Which tabs show the download-queue strip (default off — reduces UI work while downloading) */
  downloadStripVisibility: DownloadStripVisibility
  /** Filename slug pattern for new downloads and rename sync */
  slugFormat: SlugFormat
  /**
   * How to verify an existing file before re-download:
   * - auto: prefer .civitai.json / swarm civitai.* ids, else SHA256
   * - sha256: always hash local file vs Civitai API
   * - sidecar: only modelId/versionId from sidecar/swarm (fast; falls back to sha256 if missing)
   */
  onDiskVerifyMode: OnDiskVerifyMode
  /** How much to write to the activity log (SQLite + UI) */
  activityLogVerbosity: ActivityLogVerbosity
  /** Per-topic overrides when activityLogVerbosity is custom */
  activityLogTopics?: Partial<ActivityLogTopicFlags>
  /** Move owned / excluded / awaiting-access models to the end of Browse Results */
  browseSettledToEnd: boolean
  /** Dim settled Browse cards (0 = off, 1–100 = opacity %) */
  browseSettledDimPercent: number
  /**
   * Updates tab: keep just-handled cards in place (dimmed) until you leave the tab.
   * Default on — avoids grid jump when confirming, banning, or finishing a download.
   */
  showTemporaryUpdates: boolean
  /**
   * How Browse & Library present large lists:
   * - lazy: infinite / chunked scroll
   * - pages: classic Prev/Next pages
   * - autoAdvance: lazy + skip empty “all owned” API pages (Browse)
   */
  resultsDisplayMode: import('./results-display').ResultsDisplayMode
  /** Items per page / lazy chunk (60 or 100) */
  resultsPageSize: import('./results-display').ResultsPageSize
  /** Hide early-access / deferred models in the Browse card grid */
  hideAwaitingAccess: boolean
  /** Browse cards: play video preview on hover (muted). Off = image stills only. */
  browseVideoPreviews: boolean
  /**
   * Folder for preview + video preview disk cache (subfolders previews/, video-previews/).
   * Empty = userData/cache.
   */
  mediaCacheFolder: string
  /** Synced from renderer — Early access favorites kept when Browse rules are off. */
  eaFavoriteModelIds?: number[]
  /**
   * `true` only after a clean first start (main writes it when it creates the settings file);
   * the first-run dialog writes `false` when it closes. Absent or `false` = not pending.
   */
  firstRunPending?: boolean
  /** Main writes `true` after the one-time tray hint (once per profile). */
  trayHintShown?: boolean
  /** Tray balloons while the window is hidden or minimized (idle summary, self-pause) and the hint. Absent = on. */
  desktopNotifications?: boolean
  /** The × of the quick-start banner writes `true`; the banner never shows again. Absent = shown. */
  quickStartHidden?: boolean
  /** Tags hidden from view (Tag folders ×); display only. Not `hiddenTags` (= paused tags). Absent = none. */
  concealedTags?: string[]
  /** Settings "Show hidden tags". Absent = off. */
  showConcealedTags?: boolean
  /** Settings "Reduce animations" (html.reduce-motion); the optimization slider sets it from 60. Absent = off. */
  reduceAnimations?: boolean
  /** The activity log level before the optimization slider turned it Off (restored below 90). */
  optimizationLogBefore?: Exclude<ActivityLogVerbosity, 'off'>
  /** The user's own Reduce animations before a slider step of 60+ turned it on (restored below 60). */
  optimizationOwnReduceAnimations?: boolean
}

export type CivitaiSort = 'Newest' | 'Most Downloaded' | 'Highest Rated'
export type CivitaiPeriod = 'AllTime' | 'Year' | 'Month'
export type CheckpointType = 'Standard' | 'Trained' | 'Merge'

/** Returned to renderer — API key never leaves main process */
export interface AppSettingsPublic {
  domain: CivitaiDomainSetting
  scanIntervalMinutes: number
  downloadConcurrency: number
  downloadStreams: number
  /** LoRA download / library scan folder */
  loraOutputFolder: string
  /** Checkpoint download / library scan folder */
  checkpointOutputFolder: string
  /** Same as loraOutputFolder (renderer compat) */
  loraFolder: string
  /** Same as checkpointOutputFolder (renderer compat) */
  checkpointFolder: string
  scanOnStartup: boolean
  hasApiKey: boolean
  contentFilter: ContentFilter
  showBannedInGallery: boolean
  autoRetryDeferred: boolean
  nightMode: boolean
  nightDownloadAll: boolean
  autoDownloadNewVersions: boolean
  crawlAutoDownload: boolean
  manualQueueMode: boolean
  blurPreviews: boolean
  blurVideoPreviews: boolean
  preserveFilters: boolean
  banFunctionMode: boolean
  confirmTagFolderMoves: boolean
  /**
   * Library: for Custom folder assignments, show tag + relative subfolder path
   * (e.g. randoms/cars). Off = show only the custom tag name.
   */
  showCustomAssignmentSubfolders: boolean
  /** Library: click a card tag → assign folder popup (default off). */
  fastTagMode: boolean
  hiddenTags: string[]
  bannedTags: string[]
  allowHighPriorityTagBypass: boolean
  libraryExcludedTags: string[]
  launchAtLogin: boolean
  keepAwakeWhileRunning: boolean
  newestPeekIntervalMinutes: number
  backfillCatalog: boolean
  updateBrowseOnCrawl: boolean
  showTagStats: boolean
  civitaiUsername?: string
  civitaiUserTier?: string
  uiMode: UiMode
  theme: AppTheme
  locale: AppLocale
  galleryGridMinPx: number
  queueGridMinPx: number
  downloadStripLayout: DownloadStripLayout
  downloadStripVisibility: DownloadStripVisibility
  slugFormat: SlugFormat
  onDiskVerifyMode: OnDiskVerifyMode
  activityLogVerbosity: ActivityLogVerbosity
  activityLogTopics?: Partial<ActivityLogTopicFlags>
  browseSettledToEnd: boolean
  browseSettledDimPercent: number
  showTemporaryUpdates: boolean
  resultsDisplayMode: import('./results-display').ResultsDisplayMode
  resultsPageSize: import('./results-display').ResultsPageSize
  hideAwaitingAccess: boolean
  browseVideoPreviews: boolean
  mediaCacheFolder: string
  eaFavoriteModelIds?: number[]
  firstRunPending?: boolean
  trayHintShown?: boolean
  desktopNotifications?: boolean
  quickStartHidden?: boolean
  concealedTags?: string[]
  showConcealedTags?: boolean
  reduceAnimations?: boolean
  optimizationLogBefore?: Exclude<ActivityLogVerbosity, 'off'>
  optimizationOwnReduceAnimations?: boolean
  /** Memory only: rises on every own write, external reload and memory-only change in main. */
  settingsRevision: number
  /** Memory only: random per main-process start; a different epoch is always applied. */
  settingsEpoch: string
  /** Memory only: the settings file could not be read at startup, so nothing is saved until the next start. */
  settingsReadOnly: boolean
  /** Memory only: how the stored key stands; optional for older mains. */
  apiKeyStatus?: ApiKeyStatus
  /** The build's key storage choice (the build switch `API_KEY_STORAGE`). */
  apiKeyStorage?: ApiKeyStorageMode
}

/**
 * `pending`: before the OS encryption is ready; `none`: no key; `unverified`: stored, not checked
 * this session; `ok` / `rejected`: the last Civitai check of this key; `unreadable`: the stored blob cannot be opened
 * on this Windows account or PC (enter the key again); `plain`: stored as plain text.
 */
export type ApiKeyStatus = 'pending' | 'none' | 'ok' | 'unverified' | 'rejected' | 'unreadable' | 'plain'
export type ApiKeyStorageMode = 'protected' | 'plain'
/** One `/me` request: 200 ok, 401/403 rejected, 429 limited, other HTTP error, no answer unreachable; `none`: no key. */
export type ApiKeyCheckOutcome = 'ok' | 'rejected' | 'limited' | 'unreachable' | 'error' | 'none'
export interface ApiKeyCheckResult {
  outcome: ApiKeyCheckOutcome
  httpStatus?: number
  civitaiUsername?: string
  civitaiUserTier?: string
}
export interface ApiKeyTestResult {
  result: ApiKeyCheckResult
  settings: AppSettingsPublic
}

/** Partial save from renderer; omit apiKey or send empty to keep existing */
export type AppSettingsSave = Partial<AppSettingsPublic> & { apiKey?: string }

/**
 * Save result codes. `clamped`, `invalid`, `unknownKey`, `readOnly` name a key (never its value);
 * `storageReadOnly` / `storageWriteFailed`: nothing was saved; `storageDraft` / `storagePaused`: the output
 * folder check of the save (a draft folder, or downloads paused).
 */
export type SettingsWarningCode =
  | 'clamped' | 'invalid' | 'unknownKey' | 'readOnly'
  | 'storageReadOnly' | 'storageWriteFailed' | 'storageDraft' | 'storagePaused'

export interface SettingsWarning {
  code: SettingsWarningCode
  key?: string
  /** Output-storage message (folder path, never a setting value) for `storageDraft` / `storagePaused`. */
  message?: string
}

export interface SettingsSaveResult {
  settings: AppSettingsPublic
  warnings: SettingsWarning[]
}

/** Tag Folders / Browse rules save: on `storageReadOnly` / `storageWriteFailed` the stored (unchanged) rules. */
export interface RulesSaveResult<R> {
  rules: R[]
  warnings: SettingsWarning[]
}

/** On `storageReadOnly` / `storageWriteFailed` the stored (unchanged) names. */
export interface TagDisplayNamesSaveResult {
  names: Record<string, string>
  warnings: SettingsWarning[]
}

/** Why main switched a setting itself (the renderer shows it next to the row). */
export type SettingsForcedReason = 'storageOffline' | 'checkpointRule'

export interface SettingsForcedNotice {
  keys: (keyof AppSettings)[]
  reason: SettingsForcedReason
  at: number
}

/** Built from the schema table (src/shared/settings-schema.ts). */
export { DEFAULT_SETTINGS } from './settings-schema'

export interface ScanScheduleInfo {
  scanIntervalMinutes: number
  nextScanAt: string | null
  nightMode: boolean
  crawlRunning: boolean
}

export interface TagFolderRule {
  id: string
  tagName: string
  /** Empty = auto under {type}/{baseModel}/{subfolder}. Set only for fully custom disk paths. */
  folderPath: string
  /** Disk subfolder under each base model (e.g. "style"). Defaults to tag name when empty. */
  subfolderName?: string
  /**
   * Created via Tag folders → Custom folder assignments. Kept in that section after save
   * even when folderPath sits under LoRA/Checkpoint roots (otherwise it only appears in the tag table).
   * Personal library label + folder — auto Civitai download routing ignores folderPath
   * (uses the app tag subfolder under LoRA/Checkpoint roots instead).
   */
  customAssignment?: boolean
  /**
   * Declared model type for models in this custom assignment folder (Library filters).
   * Only meaningful with customAssignment.
   */
  assignmentModelType?: 'LORA' | 'Checkpoint'
  /**
   * Declared base model for models in this custom assignment folder (e.g. Flux, SDXL).
   * Only meaningful with customAssignment.
   */
  assignmentBaseModel?: string
  /**
   * Folder-match priority when a model has several assigned tags.
   * Default 1 (omit). 0 = fixed (always wins auto-routing). Higher beats lower; negatives lose to 1+.
   * Manually locked library rows (`routingLocked`) still beat every rule priority.
   */
  priority?: number
}

export interface WatchRule {
  id: string
  name: string
  enabled: boolean
  query: string
  /** Comma-separated base model names from Civitai API */
  baseModels: string
  modelType: 'LORA' | 'Checkpoint'
  /** What content to include in API search results */
  contentFilter: ContentFilter
  autoDownloadNew: boolean
  /** When set, poll GET /models/{id} (one API call) instead of paginated catalog search */
  modelId?: number
  /** Creator username filter (API ?username=) */
  username?: string
  sort?: CivitaiSort
  period?: CivitaiPeriod
  /** Checkpoint only: one of the CheckpointType values */
  checkpointType?: CheckpointType | ''
}

export interface RuleCrawlStatus {
  backfillPage: number
  hasCursor: boolean
  catalogPasses: number
  lastPeekAt: string | null
  /** Newest-page peeks this app/harvest session (not persisted). */
  peekCount: number
}

export interface CivitaiImage {
  url: string
  width?: number
  height?: number
  type?: string
  nsfw?: boolean | string
  nsfwLevel?: number
}

export interface CivitaiFile {
  id: number
  name: string
  sizeKB?: number
  type: string
  metadata?: { format?: string; size?: string; fp?: string }
  hashes?: Record<string, string>
  downloadUrl?: string
}

export interface CivitaiModelVersion {
  id: number
  name: string
  /** Present on GET /model-versions/{id} payloads. */
  modelId?: number
  nsfwLevel?: number
  createdAt: string
  updatedAt?: string
  /** ISO timestamp when this version was published — Civitai /models search returns it. */
  publishedAt?: string | null
  status?: string
  availability?: string
  earlyAccessEndsAt?: string | null
  checkPermission?: boolean
  requireAuth?: boolean
  additionalResourceCharge?: boolean
  /**
   * Paid-access gate from GET /model-versions/{id}. `{ permanent: true }` means the version
   * stays behind a Buzz / subscription paywall with no scheduled public unlock — Civitai
   * still returns 401/403 even when an API key is set, until the user pays. The mini endpoint
   * omits this field, so callers must fetch the full version when 401/403 appears with an API
   * key set and no other EA indicator.
   */
  paidAccess?: { permanent?: boolean; endsAt?: string | null }
  /** GET /model-versions/{id}: 'Download' when the files may be downloaded. */
  usageControl?: string
  baseModel: string
  baseModelType?: string
  description?: string
  trainedWords?: string[]
  stats?: { downloadCount?: number; thumbsUpCount?: number }
  files: CivitaiFile[]
  images?: CivitaiImage[]
  downloadUrl?: string
}

export interface CivitaiModel {
  id: number
  name: string
  type: string
  description?: string
  nsfw?: boolean
  nsfwLevel?: number
  mode?: 'Archived' | 'TakenDown' | string | null
  tags?: string[]
  stats?: { downloadCount?: number; thumbsUpCount?: number; commentCount?: number }
  allowCommercialUse?: unknown
  allowDerivatives?: boolean
  allowNoCredit?: boolean
  allowDifferentLicense?: boolean
  modelVersions: CivitaiModelVersion[]
  creator?: { username?: string; image?: string }
  /** Present on some API payloads even when modelVersions is empty. */
  baseModels?: string[]
  availability?: string
  supportsGeneration?: boolean
}

export interface CivitaiSearchResult {
  items: CivitaiModel[]
  metadata: {
    totalItems?: number
    currentPage?: number
    pageSize?: number
    totalPages?: number
    nextCursor?: string
    nextPage?: string
  }
}

export interface WatchRuleSearchOptions {
  page?: number
  cursor?: string
  apiTag?: string
  /** Per-domain cursors when loading more with both .com and .red */
  domainCursors?: Partial<Record<CivitaiDomain, string>>
}

export type ActivityLevel = 'info' | 'success' | 'warn' | 'error'

/** What triggered this log line — helps separate scheduled scans from manual browse / crawl. */
export type ActivitySource =
  | 'scheduled'
  | 'manual'
  | 'crawl'
  | 'download'
  | 'library'
  | 'system'

export interface ActivityEntry {
  id: string
  timestamp: string
  level: ActivityLevel
  /** Frozen English (file log, topic filters, fallback, older builds); the UI shows `messageMsg`. */
  message: string
  /** The line's code and values (src/shared/activity-message.ts); missing on lines of older builds. */
  messageMsg?: ActivityMessage
  source?: ActivitySource
  ruleId?: string
  modelId?: number
  versionId?: number
}

/** Optional model context attached when writing activity log lines. */
export interface ActivityLogMeta {
  modelId?: number
  versionId?: number
}

/** A line is `activityMessage(code, vars)` — the frozen English with its code, never a bare string. */
export type ActivityLogFn = (
  level: ActivityLevel,
  text: ActivityText,
  ruleId?: string,
  meta?: ActivityLogMeta
) => void

export type AppStatus =
  | 'idle'
  | 'scanning'
  | 'checking'
  | 'downloading'

export interface DownloadProgress {
  queueId: string
  modelId: number
  versionId: number
  modelName: string
  slug: string
  previewUrl?: string
  routingTag: string
  bytesReceived: number
  totalBytes: number
  /** Full version/access/file/output checks passed; this is no longer a metadata probe. */
  downloadReady?: boolean
  phase: 'model' | 'preview' | 'swarm' | 'done'
  speedBps: number
  connections?: number
  transferMode?: 'multipart' | 'single'
}

export type DownloadQueueStatus = 'queued' | 'downloading' | 'done' | 'failed' | 'skipped' | 'deferred'

export interface DownloadQueueState {
  items: DownloadQueueItem[]
  paused: boolean
  /** Unique versions fully downloaded in this main-process session; never restored from disk. */
  sessionDownloadCount?: number
  /** Epoch ms until which nothing new starts after a 429 (only while the wait runs; never saved). */
  rateLimitedUntil?: number
}

/** Byte progress of rows that are downloading; structural changes still arrive as a full `DownloadQueueState`. */
export type DownloadQueueProgressRow = Pick<
  DownloadQueueItem,
  'id' | 'bytesReceived' | 'totalBytes' | 'speedBps' | 'phase' | 'connections' | 'transferMode'
>

export interface DownloadQueueProgressDelta {
  items: DownloadQueueProgressRow[]
}

export interface DownloadQueueItem {
  id: string
  modelId: number
  versionId: number
  /** File explicitly selected through an Incomplete Civitai URL. */
  fileId?: number
  modelName: string
  slug: string
  previewUrl?: string
  routingTag: string
  modelType: string
  /** Civitai base model (e.g. SDXL) for `{typeRoot}/{baseModel}/{tag}` layout. */
  baseModel?: string
  author?: string
  civitaiTags?: string[]
  /** Expected file size when known (browse / Civitai API). */
  fileSizeBytes?: number
  /** Civitai content rating when known at enqueue time. */
  nsfw?: boolean
  nsfwLevel?: number
  /** True when the user explicitly queued from Browse/Library — affects gallery highlighting. */
  manual?: boolean
  /** Captured at enqueue so a pack's remaining downloads keep their original badge. */
  origin?: 'browse' | 'updates'
  /** Prepared for transfer in this session; retained while paused, reset on retry/restart. */
  downloadReady?: boolean
  /** False until this attempt receives real model data from the download endpoint. */
  accessChecked?: boolean
  /** When set, pump may run this row even while the global queue is paused (Download now). */
  runImmediate?: boolean
  /** Civitai version title (shown in strip / cards). */
  versionName?: string
  /** Set on restore when this row was actively downloading before shutdown (do not treat as stale auto-queue). */
  interruptedResume?: boolean
  /** Civitai granted this item's access attempt; in memory only (never persisted or restored). */
  accessGrantedAt?: string
  /** An access attempt waiting for a free slot. Only in `getState()` snapshots, never on the live item or disk. */
  accessWaiting?: boolean
  sourceDomain?: CivitaiDomain
  status: DownloadQueueStatus
  /** True only after a new model transfer, validation and inventory save all succeed. */
  downloadedFromNetwork?: boolean
  bytesReceived: number
  totalBytes: number
  phase: DownloadProgress['phase']
  speedBps: number
  queuedAt: string
  startedAt?: string
  completedAt?: string
  reason?: string
  /** Code of `reason` (trusted only while its English text equals `reason`). */
  reasonCode?: DownloadReasonCode
  reasonParams?: DownloadReasonParams
  outputFolder: string
  failureKind?: DeferredFailureKind
  connections?: number
  transferMode?: 'multipart' | 'single'
}

export type DeferredFailureKind =
  | 'auth'
  | 'forbidden'
  | 'not_found'
  | 'rate_limit'
  | 'interrupted'
  | 'early_access'

export type DeferredSource = 'manual' | 'harvest' | 'download'

export interface DeferredDownload {
  modelId: number
  versionId: number
  modelName: string
  /** Civitai version title when known (e.g. style name in a LoRA pack). */
  versionName?: string
  modelType: string
  routingTag: string
  previewUrl?: string
  outputFolder: string
  reason: string
  failureKind: DeferredFailureKind
  deferredAt: string
  lastAttemptAt: string
  attemptCount: number
  /** Advertised unlock time; becoming due requires API confirmation before automatic retry. */
  earlyAccessEndsAt?: string
  /** Set only after the full API confirms Public access; a passed deadline is not confirmation. */
  accessConfirmedAt?: string
  /** Civitai tags at defer time — plan Tag folders before download. */
  civitaiTags?: string[]
  downloadCount?: number
  thumbsUpCount?: number
  /** From Civitai mini API — extra Buzz beyond base workflow cost */
  additionalResourceCharge?: boolean
  freeTrialLimit?: number | null
  /** Civitai base model (e.g. SDXL) — for Early access sidebar filter. */
  baseModel?: string
  /** manual = user queued from Browse; harvest = Watch rule crawl; download = auto pipeline defer. */
  deferredSource?: DeferredSource
}

export interface PendingVersion {
  modelId: number
  modelName: string
  versionId: number
  versionName: string
  baseModel: string
  author: string
  previewUrl?: string
  existingFolder: string
  /** Total Civitai versions on the model when the pending row was created. */
  totalVersions?: number
  /** User skipped this offer on Updates (persisted; hidden unless Show skipped). */
  skipped?: boolean
  /**
   * User forgot this Updates offer permanently (this version only; not the whole model).
   * Hidden unless Show forgotten.
   */
  forgotten?: boolean
  /** Civitai model type (LORA, Checkpoint, VAE, …). */
  modelType?: string
  nsfw?: boolean
  nsfwLevel?: number
  civitaiTags?: string[]
  /** ISO timestamp when the offer was first detected. */
  detectedAt?: string
  downloadCount?: number
  thumbsUpCount?: number
  modelDescription?: string
  versionDescription?: string
}

/**
 * Model requiring manual review: missing API versions or invalid downloaded weights.
 * Invalid files stay here until an explicit URL retry; API metadata alone cannot repair them.
 */
export interface IncompleteModel {
  modelId: number
  modelName: string
  modelType: string
  author: string
  baseModel: string
  tags: string[]
  pageUrl: string
  sourceDomain: CivitaiDomain
  previewUrl?: string
  /** Filled after HTML scrape, pasted download URL, or when /models/{id} starts returning versions. */
  resolvedVersionId?: number
  resolvedVersionName?: string
  detectedAt: string
  lastCheckedAt: string
  lastError?: string
  /** The API knows the version, but its downloaded weights failed validation. */
  failureKind?: 'invalid_file'
  nsfw?: boolean
  nsfwLevel?: number
}

/** Calendar-day 404 confirmations before a model is marked Unavailable. */
export const MAX_MISSING_CONFIRM_HITS = 10

export type MissingModelStatus = 'suspect' | 'unavailable'

/** What the Civitai download link answered for the Missing row's version (no answer = no verdict). */
export type MissingLinkStatus = 'available' | 'not_found'

/**
 * Model that returned Civitai API 404. Hit count rises at most once per calendar day;
 * at MAX_MISSING_CONFIRM_HITS it becomes Unavailable.
 */
export interface MissingModel {
  modelId: number
  versionId?: number
  modelName: string
  modelType: string
  author: string
  baseModel: string
  previewUrl?: string
  pageUrl: string
  sourceDomain: CivitaiDomain
  hitCount: number
  status: MissingModelStatus
  firstSeenAt: string
  lastHitAt: string
  lastError?: string
  /** Model was Early access / awaiting before (or when) it hit 404 — keep awaiting border color as dashed. */
  fromEarlyAccess?: boolean
  /**
   * User acknowledged this entry — still verified until Unavailable, but not treated as “new”
   * for tab badge / sort priority, and hidden by Missing's Hide seen filter.
   */
  acknowledged?: boolean
  downloadCount?: number
  thumbsUpCount?: number
  /** Download link verdict for `versionId`; not_found = Civitai does not serve the file (no Download). */
  linkStatus?: MissingLinkStatus
  linkCheckedAt?: string
}

export type IncompleteDownloadResult =
  | {
      status: 'queued'
      modelId: number
      versionId: number
      browseModel?: WatchRuleTestModel
    }
  | { status: 'need_url'; modelId: number; reason: string }
  | { status: 'skipped'; modelId: number; reason: string }
  | { status: 'failed'; modelId: number; reason: string }

export interface DownloadRequest {
  modelId: number
  versionId?: number
  /** Restrict transfer to this API file in the selected version. */
  fileId?: number
  routingTag?: string
  force?: boolean
  /** Explicit queue action: bypass tag pause/skip for this version only, without forcing overwrite or bypassing Ban/Forget/access gates. */
  allowTagSkip?: boolean
  modelName?: string
  modelType?: string
  author?: string
  /** Civitai site this model was found on (required when using both .com and .red) */
  sourceDomain?: CivitaiDomain
  /** Preview URL already shown in UI — reuse instead of re-resolving from API. */
  previewUrl?: string
  /** Skip the metadata early-access gates; set only by the queue for a user's access attempt. */
  accessOverride?: boolean
}

/** What the Civitai download link request answered when it refused (no answer = network). */
export interface CivitaiAccessOutcome {
  kind: 'early_access' | 'auth' | 'forbidden' | 'rate_limited' | 'cloudflare' | 'http_error' | 'unexpected'
  /** Unlock time named by a 403 Early Access answer. */
  deadline?: string
}

/** One user click to ask Civitai for a version past the metadata early-access gate. */
export interface AccessAttemptRequest {
  modelId: number
  versionId: number
  sourceDomain?: CivitaiDomain
  modelName?: string
  versionName?: string
  previewUrl?: string
  routingTag?: string
  modelType?: string
  baseModel?: string
  author?: string
  civitaiTags?: string[]
  fileSizeBytes?: number
  nsfw?: boolean
  nsfwLevel?: number
}

export type AccessAttemptRejection =
  | 'invalid'
  | 'no_key'
  | 'no_folder'
  | 'legacy_path'
  | 'busy'
  | 'in_library'
  /** Banned version or model: Unban allows it again. */
  | 'blocked'
  /** Forgotten version or model (Forget): Unban does not help. */
  | 'forgotten'
  | 'too_many_waiting'

export type AccessAttemptResult =
  | { status: 'started'; id: string }
  /** All download slots are in use: the attempt waits and starts when one frees (in memory only). */
  | { status: 'queued'; id: string }
  /** `rate_limit`: the queue-wide wait after a 429; the UI gate comes from the queue state. */
  | { status: 'throttled'; retryAfterMs: number; reason?: 'rate_limit' }
  | { status: 'rejected'; reason: AccessAttemptRejection }

/**
 * `download:accessOutcome` codes (no text). Every access run sends `started`, at most one `granted`
 * and exactly one terminal code; a waiting attempt that never started sends only `stopped`.
 */
export type AccessOutcomeCode =
  | 'started'
  | 'granted'
  | 'downloaded'
  | 'not_unlocked'
  | 'key'
  | 'limited'
  | 'no_answer'
  | 'gone'
  | 'stopped'

export type AccessStopReason =
  | 'cancelled'
  | 'removed'
  | 'paused'
  | 'disk_full'
  | 'skipped'
  | 'owned'
  | 'limited'
  | 'unavailable'

export interface AccessOutcomeEvent {
  versionId: number
  itemId: string
  outcome: AccessOutcomeCode
  reason?: AccessStopReason
  /** Unlock time from a 403 Early Access answer (`not_unlocked`). */
  deadline?: string
}

export interface DownloadResult {
  status: 'downloaded' | 'skipped' | 'failed' | 'deferred'
  /** Existing-file adoption is false; true only after transferring and validating new weights. */
  downloadedFromNetwork?: boolean
  reason?: string
  /** The renderer shows localized text for this code; `reason` stays the frozen English text. */
  reasonCode?: DownloadReasonCode
  reasonParams?: DownloadReasonParams
  failureKind?: DeferredFailureKind
  earlyAccessEndsAt?: string
  slug?: string
  paths?: string[]
  modelId: number
  versionId: number
  civitaiTags?: string[]
  transferMode?: 'multipart' | 'single'
  connectionsUsed?: number
  /** Set when the Civitai download link request refused this download. */
  accessOutcome?: CivitaiAccessOutcome
}

export interface RuleQueueAllResult {
  queued: number
  newModels: number
  newVersions: number
  upToDate: number
  pagesProcessed: number
  reachedEnd: boolean
  errors: string[]
}

export interface CivitaiEnums {
  ModelType: string[]
  BaseModel: string[]
  ActiveBaseModel: string[]
}

export interface PreviewResolveRequest {
  modelId: number
  versionId: number
  /** Crawl/search source — overridden to .red when API marks model NSFW / R+. */
  sourceDomain?: CivitaiDomain
  nsfw?: boolean
  nsfwLevel?: number
  /**
   * Only return images attached to this version (no cross-version fallback).
   * Used by Model details “Load previews”.
   */
  strictVersion?: boolean
  /** Re-download disk cache when broken preview retry runs in Browse. */
  refreshCache?: boolean
  /** User-visible fetch — bypass background harvest pacing queue. */
  interactive?: boolean
  /** Full version gallery; bypass card cache and keep alternate image sources grouped. */
  gallery?: boolean
}

export interface PreviewResolveResult {
  modelId: number
  versionId: number
  previewUrl?: string
  previewUrls: string[]
  /** One item per actual image; each item contains cache/CDN fallback sources. */
  previewImages?: string[][]
  videoPreviewUrl?: string
  videoPreviewUrls?: string[]
}

/** Persisted Civitai video preview metadata per version (survives app restart). */
export interface VersionVideoPreviewMeta {
  versionId: number
  modelId: number
  videoPreviewUrl?: string
  videoPreviewUrls?: string[]
  /** Confirmed after API/hover check — this version has no Civitai video preview. */
  noVideo?: boolean
}

export interface WatchRuleTestModel {
  id: number
  versionId: number
  name: string
  /** Civitai version title when known (e.g. Flux-Style-v2). */
  versionName?: string
  /** Civitai model page description (video modality detection). */
  modelDescription?: string
  /** Civitai version description (video modality detection). */
  versionDescription?: string
  type: string
  baseModel: string
  previewUrl?: string
  previewUrls?: string[]
  /** Raw Civitai video URLs for hover preview when browseVideoPreviews is enabled. */
  videoPreviewUrl?: string
  videoPreviewUrls?: string[]
  pageUrl?: string
  tags: string[]
  creator?: string
  nsfw?: boolean
  nsfwLevel?: number
  inInventory: boolean
  /** The parent model has an owned version; known before Library metadata hydrates. */
  hasOwnedVersion?: boolean
  isBanned: boolean
  /** Current local deferred membership, included before full page lists hydrate. */
  isAwaitingAccess?: boolean
  /** Queue metadata is still being checked; do not flash it under Hide awaiting. */
  isAccessChecking?: boolean
  isEarlyAccess?: boolean
  earlyAccessEndsAt?: string
  /** ISO timestamp version was published — used by Browse `published` sort. */
  publishedAt?: string | null
  /** Which Civitai site this result came from */
  sourceDomain?: CivitaiDomain
  downloadCount?: number
  thumbsUpCount?: number
  /** A CheckpointType value */
  baseModelType?: string
  civitaiMode?: string | null
  trainedWords?: string[]
  /** Primary model file size from Civitai API */
  fileSizeBytes?: number
  /** Primary Civitai model file name (tier detection for HIGH/LOW pairs). */
  primaryFileName?: string
  /**
   * Same Civitai model page has multiple versions on the same base (LoRA packs).
   * Browse shows each as its own card. Unowned siblings of an owned model are Updates.
   */
  packSibling?: boolean
}

export interface BannedModel {
  modelId: number
  modelName: string
  bannedAt: string
  versionId?: number
  previewUrl?: string
  pageUrl?: string
  sourceDomain?: CivitaiDomain
  author?: string
  baseModel?: string
  modelType?: string
  tags?: string[]
  /** Always 'manual' for banned_models rows. */
  reason?: 'manual'
  /** Hidden everywhere unless Show forgotten (Missing). */
  forgotten?: boolean
  downloadCount?: number
  thumbsUpCount?: number
}

/** Optional metadata when banning — stored for Missing review (no swarm.json). */
export type BanModelStub = {
  modelName?: string
  versionId?: number
  previewUrl?: string
  pageUrl?: string
  sourceDomain?: CivitaiDomain
  author?: string
  baseModel?: string
  modelType?: string
  tags?: string[]
  downloadCount?: number
  thumbsUpCount?: number
}

/** Pause (Browse exclude) vs permanent ban-by-tag (Missing). */
export type TagPolicyKind = 'paused' | 'banned'

/** Model skipped by pause/ban tag — review stub in Missing (not a hard model ban). */
export interface TagSkipReview {
  modelId: number
  versionId?: number
  modelName: string
  modelType: string
  author: string
  baseModel: string
  previewUrl?: string
  pageUrl: string
  sourceDomain: CivitaiDomain
  tags: string[]
  blockedTag: string
  /** Model tag that matched the blocked tag (exact/alias). */
  matchedModelTag?: string
  /** paused = Browse exclude; banned = permanent ban-by-tag */
  policy: TagPolicyKind
  hitCount: number
  firstSeenAt: string
  lastSeenAt: string
  acknowledged?: boolean
  downloadCount?: number
  thumbsUpCount?: number
}

/** Cap stored tag-skip review stubs (oldest pruned). */
export const MAX_TAG_SKIP_REVIEWS = 500

export type ExclusionKind =
  | 'missing'
  | 'bannedManual'
  | 'bannedByTag'
  | 'pausedByTag'
  | 'forgotten'
  /** Reversible version ban stored independently from Updates Skip. */
  | 'excludedVersion'

/** Unified Missing-page row: 404 missing, manual ban, tag-skip, or version exclude. */
export interface ExclusionReviewItem {
  kind: ExclusionKind
  modelId: number
  versionId?: number
  /** Civitai version title when known (version excludes). */
  versionName?: string
  modelName: string
  modelType?: string
  author?: string
  baseModel?: string
  previewUrl?: string
  pageUrl?: string
  sourceDomain?: CivitaiDomain
  tags?: string[]
  /** Sort / “when” timestamp */
  at: string
  blockedTag?: string
  /** Model tag that matched blockedTag (for tag-skip kinds). */
  matchedModelTag?: string
  hitCount?: number
  status?: MissingModelStatus
  acknowledged?: boolean
  fromEarlyAccess?: boolean
  downloadCount?: number
  thumbsUpCount?: number
}

/**
 * Progress while applying a Tag Folders / Browse block. `message` is main's frozen English and `messageMsg` its code
 * for the UI language (`tag-apply-message.ts`); both or neither.
 */
export type HiddenTagApplyProgress = HiddenTagApplyProgressBase & TagApplyMessageFields

interface HiddenTagApplyProgressBase {
  phase: 'purge' | 'scan' | 'cleanup' | 'refresh' | 'done'
  tags: string[]
  scanned: number
  total: number
  matched: number
  purged: number
  staleRemoved: number
}

export interface TagCount {
  name: string
  total: number
  missing: number
  fromCom?: number
  fromRed?: number
}

export interface WatchRuleTestResult {
  totalItems?: number
  totalPages?: number
  pageSize: number
  currentPage: number
  nextCursor?: string | null
  /** Active pagination cursor per domain (both-mode browse) */
  domainCursors?: Partial<Record<CivitaiDomain, string | null>>
  searchApiTag?: string | null
  baseModelsInResults: string[]
  tagsInResults: TagCount[]
  sampleModels: WatchRuleTestModel[]
  enums: {
    modelTypes: string[]
    baseModels: string[]
    sortOptions: string[]
  }
  /** Set when grid is updated by night/crawl mode */
  crawlSource?: 'night' | 'queue'
}

export interface CrawlPagePayload {
  ruleId: string
  ruleName: string
  pageNumber: number
  /** Models newly added to the accumulated browse gallery on this page */
  pageModelsAdded?: number
  /** Models returned on this API page (before dedupe) */
  pageModelsOnPage?: number
  /** Deduplicated accumulated Browse catalog across all enabled rules, not only ruleId. */
  galleryTotal?: number
  /** Owned / new / excluded breakdown for the progress bar (works even when gallery cards are quiet). */
  galleryStats?: BrowseGalleryStats
  /** Backfill reached catalog end on this page */
  catalogComplete?: boolean
  /** More catalog pages remain (this domain cursor or another search domain) */
  hasMorePages?: boolean
  /** Models queued for download from this API page */
  pageQueued?: number
  /** Downloadable new/update finds on this page (excludes pause/ban/forgotten). */
  pageFound?: number
  /**
   * `delta` — result.sampleModels are this page only; renderer merges into live gallery.
   * `full` — replace live gallery (snapshots / quiet empty / resets).
   */
  galleryMode?: 'delta' | 'full'
  /**
   * Bumped whenever the Browse gallery is cleared (rule change, Harvest toggle, domain change).
   * Renderer ignores pages with an older generation so late pages from a stopped crawl
   * cannot re-seed the previous base-model results.
   */
  galleryGeneration?: number
  /** Card patch from a user action (ban, unban, allow version, removed, recheck) — not crawl content. */
  galleryPatch?: boolean
  result: WatchRuleTestResult
}

/** Counts across all enabled Browse rules, deduplicated by version; also used without mounted cards. */
export interface BrowseGalleryStats {
  owned: number
  excluded: number
  skipTag: number
  awaiting: number
  /** Owned model, newer version — waits on New Versions (not auto-queued). */
  awaitingConfirm: number
  missing: number
  total: number
}

/**
 * Right-side status hint (always shown during Harvest): `detail` is the frozen English sentence, `detailMsg` its code
 * for the UI language (`crawl-detail.ts`); both or neither. Prefer concrete verbs ("Tag 2/5…").
 * (Local SQLite card cache is silent — do not surface as "Saving…".)
 */
export type CrawlProgressPayload = CrawlProgressBase & CrawlDetailFields

interface CrawlProgressBase {
  ruleId: string
  ruleName: string
  /**
   * All enabled rules in this peek / wait cycle (status bar lists them).
   * `ruleName` remains the rule currently fetching or the primary focus.
   */
  ruleNames?: string[]
  phase:
    | 'fetching'
    | 'waiting'
    | 'fetching-tags'
    | 'page-done'
    | 'catalog-complete'
    /** Post-API work: gallery merge, preview cache, queue reconcile — not Civitai HTTP. */
    | 'processing'
  pageNumber?: number
  /** Entire enabled-rule Browse catalog; ruleId identifies the current scan only. */
  galleryTotal?: number
  galleryStats?: BrowseGalleryStats
  domain?: CivitaiDomain
  /** After a page finishes — Civitai has more catalog pages */
  hasMorePages?: boolean
  catalogComplete?: boolean
  pageModelsOnPage?: number
  /** Models queued for download from this API page (status: Download starting…) */
  pageQueued?: number
  /**
   * New models + owned-model updates found on this page that are downloadable
   * (not pause/ban/forgotten / early-access-only). Drives the status-bar “found” cue.
   */
  pageFound?: number
  /** Raw models returned on this API page before rule filters */
  apiModelsOnPage?: number
  /** When phase is waiting — ms until next peek (initial; use waitUntil for live countdown) */
  waitMs?: number
  /** When phase is waiting — epoch ms when the peek cooldown ends */
  waitUntil?: number
  /** Supplemental tag API fetch (phase fetching-tags) */
  tagFetchStep?: number
  tagFetchTotal?: number
  fetchTagLabel?: string
  /** Raw models returned from tag API calls this page */
  fetchLoaded?: number
  /** Kept — fuzzy match to rule keywords */
  fetchMatched?: number
  /** Dropped — no keyword/tag match */
  fetchSkipped?: number
  /** Already on primary query page — not counted as matched/skipped */
  fetchDuplicates?: number
  /** What the current Civitai HTTP call is for (status bar). */
  fetchPurpose?: 'peek' | 'catalog' | 'scan' | 'tag' | 'library'
  /** Bumped when a new Civitai page fetch starts — ignores stale post-page status. */
  statusSeq?: number
  /** Seq captured when this page's post-API work started (must match crawlStatusSeq to publish). */
  gateSeq?: number
}

export interface ScanResult {
  ruleId: string
  ruleName: string
  newModels: number
  newVersions: number
  upToDate: number
  autoQueued?: number
  errors: string[]
}

export interface LibraryVersionScanProgress {
  current: number
  total: number
  modelName: string
}

export interface LibraryVersionScanResult {
  modelsChecked: number
  modelsSkipped: number
  newVersions: number
  upToDate: number
  errors: string[]
}

export interface InventorySnapshot {
  versionIds: Set<number>
  versionsByModel: Map<number, InventoryRecord[]>
  ignoredModelIds: Set<number>
  slugsByFolder: Map<string, Set<string>>
}

export interface SuspiciousLibraryFile {
  modelId: number
  versionId: number
  modelName: string
  versionName: string
  modelPath: string
  diskBytes: number
  expectedBytes?: number
  reason: 'invalid_format'
  validationError: string
  quarantinePath?: string
  repairError?: string
}

export interface InventoryGetResult {
  items: InventoryRecord[]
  removedMissing: number
  repairedPreviews: number
  repairedRatings?: number
  /** Invalid Swarm resolutions or invented LoRA usage hints repaired by explicit Sync. */
  repairedSwarmHints?: number
  /** Structurally invalid files removed from owned inventory during explicit Sync. */
  suspiciousFileCount?: number
  suspiciousFiles?: SuspiciousLibraryFile[]
  invalidFilesQueued?: number
  unreadableFileCount?: number
  enrichedMeta?: number
  hashesBackfilled?: number
  /** Models scanned during syncDisk */
  checked?: number
  /** New models registered from disk during syncDisk */
  importedFromDisk?: number
  /** Existing inventory rows relinked to on-disk paths */
  relinkedFromDisk?: number
  /** On-disk model files scanned for import */
  diskScanned?: number
  /** Local/custom (no swarm) rows newly registered */
  importedLocalFromDisk?: number
  /** Local rows marked as SHA256 duplicates of another library file */
  localDuplicatesMarked?: number
  /** Local rows promoted to real Civitai version IDs via hash lookup */
  localPromoted?: number
  /** Local rows still unrecognized after recognition */
  localStillUnrecognized?: number
  /** Set when LoRA/Checkpoint drive is offline — sync was skipped */
  storageError?: string
  /** Change-log revision and epoch of `items`; the base for inventory:getDelta. */
  revision?: number
  epoch?: string
  /** Some `previewPath`s were blanked because their drive is offline; only a full reload restores them. */
  previewsMasked?: boolean
  /** A maintenance-job Sync stopped by Cancel (the later phases did not run). */
  cancelled?: boolean
  /** A maintenance-job Sync did not start because this job runs. */
  maintenanceBusy?: 'sync' | 'rename' | 'hashVerify' | 'videoSync'
}

/** inventory:getDelta: rows changed after `since`; `full` (empty lists) when that base is unknown. */
export interface InventoryDeltaResult {
  epoch: string
  since: number
  revision: number
  full: boolean
  upserted: InventoryRecord[]
  removedIds: number[]
  /** Some upserted `previewPath`s were blanked because their drive is offline. */
  previewsMasked?: boolean
}

export interface InventoryGetOptions {
  /** Scan disk for missing files and enrich file metadata (slow on large libraries) */
  syncDisk?: boolean
  /** Legacy option; Sync no longer hashes files automatically. */
  skipHashBackfill?: boolean
  /**
   * Skip writing .civitai.json / swarm civitai.* identity files.
   * Startup uses this — downloads already write IDs; manual Sync still backfills legacy files.
   */
  skipIdentityBackfill?: boolean
  /**
   * Skip walking output folders for new/orphan files.
   * Useful for fast startup — still verifies inventory paths exist.
   */
  skipDiskImport?: boolean
  /**
   * Only walk disk for new models (no per-inventory existsSync pass).
   * Used as a background follow-up after a fast startup check.
   */
  diskImportOnly?: boolean
  repairPreviews?: boolean
  maxRepairs?: number
  /** Settings Sync runs as a maintenance job (one at a time, Cancel, last result in main). */
  maintenanceJob?: boolean
}

export interface InventoryRecord {
  modelId: number
  versionId: number
  slug: string
  modelName: string
  versionName: string
  author: string
  baseModel: string
  /**
   * LoRA / Checkpoint (etc). Empty = infer from output path under Settings roots,
   * or from a matching custom folder assignment.
   */
  modelType?: string
  routingTag: string
  /** When true, tag bulk-assign must not move this model (Library manual placement). */
  routingLocked?: boolean
  outputFolder: string
  modelPath: string
  previewPath: string
  swarmPath: string
  downloadedAt: string
  ignored: boolean
  /** Civitai model tags saved at download time — for later folder sorting */
  civitaiTags?: string[]
  fileSizeBytes?: number
  fileFp?: string
  fileVariant?: string
  trainingResolution?: string
  isNsfw?: boolean
  nsfwLevel?: number
  /** First seen in awaiting-access (early access) before successful download */
  awaitingSince?: string
  /** Civitai site this file was downloaded from */
  civitaiDomain?: CivitaiDomain
  downloadCount?: number
  thumbsUpCount?: number
  checkpointType?: string
  civitaiMode?: string
  fileHashSha256?: string
  /**
   * `local` = custom / no-swarm import (synthetic negative versionId).
   * `civitai` = normal library row. Undefined treated as civitai unless versionId < 0.
   */
  origin?: 'civitai' | 'local'
  /** When SHA256 matches another library file, points at that versionId. */
  duplicateOfVersionId?: number
  /** Joined name + description text for video modality badge detection. */
  modalityText?: string
  /** Civitai primary file name at download (HIGH/LOW pair detection). */
  primaryFileName?: string
}

export interface CivitaiModelDetailVersion {
  id: number
  name: string
  /** Civitai "About this version" text (plain). */
  versionDescription?: string
  /** Raw HTML from Civitai version description (sanitize before render). */
  versionDescriptionHtml?: string
  baseModel: string
  createdAt?: string
  /** When this version became public (Civitai publishedAt) — used by Browse published sort. */
  publishedAt?: string | null
  downloadCount?: number
  thumbsUpCount?: number
  previewUrl?: string
  /** All candidate preview URLs for this version (when API provides them). */
  previewUrls?: string[]
  videoPreviewUrl?: string
  videoPreviewUrls?: string[]
  availability?: string
  earlyAccessEndsAt?: string | null
  nsfw?: boolean
  nsfwLevel?: number
}

export interface CivitaiModelDetail {
  modelId: number
  versionId: number
  name: string
  versionName: string
  /** Civitai model page "Description" text (plain). */
  modelDescription?: string
  /** Raw HTML from Civitai model description (sanitize before render). */
  modelDescriptionHtml?: string
  type: string
  baseModel: string
  baseModelType?: string
  creator?: string
  tags: string[]
  downloadCount?: number
  thumbsUpCount?: number
  license: {
    commercialUse: string
    derivatives?: boolean
    noCredit?: boolean
    differentLicense?: boolean
  }
  mode?: string | null
  trainedWords?: string[]
  trainedWordsSource?: 'swarm' | 'api'
  pageUrl: string
  nsfw?: boolean
  nsfwLevel?: number
  sourceDomain: CivitaiDomain
  /** All Civitai versions for this model (newest first). */
  versions: CivitaiModelDetailVersion[]
  /** True when Civitai API failed and detail was built from on-disk swarm.json only. */
  loadedOffline?: boolean
  /** SwarmUI .swarm.json modelspec (from disk when owned, else preview of what download writes). */
  swarmMeta?: {
    source: 'disk' | 'preview'
    title?: string
    description?: string
    date?: string
    author?: string
    tags?: string
    usageHint?: string
    triggerPhrase?: string
    trainedWords?: string[]
    resolution?: string
    modelId?: string
    versionId?: string
    sha256?: string
  }
}

/**
 * `action` is main's frozen English step line and `actionMsg` its code for the UI language
 * (`busy-action.ts`); both or neither.
 */
export type LibrarySyncProgress = LibrarySyncProgressBase & BusyActionFields

interface LibrarySyncProgressBase {
  phase: 'import' | 'checking' | 'metadata' | 'identity' | 'hash' | 'recognize' | 'rename' | 'preview'
  current: number
  total: number
  modelName: string
}

export interface LibraryHashVerifyProgress {
  phase: 'hashing' | 'api'
  current: number
  total: number
  modelName: string
  apiDomain?: CivitaiDomain
}

export interface LibraryHashVerifyResult {
  checked: number
  matched: number
  mismatched: number
  unknownOnCivitai: number
  hashed: number
  errors: string[]
  mismatches: Array<{ modelName: string; versionId: number; expected: string; actual: string; modelPath: string }>
  /** Civitai API sites used during verification */
  apiDomains: CivitaiDomain[]
  /** Where the next run starts (versionId order) and "N of M checked". */
  cursor?: { afterVersionId: number; checked: number; total: number; restarted: boolean }
  /** Stopped by Cancel after the last checked file. */
  cancelled?: boolean
}

export interface VideoPreviewSyncProgress {
  phase: 'checking'
  current: number
  total: number
  modelName: string
}

export interface VideoPreviewSyncResult {
  /** Versions checked in this run (API calls). */
  checked: number
  withVideo: number
  withoutVideo: number
  /** Still unchecked after run (0 when finished). */
  pending: number
  errors: string[]
  /** Stopped by Cancel. */
  cancelled?: boolean
}

export interface VideoPreviewSyncCandidate {
  versionId: number
  modelId: number
  modelName?: string
  sourceDomain?: CivitaiDomain
  nsfw?: boolean
  nsfwLevel?: number
}
