// An Activity log line leaves main as a code. `message` keeps the frozen
// English (fallback for an unknown code, the file log main.log, the topic filters of activity-log-categories /
// activity-log-policy, older builds); `messageMsg` carries the code and its values, is stored with the entry
// (activity_log.message_msg, JSON) and the renderer shows the text in the UI language
// (`src/renderer/src/utils/activity-message.ts`, keys `activityMsg.*`).
// Do not edit a sentence here: en.ts must render the same text.
// A value is data (model / rule / tag names, ids, counts, paths, Civitai and JS error text) or a nested part (a code
// of this table with its own values) for a fixed phrase inside a line. Parts with an empty text are passed as ''.
// Special codes, the same in every language: `text` (a line or part that is data only), `reason` (a download reason
// text of main: the renderer shows downloadReasonText in lt / pl), `joinComma` / `joinSemicolon` (a list).

export const ACTIVITY_MESSAGE_TEXT = {
  /** Data only (a raw error line). */
  text: '{text}',
  /** A download reason text of main (download-reasons / output-paths): data in en, downloadReasonText in lt / pl. */
  reason: '{text}',
  joinComma: '{a}, {b}',
  joinSemicolon: '{a}; {b}',

  // scheduler.ts — Browse / crawl
  browseCriteriaChanged: 'Browse rule criteria changed since last catalog — will re-walk Page 1…N',
  browseCacheEmptyRewalk: 'Browse cache empty for completed catalog — scheduling full re-walk',
  tagPolicyPurged: 'Tag policy: removed {purged} item(s) from download queue',
  tagPolicyRemovedQueued: 'Removed tag policy [{tags}]: queued {total} model(s){parts} · {checked} browse checked',
  tagPolicyPartsBoth: ' ({missing} from Missing, {browse} from browse)',
  tagPolicyPartsMissing: ' ({missing} from Missing)',
  tagPolicyPartsBrowse: ' ({browse} from browse)',
  tagPolicyRemovedRechecked: 'Removed tag policy [{tags}]: re-checked {count} model(s) in browse gallery',
  tagPolicyRemovedRefreshed: 'Removed tag policy [{tags}]: browse refreshed ({count} models; Auto download off)',
  tagPolicyApplied: 'Tag policy [{tags}]: purged {purged} queue, recorded {matched} for Missing, removed {stale} stale',
  pipelineFilled: 'Download pipeline filled — {fromEa} from Early access ready, {filled} from browse gallery',
  missingCheckProbing: 'Missing check: probing {count} model(s) (startup / first library fetch)…',
  missingCheckDone: 'Missing check done — {checked} checked, {recovered} recovered, {confirmed} unavailable',
  missingCheckDoneStopped: 'Missing check done — {checked} checked, {recovered} recovered, {confirmed} unavailable — stopped early (Civitai rate limit)',
  missingCheckFailed: 'Missing check failed: {error}',
  libraryCheckRunning: 'Library version check already running',
  watchScanRunning: 'Watch scan is running — wait for it to finish or try again shortly',
  libraryCheckEmpty: 'Library version check: no models in library yet',
  libraryCheckForce: 'Checking {count} model(s) in your library for new versions (manual full re-check)…',
  libraryCheckStart: 'Checking library for new versions (skips models polled within ~45 min)…',
  libraryCheckDone: 'Library check done — {newVersions} new version(s), {upToDate} up-to-date, {checked} checked{skipped}{errors}',
  libraryCheckDoneSkipped: ', {count} skipped (cooldown / later batch)',
  libraryCheckDoneErrors: ', {count} error(s)',
  libraryCheckFailed: 'Library version check failed: {error}',
  browseSync: 'Browse sync: received {received}, offered {offered}, already pending {pending}{skipped}',
  browseSyncPruned: 'Browse sync: received {received}, offered {offered}, already pending {pending}{skipped} — {count} pruned immediately (base filter?): {ids}',
  /** `list` is the skip counts as sent, e.g. {base-mismatch:2}. */
  browseSyncSkipped: ', skipped {list}',
  updatesOffered: 'Updates: {count} other version(s) offered for model #{modelId}',
  updatesSyncOffered: 'Updates sync: offered {count} missing version(s) from owned / recent models',
  sessionStarting: 'Starting session: restore Browse from cache when possible, then peek for new models…',
  diskSyncSkipped: 'Library disk sync skipped on startup — use Settings → Sync library from disk when needed',
  nightStartedDownloads: 'Harvest: started {count} download(s)',
  downloadsPausedStopped: 'Downloads paused — {cancelled} stopped, {finishing} already complete',
  autoDownloadQueued: 'Auto-download on — queued {count} from browse gallery',
  eaSweepChecking: 'Early access sweep — checking {count} awaiting model(s) against Civitai…',
  eaUnlockedQueued: 'Early access unlocked {unlocked} — queued {promoted} for download',
  eaUnlocked: 'Early access unlocked {unlocked} — queued {promoted}{waiting}{retry}',
  eaUnlockedWaiting: ', {count} waiting for pipeline slots (cap {cap})',
  eaUnlockedRetry: ', {count} need Retry (harvest Checkpoint)',
  eaTopUp: 'Early access pipeline top-up — re-queued {count} ready model(s)',
  eaSweepDone: 'Early access sweep done — {count} still gated (Sub/Buzz or wait clock)',
  eaCheckFailed: 'Early access check failed: {error}',
  incompleteRestored: 'Incomplete: API restored version data for {resolved}/{checked} model(s) — open Incomplete tab to download',
  incompleteRecheckFailed: 'Incomplete recheck failed: {error}',
  domainChanged: 'Search domain changed to {domain} — browse gallery cleared',
  harvestRestored: 'Harvest on — restored {count} Browse card(s) from cache',
  nightSettingsQueued: 'Harvest settings changed — queued {count} from browse gallery',
  checkpointAutoRemoved: 'Removed {count} auto-queued Checkpoint download(s) — queue only manual picks',
  checkpointPaused: 'Checkpoint downloads paused — unpause when ready (only manually queued Checkpoints stay in the list)',
  eaRowsRemoved: 'Removed {count} Early access row(s) — Browse rules off or no longer matching',
  eaRestored: 'Restored {count} Early access model(s) from Browse cache',
  rulesOffHarvestOff: 'All Browse rules disabled — Harvest turned off',
  rulesOffCrawlIdle: 'All Browse rules disabled — crawl idle',
  rulesChangedRestart: 'Browse rules changed — restarting crawl from the beginning',
  setFoldersHarvest: 'Set LoRA and Checkpoint folders in Settings before harvest',
  nightNeedsRule: 'Harvest: enable at least one Browse rule',
  scheduledScanDisabled: 'Scheduled API scan disabled (scan interval = 0)',
  scheduledScanTimer: 'Scheduled API scan timer: every {minutes} min — {rules} enabled rule(s), {domains} domain(s)',
  browsePageNoMatch: 'Browse gallery: API page {page} had {count} model(s) but 0 match rule filters (Keywords / Content / tags)',
  browseCacheUpsertFailed: 'Browse cache upsert failed on page {page}: {error}',
  browsePage: 'Browse gallery: API page {page}, {onPage} on page, +{added} new → {total} total ({domain})',
  browsePageSame: 'Browse gallery: API page {page}, {onPage} on page, +{added} new → {total} total ({domain}) — same models as before (pagination may be stuck; check Activity)',
  browseGalleryFailed: 'Browse gallery update failed: {error}',
  pageFetchIssues: 'Page fetch issues: {errors}',
  catalogZeroMatch: 'Catalog ended with 0 matching models — Civitai returned {count} on last page but rule filters removed all (check Keywords, Content filter, blocked tags)',
  catalogPageEmpty: 'Catalog page empty — no Civitai results for this rule filter',
  catalogCompleteRule: 'Catalog complete for "{rule}" ({domain}) — {pages} page(s), {total} matching in browse gallery',
  nightCrawlStarted: 'Harvest ({mode}): continuous page-by-page crawl started',
  nightModeDownloadAll: 'download all',
  nightModeBackfill: 'backfill',
  browseRestoredSkip: 'Browse: restored {count} card(s) from cache — skipping full Page 1…N for completed rules',
  nightNoRules: 'Harvest: no enabled Browse rules',
  catalogWalk: 'Catalog walk: "{rule}" on {domain}…',
  crawlError: 'Crawl error for "{rule}" ({domain}): {error}',
  catalogsComplete: 'Catalogs complete — peek-only maintenance (waiting for new models)…',
  requeuedInterrupted: 'Re-queued {count} interrupted download(s)',
  continuingBackfill: 'Continuing catalog backfill for remaining rules/domains…',
  startupPeek: 'Startup peek — newest page for {count} rule(s) before catalog backfill…',
  browseUpdateFailed: 'Could not update Browse gallery: {error}',
  startupPeekQueued: 'Startup peek: queued {count} new model(s) for "{rule}"',
  peekQueued: 'Peek queued {count} new model(s) for "{rule}" — staying on peek-only',
  startupPeekFailed: 'Startup peek failed for "{rule}" ({domain}): {error}',
  peekFailed: 'Peek failed for "{rule}" ({domain}): {error}',
  startupPeekDone: 'Startup peek done — starting catalog backfill…',
  queueAllPoll: 'Queue all: direct poll for model #{modelId} ("{rule}")…',
  queueAllCrawl: 'Queue all: page-by-page crawl for "{rule}" (no page limit)…',
  /** `domain` is ' (civitai.red)' when more than one domain is searched (data). */
  queueAllDomain: 'Queue all{domain}: {count} queued',
  queueAllDone: 'Queue all: {count} model(s) queued in {pages} page(s)',
  queueAllNothing: 'Queue all: nothing new to queue',
  queueAllFailed: 'Queue all failed: {error}',
  manualScanTimeout: 'Manual scan waiting on a busy scan timed out — please retry shortly',
  setFoldersScan: 'Set LoRA and Checkpoint folders in Settings before scan',
  manualScanStarted: 'Manual scan started — {rules} enabled rule(s), {domains} domain(s).',
  scheduledScanStarted: 'Scheduled scan started (timer: every {minutes} min) — {rules} enabled rule(s), {domains} domain(s). Harvest crawl and Manual browse are logged separately.',
  manualScanHarvest: 'Manual Scan during Harvest — restarting full catalog backfill for enabled rules…',
  scanCompleteQueued: 'Scan complete — {count} model(s) auto-queued',
  scanCompleteRules: 'Scan complete — {count} rule(s) processed',
  awaitingRequeued: '{count} awaiting-access model(s) re-queued',
  scanFailed: 'Scan failed: {error}',
  /** `domain` is ' · civitai.red' when more than one domain is searched (data). */
  manualScanRule: 'Manual scan — rule "{rule}"{domain}{model}…',
  scheduledScanRule: 'Scheduled scan — rule "{rule}"{domain}{model}…',
  scanRuleModel: ' (model #{modelId})',
  apiGetModel: 'API GET /models/{modelId}',
  apiSearch: 'API search — "{rule}"{domain}: {calls} request(s) ({detail})',
  apiSearchNewestPage: 'newest page',
  apiSearchPeekBackfill: 'newest peek + backfill page',
  apiSearchFirstPage: 'first catalog page',
  newestPeekQueued: 'Newest peek: queued {count}',
  ruleCatalogChecked: 'Rule "{rule}": full catalog checked (pass {pass}) — backfill done until next cycle',
  ruleResult: 'Rule "{rule}": {newModels} new, {newVersions} new versions, {upToDate} up-to-date{auto}',
  ruleResultAuto: ', {count} auto-queued',
  ruleError: 'Rule "{rule}" error: {error}',
  dismissedVersion: 'Dismissed new version: {name} → {version} · {base} · #{modelId} (run Check library on New Versions to detect again)',
  skippedUpdate: 'Skipped update: {name} → {version} · {base} · #{modelId}',
  unskippedUpdate: 'Unskipped update: {name} → {version} · #{modelId}',
  bannedModel: 'Banned: {name} (library files retained)',
  excludedModel: 'Excluded model {modelId} from downloads',
  networkRequeued: 'Network recovery: re-queued {count} interrupted download(s)',

  // download-queue.ts
  rateLimitOver: 'Civitai rate limit wait is over — downloads continue',
  rateLimitWait: 'Civitai rate limit (429) — new downloads wait {minutes} min',
  rateLimitTryNow: 'Civitai rate limit wait ended with Try now — downloads continue',
  clearedSession: 'Cleared {count} browse/crawl queue item(s) from previous session',
  clearedCheckpoint: 'Cleared {count} auto-queued Checkpoint download(s) from previous session',
  removedBlockedTags: 'Removed {count} download(s) matching blocked tag(s) after restore',
  removedNoRule: 'Removed {count} download(s) that do not match any Browse rule keywords',
  restoredInterruptedStart: 'Restored {count} interrupted download(s) — reset to queued (press Start downloads)',
  restoredInterruptedAuto: 'Restored {count} interrupted download(s) — reset to queued (auto-download on)',
  requeuedStale: 'Re-queued {count} stale interrupted row(s) as normal queue items',
  movedStuck: 'Moved {count} stuck failed download(s) to awaiting / Missing (auth, not-found, …)',
  queueNotSaved: 'Download queue not saved: the saved queue was not loaded yet (changes in this session are kept in memory only)',
  pathRepairFailed: 'Library path repair failed: {error}',
  downloadNow: 'Download now: {name}',
  accessWaitsSlot: 'Access attempt waits for a free slot: {name}',
  accessAttempt: 'Access attempt: {name}',
  excludedAutoDownload: 'Excluded from auto-download: {name} (owned files retained)',
  excludeFailed: 'Exclude after dismiss failed: {name} — {error}',
  requeuedFailed: 'Re-queued failed download: {name}',
  priorityDownload: 'Priority download: {name}',
  movedToIncomplete: 'Moved {name} to Incomplete: {reason}',
  willRetryAuto: '{name}: {reason} — will retry automatically',
  retryingInterrupted: 'Retrying {total} interrupted download(s)',
  autoRetryFailed: 'Auto-retry: re-queued {count} failed download(s)',
  downloadsPausedReason: 'Downloads paused — {reason}',
  /** `item` is the item label "Name · base · #id" (data). */
  skipInLibrary: 'Skip {item} — already in library',
  downloading: 'Downloading {item}…',
  noProgressRetry: '{item}: no progress — will retry',
  transferMode: '{item}: {mode}',
  transferMultipart: 'download-manager mode ({connections} connections)',
  transferSingle: 'single connection (browser mode)',
  /** `wait` (e.g. 2h 5m) and `seen` (a date in main's format) are data. */
  downloadedAfterWait: 'Downloaded {item} after {wait} early access wait (first seen {seen})',
  itemReason: '{item}: {reason}',
  downloaded: 'Downloaded {item}',
  keptForRetry: '{item}: {reason} — kept in queue for retry',
  skipItem: 'Skip {item}: {reason}',
  skippedItem: 'Skipped {item}: {reason}',
  failedItem: 'Failed {item}: {reason}',
  accessAttemptReason: '{name}: access attempt — {reason}',
  reasonNoAnswer: 'no answer',
  reasonUnknownError: 'unknown error',
  reasonSkipped: 'Skipped',

  // rule-queue.ts / rule-crawler.ts
  /** A model event with its details "base · #id" (data). */
  modelEvent: '{event} · {details}',
  eaToAwaiting: 'Early access: {name} → Awaiting access tab',
  queuedModelTag: 'Queued {name} → {version} (tag "{tag}")',
  queuedModel: 'Queued {name} → {version}',
  queuedNewVersion: 'Queued new version {name} → {version}',
  newModelFound: 'New model found: {name}',
  newModelFoundWhy: 'New model found: {name} — {why}',
  whyInvalidId: 'invalid id',
  whyBlockedTag: 'blocked tag',
  whyBanned: 'banned',
  whyUnavailable: 'unavailable (missing)',
  whyInLibrary: 'already in library',
  whyEarlyAccess: 'early access',
  whyAwaitingAccess: 'awaiting access',
  whyInDownloadList: 'already in download list',
  whyNoMatchingTag: 'no matching tag',
  /** `list` is the drop counts as sent, e.g. {base-mismatch:2}; `ids` the version ids. */
  updatesPrune: 'Updates prune: dropped {total} row(s) {list} (v{ids})',
  newVersionAvailable: 'New version available: {name} → {version}',
  apiSearchFailed: 'API search failed: {error}',
  catalogEnd: 'Catalog page returned {count} model(s) with no next page — end of Civitai results for this filter',
  paginationMaybeStuck: 'Full page ({count}) but no nextCursor — pagination may be stuck; check Activity',
  queuedName: 'Queued {name}',
  modelPollFailed: 'Model {modelId} poll failed: {error}',
  libraryCheckAllRecent: 'Library check: all {count} model(s) checked within the last {cooldown} — nothing to poll',
  cooldownMinutes: '{count} min',
  cooldownHours: '{count}h',
  libraryCheckNoScope: 'Library check: no models in scope',
  libraryCheckPlan: 'Library check: {count} model(s){base}{skip} — {com} on {comLabel}, {red} on {redLabel}',
  libraryCheckPlanBatch: 'Library check: {count} model(s){base}{skip} — batch {due}/{all} due — {com} on {comLabel}, {red} on {redLabel}',
  libraryCheckPlanBase: ' (Browse base-model filter)',
  libraryCheckPlanSkipped: ', skipped {count} (cooldown / later batch)',
  libraryCheckPlanManual: ' (manual full re-check)',
  libraryCheckProgress: 'Library check progress: {done}/{total} models checked',
  libraryCheckModelFailed: 'Library check failed for {name} ({domain}): {error}',
  versionCheckFailed: 'Version check after download failed for #{modelId}: {error}',
  paginationRestart: 'Pagination stuck on same models (cursor invalid) — restarting catalog from page 1',
  backfillPage: 'Backfill page {page}: queued {count}',
  catalogCompletePass: 'Catalog complete for "{rule}" (pass {pass}) — switching to peek-only (no full backfill restart)',
  crawlFinished: 'Crawl finished: {count} model(s) queued in {pages} page(s)',

  // ipc-handlers.ts / ipc/*.ts
  forgetWaits: 'Forget waits for confirmation: {count} file(s) cannot go to the Recycle Bin{trashed}',
  forgetWaitsTrashed: '; {count} already moved there',
  forgotModel: 'Forgot model #{modelId}{files}',
  forgotVersion: 'Forgot version #{versionId} of model #{modelId}{files}',
  forgotFiles: ' ({files})',
  forgotTrashed: '{count} file(s) to the Recycle Bin',
  forgotDeleted: '{count} file(s) deleted permanently',
  hashMismatchQueued: 'Hash mismatch: kept the file as an .invalid-* copy and removed it from the library (version {versionId}); queued a re-download',
  hashMismatchNotQueued: 'Hash mismatch: kept the file as an .invalid-* copy and removed it from the library (version {versionId}); not queued',
  /** `label` is uncaughtException / unhandledRejection (technical name). */
  unhandledError: 'Unhandled {label}: {error}',
  eaEnrich: 'Early access enrich — unlocked {count} via API{ready}',
  eaEnrichReady: ', {count} confirmed ready / pipeline top-up',
  requeuedAwaitingStart: 'Re-queued {count} awaiting-access download(s) — click Start downloads',
  requeuedVersion: 'Re-queued version {versionId} for download',
  startingDownloads: 'Starting {count} download(s): {names}{more}',
  startingDownloadsMore: ' (+{count} more)',
  queueClearedCount: 'Cleared download queue ({count} item(s))',
  queueCleared: 'Download queue cleared',
  incompleteRecheck: 'Incomplete recheck: {count} model(s) now have version data',
  incompleteQueued: 'Incomplete → queued: model #{modelId} version {versionId}',
  missingRecheck: 'Missing recheck: {checked} checked, {recovered} recovered, {confirmed} unavailable',
  missingRecheckStopped: 'Missing recheck: {checked} checked, {recovered} recovered, {confirmed} unavailable — stopped early (Civitai rate limit)',
  invalidFilesRemoved: 'Removed ownership of {count} invalid model file(s); queued {queued} replacement(s). {files}',
  /** One invalid file: `error` is the validation text of main (data). */
  invalidFile: '{name}: {error}{repair}',
  invalidFileRepairFailed: '; quarantine failed: {error}',
  unreadableFiles: 'Could not validate {count} unreadable model file(s); ownership retained',
  unforgotModel: 'Unforgot model #{modelId}; it may be offered and downloaded again',
  unforgotVersion: 'Unforgot version #{versionId} of model #{modelId}; it may be offered and downloaded again',
  unbannedQueued: 'Unbanned model {modelId} — queued for download (manual, ignores blocked tags)',
  exclusionRemoved: 'Removed exclusion for model {modelId}',
  excludedVersion: 'Excluded version: {name} → {version}',
  allowedVersion: 'Allowed version #{versionId} of model #{modelId}',
  unbannedVersionLegacy: 'Unbanned version #{versionId} of model #{modelId} (legacy model ban; siblings stay excluded)',
  allowedTagSkipQueued: 'Allowed tag-skipped model {modelId} — queued (manual; allowlisted vs pause/ban tags)',
  allowedTagSkipEa: 'Allowed tag-skipped model {modelId} — allowlisted (stays Early access until unlock / gate clears)',
  /** `name` is ' (model name)' or '' (data). */
  autoUpdateOnModel: 'Auto-update on: model #{modelId}{name}',
  autoUpdateOffModel: 'Auto-update off: model #{modelId}',
  /** `name` is ' (model name)' or '' (data) (main/auto-update-off.ts). */
  autoUpdateOffBanned: 'Auto-update off: model #{modelId}{name} is banned',
  autoUpdateOffAllVersionsBanned: 'Auto-update off: model #{modelId}{name}, every known version is banned and none is in the library',
  /** A Forget left no library version. */
  autoUpdateOffForgotten: 'Auto-update off: model #{modelId}{name}, Forget left no version in the library',
  queuedNewVersionPending: 'Queued new version: {name} → {version}',
  couldNotQueueVersion: 'Could not queue new version (already owned or blocked): {name} → {version}',
  autoUpdateOnQueued: 'Auto-update on: {name} — queued {count} Updates offer(s)',
  autoUpdateOn: 'Auto-update on: {name}',
  manualBrowse: 'Manual browse ({note}) — "{rule}" — does not use the scan timer',
  manualBrowseLoadMore: 'load more',
  manualBrowseBothDomains: 'both domains',
  manualBrowsePreview: 'preview',
  enumsUnavailable: 'Browse enums unavailable ({error}) — using fallback list',
  loadMore: 'Load more: {pages}',
  loadMorePage: '{domain} ({count} models)'
} as const

export type ActivityMessageCode = keyof typeof ACTIVITY_MESSAGE_TEXT

/** A value of a line: data (string / number) or a nested part with its own code. */
export type ActivityVar = string | number | ActivityMessage

export interface ActivityMessage {
  code: ActivityMessageCode
  vars?: Record<string, ActivityVar>
}

/** What a producer passes to the Activity log: the frozen English and its code, always together. */
export interface ActivityText {
  message: string
  messageMsg: ActivityMessage
}

/** The English of a code and its values (nested parts filled the same way). */
export function activityEnglish(msg: ActivityMessage): string {
  const vars = msg.vars ?? {}
  return ACTIVITY_MESSAGE_TEXT[msg.code].replace(/\{(\w+)\}/g, (whole, name: string) => {
    if (!(name in vars)) return whole
    const value = vars[name]
    return typeof value === 'object' && value !== null ? activityEnglish(value) : String(value)
  })
}

/** A nested part of a line (no English of its own until the line is built). */
export function activityPart(code: ActivityMessageCode, vars: Record<string, ActivityVar> = {}): ActivityMessage {
  const part: ActivityMessage = { code }
  if (Object.keys(vars).length) part.vars = { ...vars }
  return part
}

/** The Activity line for a code: frozen English in `message`, the code for the renderer in `messageMsg`. */
export function activityMessage(code: ActivityMessageCode, vars: Record<string, ActivityVar> = {}): ActivityText {
  const messageMsg = activityPart(code, vars)
  return { message: activityEnglish(messageMsg), messageMsg }
}

/**
 * A list of values joined by ', ' or '; ' (the same in every language); '' when empty. A tree of pairs,
 * the list halved at each level, so a long list stays far below the renderer's nesting limit (100 items: 7 levels).
 */
export function activityJoin(items: ActivityVar[], separator: 'comma' | 'semicolon'): ActivityVar {
  if (!items.length) return ''
  const code = separator === 'comma' ? 'joinComma' : 'joinSemicolon'
  const join = (from: number, to: number): ActivityVar => {
    if (to - from === 1) return items[from]
    const mid = from + Math.ceil((to - from) / 2)
    return activityPart(code, { a: join(from, mid), b: join(mid, to) })
  }
  return join(0, items.length)
}

/** A download reason text of main inside a line (shown as downloadReasonText in lt / pl). */
export function activityReason(text: string): ActivityMessage {
  return activityPart('reason', { text })
}
