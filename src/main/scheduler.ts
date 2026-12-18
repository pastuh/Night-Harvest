import { randomUUID } from 'crypto'
import type { BrowserWindow } from 'electron'
import type { CivitaiClient } from '../shared/civitai-client'
import type { CivitaiClientPool } from '../shared/civitai-client-pool'
import type {
  ActivityEntry,
  ActivityLogMeta,
  ActivitySource,
  AppStatus,
  BanModelStub,
  CivitaiDomain,
  CrawlPagePayload,
  HiddenTagApplyProgress,
  PendingVersion,
  RuleQueueAllResult,
  ScanResult,
  LibraryVersionScanResult,
  TagSkipReview,
  WatchRule,
  WatchRuleTestModel,
  WatchRuleTestResult
} from '../shared/types'
import { clearCrawlCursor, getCrawlCursor, setCrawlCursor, setBackfillPage, incrementCatalogPass, getBackfillPage, isCatalogBackfillDone, clearRuleCrawlState, msUntilNewestPeekAllowed, clearLegacyUnscopedCursor, resetCatalogSessionForAppStart, invalidateAllCatalogBackfills, reconcileCatalogFingerprints, getLastLibraryVersionScanAt, markLibraryVersionScan } from './crawl-state'
import { buildSampleModels, buildWatchRuleTestResult } from './browse-models'
import { applyBrowseQueueAccess } from '../shared/browse-access'
import { mergeCachedBrowseCards, upsertBrowseCardsForRule } from './browse-cache'
import { setCrawlPaceStatusHook, setCrawlHttpStatusHook } from '../shared/civitai-pace'
import { crawlDetail, CRAWL_SEARCH_LABEL, type CrawlDetailMessage } from '../shared/crawl-detail'
import { tagApplyMessage } from '../shared/tag-apply-message'
import { activityMessage, activityPart, type ActivityText } from '../shared/activity-message'
import { ipcError } from '../shared/ipc-errors'
import { RuleCrawler, shouldRunContinuousCrawl, type CrawlRuleOptions } from './rule-crawler'
import { queuePinnedModel, runDualRulePageCheck, scanOwnedModelsForNewVersions, startDownloadsIfQueued, queueEligibleTestModels, pruneIrrelevantPendingVersions, enrichPendingVersionPreviews, offerNewVersionsForOwnedModel, offerPendingFromBrowseCard, type RulePageQueueResult } from './rule-queue'
import { DownloadQueue, AUTO_QUEUE_PIPELINE_CAP, earlyAccessUnlockedLogMessage } from './download-queue'
import * as inventory from './inventory'
import { getSettings, getWatchRules, getTagPolicyOptions, saveSettings, shouldAutoQueue, shouldCrawlAutoDownload, crawlRequireTagMatch, shouldAutoDownloadNewVersions, outputFoldersConfigured, toPublicSettings } from './settings-store'
import { reportSettingsForced } from './settings-forced'
import { checkConfiguredOutputFoldersReachable, probeConfiguredOutputFolders } from './output-paths'
import { activityLogConfigFromSettings, shouldFileLogActivity, shouldPersistActivityLog } from '../shared/activity-log-policy'
import { isNetworkOfflineCircuitOpen } from '../shared/network-retry'
import { firstPolicyMatch, modelHasPolicyTag } from '../shared/tag-routing'
import { tagAliasMatch } from '../shared/tag-fuzzy'
import { sendToRenderer } from './window-notify'
import { announceAutoUpdateOff } from './auto-update-off'
import { createCoalescedSender } from './coalesced-send'
import { createBootListsGate } from './boot-lists-gate'
import { fileLog } from './file-log'
import { resolveSearchDomains, domainLabel, aggregateResultTags, browseModelDedupeKey, preferBrowseModel, modelMatchesRuleBrowseFilter, modelMatchesRuleKeywords, matchesContentFilter } from '../shared/utils'
import { watchRuleCrawlSignature, watchRulesCrawlChanged, browseModelMatchesWatchRuleHarvest } from '../shared/watch-rule-crawl'
import { recheckIncompleteModels, emitIncompleteList } from './incomplete-resolve'
import { emitMissingList, recheckMissingModels } from './missing-models'
import {
  EA_CATCH_UP_BATCH,
  EA_ROTATION_BATCH,
  selectEarlyAccessCatchUp,
  selectEarlyAccessRotation
} from '../shared/early-access'
import {
  isEarlyAccessCatchUpRunning,
  runEarlyAccessCatchUp,
  type EarlyAccessCatchUpResult
} from './early-access-catch-up'

/** At most one crawl-driven Updates push per second (user actions go at once). */
const PENDING_VERSIONS_COALESCE_MS = 1_000

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class ScanScheduler {
  private pool: CivitaiClientPool
  private downloadQueue: DownloadQueue
  private window: () => BrowserWindow | null
  private intervalId: ReturnType<typeof setInterval> | null = null
  private earlyAccessTimerId: ReturnType<typeof setInterval> | null = null
  private status: AppStatus = 'idle'
  private statusListener?: (status: AppStatus) => void
  private activity: ActivityEntry[] = []
  private pendingVersions: PendingVersion[] = []
  private scanning = false
  private libraryScanning = false
  private crawler = new RuleCrawler()
  private continuousCrawlPromise: Promise<void> | null = null
  /** Harvest / the startup scan wait for the renderer's boot lists (app:bootListsLoaded) or a 60 s fallback. */
  private readonly bootListsGate = createBootListsGate()
  private continuousCrawlStopRequested = false
  /**
   * Aborted by `stopContinuousCrawl` so any in-flight `waitUntilIdle` polling stops immediately
   * instead of running its 500ms tick for up to 6h after the user requested a stop.
   */
  private continuousCrawlAbort: AbortController | null = null
  private browseEnums: WatchRuleTestResult['enums'] | null = null
  private scanPageCounts = new Map<string, number>()
  /** Per-rule live browse gallery (only models matching rule keywords). */
  private crawlBrowseAccumByRule = new Map<string, Map<string, WatchRuleTestModel>>()
  private crawlBrowseOrderByRule = new Map<string, string[]>()
  private crawlZeroAddStreak = 0
  /** Invalidates in-flight crawl:page / preview enrich after gallery reset. */
  private browseGalleryGeneration = 0
  /**
   * Short-lived ID sets for Browse gallery stats during harvest.
   * Invalidated on ban / inventory / after TTL so progress bar stays cheap.
   */
  private browseStatsSetsCache: {
    ownedModelIds: Set<number>
    skippedPending: Set<number>
    bannedIds: Set<number>
    bannedVersions: Set<number>
    tagSkipAllow: Set<number>
    at: number
  } | null = null
  /** Cached Browse progress-bar totals — avoid O(gallery) walk every crawl page. */
  private browseGalleryStatsCache: {
    key: string
    at: number
    stats: import('../shared/types').BrowseGalleryStats
  } | null = null
  private lastCrawlInventorySyncAt = 0
  private nextIntervalScanAt: number | null = null
  private lastScanFinishedAt: number | null = null
  private pendingActivityEmits: ActivityEntry[] = []
  private activityEmitTimer: ReturnType<typeof setTimeout> | null = null
  private wasNightMode = getSettings().nightMode
  private wasDomain = getSettings().domain
  private wasCrawlAutoDownload = shouldCrawlAutoDownload()
  /** Monotonic id so a late gallery-save status cannot overwrite an already-started Page N+1 fetch. */
  private crawlStatusSeq = 0
  /** Last in-flight fetch identity — pace waits annotate this instead of wiping the rule name. */
  private lastFetchStatus: {
    ruleId: string
    ruleName: string
    pageNumber: number
    domain?: import('../shared/types').CivitaiDomain
    ruleNames?: string[]
    purpose?: 'peek' | 'catalog' | 'scan'
  } | null = null
  /** Show precise fetch status as soon as the Civitai HTTP call starts. */
  private scheduleFetchingStatus(payload: {
    ruleId: string
    ruleName: string
    pageNumber: number
    domain?: import('../shared/types').CivitaiDomain
    /** Full peek set — status bar lists all rules, not only the one fetching now. */
    ruleNames?: string[]
    /** peek = newest page only; catalog = Page N walk; scan = manual. */
    purpose?: 'peek' | 'catalog' | 'scan'
    detail?: { detail: string; detailMsg: CrawlDetailMessage }
  }): void {
    const seq = ++this.crawlStatusSeq
    const page = Math.max(1, payload.pageNumber)
    const purpose = payload.purpose ?? 'catalog'
    const fields =
      payload.detail ??
      crawlDetail(purpose === 'peek' ? 'peekSearching' : purpose === 'scan' ? 'scanSearching' : 'catalogWaiting')
    this.lastFetchStatus = {
      ruleId: payload.ruleId,
      ruleName: payload.ruleName,
      pageNumber: page,
      domain: payload.domain,
      ruleNames: payload.ruleNames,
      purpose
    }
    this.emitCrawlProgress({
      ruleId: payload.ruleId,
      ruleName: payload.ruleName,
      ruleNames: payload.ruleNames,
      phase: 'fetching',
      pageNumber: page,
      domain: payload.domain,
      fetchPurpose: purpose,
      ...fields,
      statusSeq: seq
    })
  }

  /** Keep left-side page/rule identity while right-side detail changes mid-request. */
  private emitFetchDetail(
    fields: { detail: string; detailMsg: CrawlDetailMessage },
    extra: Partial<import('../shared/types').CrawlProgressPayload> = {}
  ): void {
    const last = this.lastFetchStatus
    if (!last) {
      this.emitCrawlProgress({
        ruleId: extra.ruleId ?? '',
        ruleName: extra.ruleName ?? '',
        phase: extra.phase ?? 'fetching',
        ...extra,
        ...fields
      })
      return
    }
    const pageNumber = extra.pageNumber ?? last.pageNumber
    if (extra.pageNumber != null && extra.pageNumber !== last.pageNumber) {
      this.lastFetchStatus = { ...last, pageNumber: extra.pageNumber }
    }
    this.emitCrawlProgress({
      ruleId: last.ruleId,
      ruleName: last.ruleName,
      ruleNames: last.ruleNames,
      domain: last.domain,
      fetchPurpose: last.purpose ?? 'catalog',
      phase: 'fetching',
      ...extra,
      // Keep resolved page after ...extra so callers cannot clobber it.
      pageNumber,
      ...fields
    })
  }

  private cancelPendingFetchingStatus(): void {
    /* Fetching status is emitted immediately; kept for call-site clarity before page-done. */
  }

  private emitCrawlProgress(payload: import('../shared/types').CrawlProgressPayload | null): void {
    // Stale post-page work must not clobber an in-flight "Civitai API…" for the next page.
    if (payload?.statusSeq != null && payload.statusSeq < this.crawlStatusSeq) {
      return
    }
    if (
      payload &&
      payload.statusSeq == null &&
      (payload.phase === 'processing' || payload.phase === 'page-done') &&
      payload.gateSeq != null &&
      payload.gateSeq < this.crawlStatusSeq
    ) {
      return
    }
    this.emit('crawl:progress', payload)
  }

  clearCrawlBrowseAccum(ruleId?: string): void {
    if (ruleId) {
      this.crawlBrowseAccumByRule.delete(ruleId)
      this.crawlBrowseOrderByRule.delete(ruleId)
    } else {
      this.crawlBrowseAccumByRule.clear()
      this.crawlBrowseOrderByRule.clear()
      this.crawlZeroAddStreak = 0
    }
    this.invalidateBrowseStatsSetsCache()
  }

  private bumpBrowseGalleryGeneration(): number {
    this.browseGalleryGeneration += 1
    return this.browseGalleryGeneration
  }

  private emitBrowseGalleryReset(opts?: { keepGallery?: boolean }): void {
    this.emit('crawl:browseReset', {
      galleryGeneration: this.browseGalleryGeneration,
      keepGallery: opts?.keepGallery === true
    })
  }

  private isBrowseGalleryGenerationCurrent(generation: number): boolean {
    return generation === this.browseGalleryGeneration
  }

  private isWatchRuleStillEnabled(ruleId: string): boolean {
    return getWatchRules().some((r) => r.id === ruleId && r.enabled)
  }

  private crawlBrowseRuleBucket(ruleId: string): Map<string, WatchRuleTestModel> {
    let bucket = this.crawlBrowseAccumByRule.get(ruleId)
    if (!bucket) {
      bucket = new Map()
      this.crawlBrowseAccumByRule.set(ruleId, bucket)
    }
    return bucket
  }

  private crawlBrowseRuleOrder(ruleId: string): string[] {
    let order = this.crawlBrowseOrderByRule.get(ruleId)
    if (!order) {
      order = []
      this.crawlBrowseOrderByRule.set(ruleId, order)
    }
    return order
  }

  /** Gallery size without materializing cards / preferred-preview SQL. */
  private crawlBrowseGalleryLength(ruleId?: string): number {
    if (ruleId) {
      return this.crawlBrowseAccumByRule.get(ruleId)?.size ?? 0
    }
    const enabledIds = new Set(
      getWatchRules()
        .filter((r) => r.enabled)
        .map((r) => r.id)
    )
    const seen = new Set<string>()
    for (const [rid, bucket] of this.crawlBrowseAccumByRule) {
      if (enabledIds.size > 0 && !enabledIds.has(rid)) continue
      for (const key of bucket.keys()) seen.add(key)
    }
    return seen.size
  }

  /** Yield in-memory gallery models without cloning or preferred-preview SQL. */
  private *iterateCrawlBrowseModels(ruleId?: string): Generator<WatchRuleTestModel> {
    if (ruleId) {
      const order = this.crawlBrowseOrderByRule.get(ruleId) ?? []
      const bucket = this.crawlBrowseAccumByRule.get(ruleId)
      if (!bucket) return
      for (const key of order) {
        const m = bucket.get(key)
        if (m) yield m
      }
      return
    }
    const enabledIds = new Set(
      getWatchRules()
        .filter((r) => r.enabled)
        .map((r) => r.id)
    )
    const seen = new Set<string>()
    for (const [rid, order] of this.crawlBrowseOrderByRule) {
      if (enabledIds.size > 0 && !enabledIds.has(rid)) continue
      const bucket = this.crawlBrowseAccumByRule.get(rid)
      if (!bucket) continue
      for (const key of order) {
        if (seen.has(key)) continue
        const m = bucket.get(key)
        if (!m) continue
        seen.add(key)
        yield m
      }
    }
  }

  invalidateBrowseStatsSetsCache(): void {
    this.browseStatsSetsCache = null
    this.browseGalleryStatsCache = null
  }

  private getBrowseStatsSets(): NonNullable<ScanScheduler['browseStatsSetsCache']> {
    const now = Date.now()
    const hit = this.browseStatsSetsCache
    if (hit && now - hit.at < 45_000) return hit
    const next = {
      ownedModelIds: inventory.getOwnedModelIds(),
      skippedPending: inventory.getSkippedPendingVersionIds(),
      bannedIds: inventory.getBannedModelIds(),
      bannedVersions: inventory.getBannedVersionIds(),
      tagSkipAllow: new Set(inventory.getTagSkipAllowlistIds()),
      at: now
    }
    this.browseStatsSetsCache = next
    return next
  }

  /**
   * Materialize in-memory Browse gallery cards.
   * @param preferredPreviews false = skip preview-pref SQL (stats / counts / quiet harvest).
   */
  private crawlBrowseModels(
    ruleId?: string,
    options?: { preferredPreviews?: boolean }
  ): WatchRuleTestModel[] {
    let models: WatchRuleTestModel[]
    if (ruleId) {
      const order = this.crawlBrowseOrderByRule.get(ruleId) ?? []
      const bucket = this.crawlBrowseAccumByRule.get(ruleId)
      if (!bucket) return []
      models = order
        .map((key) => bucket.get(key))
        .filter((m): m is WatchRuleTestModel => m != null)
    } else {
      const enabledIds = new Set(
        getWatchRules()
          .filter((r) => r.enabled)
          .map((r) => r.id)
      )
      const seen = new Set<string>()
      models = []
      for (const [rid, order] of this.crawlBrowseOrderByRule) {
        if (enabledIds.size > 0 && !enabledIds.has(rid)) continue
        const bucket = this.crawlBrowseAccumByRule.get(rid)
        if (!bucket) continue
        for (const key of order) {
          if (seen.has(key)) continue
          const m = bucket.get(key)
          if (!m) continue
          seen.add(key)
          models.push(m)
        }
      }
    }
    // Ban flags from DB — in-memory isBanned goes stale after Unban + Settings round-trip
    // (or when crawl deltas overwrite version excludes with model-level bannedIds).
    const bannedIds = inventory.getBannedModelIds()
    const bannedVersions = inventory.getBannedVersionIds()
    const unavailable = inventory.getUnavailableBrowseIds()
    const preferredByVersion =
      options?.preferredPreviews === false ? null : inventory.getPreferredPreviewUrlMap()
    return models.filter(m => !unavailable.modelIds.has(m.id) && !unavailable.versionIds.has(m.versionId)).map((m) => {
      const withPreview = preferredByVersion
        ? inventory.applyPreferredPreviewToModel(m, preferredByVersion)
        : m
      const isBanned =
        bannedIds.has(m.id) || (m.versionId > 0 && bannedVersions.has(m.versionId))
      return withPreview.isBanned === isBanned ? withPreview : { ...withPreview, isBanned }
    })
  }

  /** Keep in-memory browse cards aligned after a saved preview preference. */
  patchBrowseModelPreview(modelId: number, versionId: number, previewUrl: string): void {
    const url = previewUrl.trim()
    if (!url || modelId <= 0 || versionId <= 0) return
    for (const bucket of this.crawlBrowseAccumByRule.values()) {
      for (const [key, model] of bucket.entries()) {
        if (model.id !== modelId || model.versionId !== versionId) continue
        const baseUrls = model.previewUrls?.length
          ? model.previewUrls
          : model.previewUrl
            ? [model.previewUrl]
            : []
        const previewUrls = [url, ...baseUrls.filter((u) => u && u !== url)]
        bucket.set(key, inventory.applyPreferredPreviewToModel({ ...model, previewUrl: url, previewUrls }))
      }
    }
  }

  clearBrowseVersionAccess(versionId: number): void {
    for (const bucket of this.crawlBrowseAccumByRule.values()) {
      const key = `v:${versionId}`
      const card = bucket.get(key)
      if (card) bucket.set(key, { ...card, isEarlyAccess: false, earlyAccessEndsAt: undefined, isAwaitingAccess: false })
    }
    this.browseGalleryStatsCache = null
  }

  /**
   * Browse-only: load Harvest gallery into memory + UI from SQLite.
   * Does not touch Library (owned disk inventory). Civitai is not called here.
   * @returns number of cards restored across enabled rules
   */
  private seedBrowseGalleriesFromCache(): number {
    const rules = getWatchRules().filter((r) => r.enabled && !(r.modelId && r.modelId > 0))
    if (!rules.length) return 0

    // Rule criteria changed while app was closed → drop "catalog done" for those rules.
    const invalidated = reconcileCatalogFingerprints(
      rules.map((r) => ({ id: r.id, signature: watchRuleCrawlSignature(r) }))
    )
    for (const ruleId of invalidated) {
      inventory.clearBrowseRuleGallery(ruleId)
      this.log('info', activityMessage('browseCriteriaChanged'), ruleId, { source: 'crawl' })
    }

    const { bannedIds, bannedVersionIds: bannedVersions, ownedVersionIds: ownedVersions,
      awaitingVersionIds, incompleteModelIds, unavailableModelIds, unavailableVersionIds } = inventory.getBrowseCardState()
    const restored: { rule: WatchRule; cards: WatchRuleTestModel[] }[] = []
    let globalCache: WatchRuleTestModel[] | null = null

    for (const rule of rules) {
      const domains = this.ruleSearchDomains(rule)
      const catalogDone = domains.every((d) => isCatalogBackfillDone(rule.id, d))
      if (!catalogDone) continue

      let cards = inventory.getBrowseRuleGalleryCards(rule.id)

      // Upgrade path: older builds had catalogPass but no browse_rule_gallery rows.
      // Rebuild membership by filtering the global browse_card_cache (still Browse, not Library).
      if (!cards.length) {
        if (!globalCache) globalCache = inventory.getAllBrowseCardCacheCards()
        cards = globalCache.filter((m) => this.browseCachedCardMatchesRule(m, rule))
        if (cards.length) {
          inventory.replaceBrowseRuleGalleryMembers(
            rule.id,
            cards.map((c) => c.versionId)
          )
        }
      }

      if (!cards.length) {
        // Marked done but nothing to show — force a fresh catalog walk.
        this.invalidateBrowseRuleCrawl(rule.id)
        this.log('info', activityMessage('browseCacheEmptyRewalk'), rule.id, { source: 'crawl' })
        continue
      }

      const flagged = cards.filter((m) => !incompleteModelIds.has(m.id) && !unavailableModelIds.has(m.id) &&
        !unavailableVersionIds.has(m.versionId)).map((m) => ({
        ...m,
        inInventory: m.inInventory || ownedVersions.has(m.versionId),
        isAwaitingAccess: awaitingVersionIds.has(m.versionId),
        isBanned:
          m.isBanned === true ||
          bannedIds.has(m.id) ||
          (m.versionId > 0 && bannedVersions.has(m.versionId))
      }))
      this.seedBrowseModels(rule.id, flagged)
      restored.push({ rule, cards: flagged })
    }

    // The grid combines every enabled rule. Restore all buckets before the first IPC,
    // so both the first chunk and later rule peeks describe the same deduplicated catalog.
    const galleryStats = this.browseGalleryStats()
    const galleryTotal = galleryStats.total
    for (const { rule, cards } of restored) {
      // Chunked deltas — one full IPC with thousands of cards freezes tab switch / scroll.
      const CHUNK = 80
      for (let i = 0; i < cards.length; i += CHUNK) {
        const slice = cards.slice(i, i + CHUNK)
        const result = this.buildBrowseResult(
          slice,
          {
            pageSize: slice.length,
            currentPage: 1,
            nextCursor: null,
            totalItems: galleryTotal
          },
          this.browseEnumsOrFallback()
        )
        result.crawlSource = 'night'
        // Per-chunk tags — renderer merges incrementally (full-gallery agg freezes UI).
        result.tagsInResults = aggregateResultTags(slice)
        this.emit('crawl:page', {
          ruleId: rule.id,
          ruleName: rule.name,
          pageNumber: 1,
          pageModelsAdded: slice.length,
          pageModelsOnPage: slice.length,
          galleryTotal,
          galleryStats,
          catalogComplete: true,
          hasMorePages: false,
          pageQueued: 0,
          galleryMode: 'delta',
          galleryGeneration: this.browseGalleryGeneration,
          result
        })
      }
    }

    return galleryTotal
  }

  /** Does a cached Browse card still match this Harvest rule's filters? */
  private browseCachedCardMatchesRule(model: WatchRuleTestModel, rule: WatchRule): boolean {
    if (!browseModelMatchesWatchRuleHarvest(model, rule)) return false
    if (!modelMatchesRuleBrowseFilter(model, rule)) return false
    const filter = rule.contentFilter ?? getSettings().contentFilter
    if (!matchesContentFilter(model.nsfw, filter)) return false
    return true
  }

  private invalidateBrowseRuleCrawl(ruleId: string): void {
    clearRuleCrawlState(ruleId)
    inventory.clearBrowseRuleGallery(ruleId)
  }

  /** Merge manual browse / test results into the in-memory gallery (used for auto-queue outside night mode). */
  seedBrowseModels(ruleId: string, models: WatchRuleTestModel[]): void {
    if (!models.length) return
    this.browseGalleryStatsCache = null
    const bucket = this.crawlBrowseRuleBucket(ruleId)
    const order = this.crawlBrowseRuleOrder(ruleId)
    for (const m of models) {
      const key = this.crawlModelKey(m)
      const prev = bucket.get(key)
      const mergedModel = prev ? preferBrowseModel(prev, m) : m
      if (!prev) order.push(key)
      bucket.set(key, mergedModel)
    }
  }

  /**
   * After Incomplete → download queue: put the model back into the Browse gallery
   * so the Browse tab badge (planned New / missing) and Queued card state update.
   */
  promoteIncompleteQueuedToBrowse(model: WatchRuleTestModel): void {
    if (!model?.id || !model.versionId) return
    const rules = getWatchRules()
    const rule = rules.find((r) => r.enabled) ?? rules[0]
    const ruleId = rule?.id ?? '__incomplete__'
    this.seedBrowseModels(ruleId, [model])
    if (rule) {
      this.emitBrowseGallerySnapshot(rule, {
        pageQueued: 1,
        pageModelsOnPage: 1
      })
      return
    }
    const merged = this.crawlBrowseModels()
    const stats = this.browseGalleryStats(merged)
    const result = this.buildBrowseResult(
      [model],
      {
        pageSize: 1,
        currentPage: 1,
        nextCursor: null,
        totalItems: merged.length
      },
      this.browseEnumsOrFallback()
    )
    result.crawlSource = 'night'
    this.emit('crawl:page', {
      ruleId,
      ruleName: 'Incomplete',
      pageNumber: 1,
      pageModelsAdded: 1,
      pageModelsOnPage: 1,
      galleryTotal: merged.length,
      galleryStats: stats,
      pageQueued: 1,
      galleryMode: getSettings().updateBrowseOnCrawl === false ? 'full' : 'delta',
      galleryGeneration: this.browseGalleryGeneration,
      galleryPatch: true,
      result:
        getSettings().updateBrowseOnCrawl === false
          ? { ...result, sampleModels: [] }
          : result
    })
  }

  /** Queue eligible models from live browse gallery into the download pipeline. */
  reconcileBrowseDownloadQueue(options?: {
    ruleId?: string
    source?: ActivitySource
    models?: WatchRuleTestModel[]
    /** When true, run even outside night mode (e.g. after unblocking tags). */
    allowOutsideNightMode?: boolean
    /** Refill: stop once Harvest rows are at the cap. */
    stopWhenAutoFull?: boolean
  }): number {
    // Pause only stops the download pump — keep filling the queue so Resume has work.
    if (!options?.allowOutsideNightMode && !getSettings().nightMode) {
      return 0
    }
    if (options?.allowOutsideNightMode && !getSettings().nightMode && !shouldCrawlAutoDownload()) {
      // Outside Harvest: only auto-fill when downloads are allowed.
      return 0
    }

    if (!options?.models && !options?.ruleId) {
      return this.fillBrowseDownloadPipeline(options?.source ?? 'crawl', options?.allowOutsideNightMode)
    }

    return this.reconcileBrowseDownloadQueueCore(options)
  }

  private reconcileBrowseDownloadQueueCore(options: {
    ruleId?: string
    source?: ActivitySource
    models?: WatchRuleTestModel[]
    stopWhenAutoFull?: boolean
  }): number {
    if (options.stopWhenAutoFull && this.downloadQueue.autoPipelineFull()) return 0
    const rule = options?.ruleId
      ? getWatchRules().find((r) => r.id === options.ruleId) ?? null
      : null

    const cards = options?.models ?? this.crawlBrowseModels(options?.ruleId)
    // The refill reads only until the queue is full; queueEligibleTestModels checks ownership per card itself.
    let models = options.stopWhenAutoFull
      ? cards
      : cards.map((m) => ({ ...m, inInventory: inventory.hasVersion(m.versionId) }))
    if (rule) {
      models = models.filter((m) => modelMatchesRuleKeywords(m, rule))
    }
    if (!models.length) return 0

    const byDomain = new Map<CivitaiDomain, WatchRuleTestModel[]>()
    for (const m of models) {
      const domain: CivitaiDomain = m.sourceDomain === 'red' ? 'red' : 'com'
      const list = byDomain.get(domain) ?? []
      list.push(m)
      byDomain.set(domain, list)
    }

    let total = 0
    const source = options?.source ?? 'crawl'
    for (const [domain, group] of byDomain) {
      const client = this.pool.forDomain(domain)
      total += queueEligibleTestModels(
        client,
        this.downloadQueue,
        group,
        { queueEnabled: shouldAutoQueue(), requireTagMatch: crawlRequireTagMatch(), stopWhenAutoFull: options.stopWhenAutoFull },
        (level, text, ruleId, meta) => this.log(level, text, ruleId, { source, ...meta }),
        rule
      )
    }

    if (total > 0) {
      startDownloadsIfQueued(this.downloadQueue, total, () => this.setStatus('downloading'))
    }
    return total
  }

  /** Fill download pipeline from browse gallery — safe to call after settings/tag changes. */
  fillBrowseDownloadPipeline(
    source: ActivitySource = 'system',
    allowOutsideNightMode = false,
    stopWhenAutoFull = false
  ): number {
    let total = 0
    for (const rule of getWatchRules().filter((r) => r.enabled)) {
      if (stopWhenAutoFull && this.downloadQueue.autoPipelineFull()) break
      total += this.reconcileBrowseDownloadQueue({
        ruleId: rule.id,
        source,
        allowOutsideNightMode,
        stopWhenAutoFull
      })
    }
    return total
  }

  /**
   * Queue models previously held as tag-skip reviews (e.g. after Unblock tag).
   * Uses manual enqueue when Manual Queue Mode is on so they still enter the pipeline.
   */
  private queueFormerTagSkipReviews(
    reviews: TagSkipReview[],
    opts: { manual: boolean }
  ): number {
    let queued = 0
    for (const r of reviews) {
      const versionId = r.versionId
      if (!r.modelId || r.modelId <= 0 || !versionId || versionId <= 0) continue
      if (inventory.isModelDownloadBlocked(r.modelId)) continue
      if (inventory.hasVersion(versionId)) continue
      const id = this.downloadQueue.enqueue(
        {
          modelId: r.modelId,
          versionId,
          sourceDomain: r.sourceDomain
        },
        {
          modelName: r.modelName,
          modelType: r.modelType,
          baseModel: r.baseModel,
          author: r.author,
          previewUrl: r.previewUrl,
          civitaiTags: r.tags,
          manual: opts.manual
        }
      )
      if (id) queued++
    }
    if (queued > 0 && !this.downloadQueue.getState().paused) {
      this.downloadQueue.start()
    }
    return queued
  }

  /**
   * After pause (hiddenTags) and/or permanent ban (bannedTags) lists change:
   * purge queue, record Missing reviews, re-queue on unblock.
   */
  async onTagPolicyChanged(
    previous: { paused: string[]; banned: string[] },
    next: { paused: string[]; banned: string[] }
  ): Promise<void> {
    const prevPaused = new Set(previous.paused.map((t) => t.toLowerCase()))
    const nextPaused = new Set(next.paused.map((t) => t.toLowerCase()))
    const prevBanned = new Set(previous.banned.map((t) => t.toLowerCase()))
    const nextBanned = new Set(next.banned.map((t) => t.toLowerCase()))

    const newlyPaused = next.paused.filter((t) => !prevPaused.has(t.toLowerCase()))
    const newlyBanned = next.banned.filter((t) => !prevBanned.has(t.toLowerCase()))
    const unpaused = previous.paused.filter((t) => !nextPaused.has(t.toLowerCase()))
    const unbanned = previous.banned.filter((t) => !nextBanned.has(t.toLowerCase()))
    const fullyRemoved = [
      ...unpaused.filter((t) => !nextBanned.has(t.toLowerCase())),
      ...unbanned.filter((t) => !nextPaused.has(t.toLowerCase()))
    ]
    const newlyBlocked = [...newlyPaused, ...newlyBanned]

    if (
      newlyPaused.length === 0 &&
      newlyBanned.length === 0 &&
      unpaused.length === 0 &&
      unbanned.length === 0
    ) {
      return
    }

    // The status leaves main as frozen English + code (tagApplyMessage); the renderer shows the UI language.
    const emitProgress = (
      partial: Partial<Omit<HiddenTagApplyProgress, 'message' | 'messageMsg'>> & Pick<HiddenTagApplyProgress, 'phase'>,
      status: ReturnType<typeof tagApplyMessage>
    ) => {
      const payload: HiddenTagApplyProgress = {
        phase: partial.phase,
        tags: partial.tags ?? newlyBlocked,
        scanned: partial.scanned ?? 0,
        total: partial.total ?? 0,
        matched: partial.matched ?? 0,
        purged: partial.purged ?? 0,
        staleRemoved: partial.staleRemoved ?? 0,
        ...status
      }
      sendToRenderer(this.window, 'hiddenTags:applyProgress', payload)
    }

    let purged = 0
    let matched = 0
    let staleRemoved = 0
    let scanned = 0
    let total = 0

    if (newlyBlocked.length) {
      emitProgress({
        phase: 'purge',
        tags: newlyBlocked
      }, tagApplyMessage('purging', { tags: newlyBlocked.join(', ') }))
      purged = this.downloadQueue.purgeHiddenTags([...next.paused, ...next.banned])
      if (purged > 0) {
        this.log('info', activityMessage('tagPolicyPurged', { purged }), undefined, {
          source: 'system'
        })
      }

      const gallery = this.crawlBrowseModels()
      total = gallery.length
      emitProgress({
        phase: 'scan',
        tags: newlyBlocked,
        scanned: 0,
        total,
        purged
      }, tagApplyMessage('scanStart', { total }))

      for (const m of gallery) {
        scanned++
        const hit = firstPolicyMatch(m.tags ?? [], newlyPaused, newlyBanned, getTagPolicyOptions())
        if (hit) {
          // EA / awaiting-access stay on Early Access — pause/ban is an indicator there.
          if (
            m.isEarlyAccess ||
            inventory.modelHasAwaitingAccessDeferred(m.id, m.versionId)
          ) {
            inventory.removeTagSkipReview(m.id)
          } else {
            inventory.recordTagSkipReview({
              modelId: m.id,
              versionId: m.versionId,
              modelName: m.name,
              modelType: m.type,
              author: m.creator || '',
              baseModel: m.baseModel || '',
              previewUrl: m.previewUrl,
              pageUrl: m.pageUrl,
              sourceDomain: m.sourceDomain,
              tags: m.tags ?? [],
              blockedTag: hit.policyTag,
              matchedModelTag: hit.modelTag,
              policy: hit.kind,
              downloadCount: m.downloadCount,
              thumbsUpCount: m.thumbsUpCount
            })
            matched++
          }
        }
        if (scanned % 40 === 0 || scanned === total) {
          emitProgress({
            phase: 'scan',
            tags: newlyBlocked,
            scanned,
            total,
            matched,
            purged
          }, tagApplyMessage('scanning', { scanned, total, matched }))
          await sleep(0)
        }
      }

      emitProgress({
        phase: 'cleanup',
        tags: newlyBlocked,
        scanned,
        total,
        matched,
        purged
      }, tagApplyMessage('cleanup'))
      staleRemoved = inventory.pruneStaleTagSkipReviews(next.paused, next.banned)
      emitMissingList(this.window)
    }

    if (fullyRemoved.length) {
      const formerSkips = inventory
        .getAllTagSkipReviews()
        .filter((row) => fullyRemoved.some((t) => tagAliasMatch(t, row.blockedTag)))
      inventory.removeTagSkipReviewsForTags(fullyRemoved)
      emitMissingList(this.window)

      let queuedFromSkips = 0
      if (shouldCrawlAutoDownload()) {
        queuedFromSkips = this.queueFormerTagSkipReviews(formerSkips, {
          manual: !shouldAutoQueue()
        })
      }

      emitProgress({
        phase: 'refresh',
        tags: fullyRemoved,
        scanned,
        total,
        matched: queuedFromSkips,
        purged,
        staleRemoved
      }, tagApplyMessage('refresh'))
      const galleryModels = this.refreshBrowseGalleryUi()
      const tagLabel = fullyRemoved.join(', ')
      if (shouldCrawlAutoDownload()) {
        const filled = this.fillBrowseDownloadPipeline('system', true)
        const totalQueued = queuedFromSkips + filled
        if (totalQueued > 0) {
          const parts =
            queuedFromSkips && filled
              ? activityPart('tagPolicyPartsBoth', { missing: queuedFromSkips, browse: filled })
              : queuedFromSkips
                ? activityPart('tagPolicyPartsMissing', { missing: queuedFromSkips })
                : filled
                  ? activityPart('tagPolicyPartsBrowse', { browse: filled })
                  : ''
          this.log(
            'info',
            activityMessage('tagPolicyRemovedQueued', { tags: tagLabel, total: totalQueued, parts, checked: galleryModels }),
            undefined,
            { source: 'system' }
          )
        } else {
          this.log(
            'info',
            activityMessage('tagPolicyRemovedRechecked', { tags: tagLabel, count: galleryModels }),
            undefined,
            { source: 'system' }
          )
        }
      } else {
        this.log(
          'info',
          activityMessage('tagPolicyRemovedRefreshed', { tags: tagLabel, count: galleryModels }),
          undefined,
          { source: 'system' }
        )
      }

      emitProgress({
        phase: 'done',
        tags: fullyRemoved,
        scanned,
        total,
        matched: queuedFromSkips,
        purged,
        staleRemoved
      }, queuedFromSkips
        ? tagApplyMessage('doneRemovedQueued', { tags: tagLabel, queued: queuedFromSkips })
        : tagApplyMessage('doneRemoved', { tags: tagLabel }))
      return
    }

    if (unpaused.length || unbanned.length || newlyPaused.length || newlyBanned.length) {
      staleRemoved += inventory.pruneStaleTagSkipReviews(next.paused, next.banned)
      emitMissingList(this.window)
    }

    emitProgress({
      phase: 'refresh',
      tags: newlyBlocked,
      scanned,
      total,
      matched,
      purged,
      staleRemoved
    }, tagApplyMessage('refresh'))
    this.refreshBrowseGalleryUi()

    if (newlyBlocked.length) {
      this.log(
        'info',
        activityMessage('tagPolicyApplied', { tags: newlyBlocked.join(', '), purged, matched, stale: staleRemoved }),
        undefined,
        { source: 'system' }
      )
    }

    emitProgress({
      phase: 'done',
      tags: newlyBlocked,
      scanned,
      total,
      matched,
      purged,
      staleRemoved
    }, !newlyBlocked.length
      ? tagApplyMessage('donePolicy')
      : staleRemoved
        ? tagApplyMessage('doneBlockedStale', { matched, purged, stale: staleRemoved })
        : tagApplyMessage('doneBlocked', { matched, purged }))
  }

  /** Pause-only wrapper — prefer onTagPolicyChanged. */
  async onHiddenTagsChanged(previous: string[], next: string[]): Promise<void> {
    const banned = getSettings().bannedTags ?? []
    await this.onTagPolicyChanged({ paused: previous, banned }, { paused: next, banned })
  }

  /** Public browse-gallery snapshot for enrichment / UI helpers. */
  getBrowseGalleryModels(
    ruleId?: string,
    options?: { preferredPreviews?: boolean }
  ): WatchRuleTestModel[] {
    return this.crawlBrowseModels(ruleId, {
      preferredPreviews: options?.preferredPreviews !== false ? true : false
    })
  }

  /** Build merged browse gallery for UI (all enabled rules). */
  getBrowseGallerySnapshot(): WatchRuleTestResult | null {
    const merged = this.crawlBrowseModels()
    if (!merged.length) return null
    const result = this.buildBrowseResult(
      merged,
      {
        pageSize: merged.length,
        currentPage: 1,
        nextCursor: null,
        totalItems: merged.length
      },
      this.browseEnumsOrFallback()
    )
    result.crawlSource = 'night'
    result.tagsInResults = aggregateResultTags(merged)
    return result
  }

  /** Push current in-memory browse gallery to the UI (after tag policy change). */
  refreshBrowseGalleryUi(): number {
    const rule = getWatchRules().find((r) => r.enabled)
    if (!rule || !this.emitBrowseGallerySnapshot(rule)) return 0
    return this.crawlBrowseGalleryLength()
  }

  private emitBrowseGallerySnapshot(
    rule: WatchRule,
    meta?: {
      pageNumber?: number
      nextCursor?: string | null
      catalogComplete?: boolean
      pageQueued?: number
      pageModelsOnPage?: number
    }
  ): boolean {
    // `full` replaces the renderer's entire gallery, so it must include every enabled rule.
    // A per-rule snapshot here erased other rules after scans/access checks/tag changes.
    const merged = this.crawlBrowseModels()
    if (!merged.length) return false
    const settings = getSettings()
    // Quiet harvest: do not push the full in-memory gallery into the renderer.
    if (settings.updateBrowseOnCrawl === false) {
      const stats = this.browseGalleryStats(merged)
      const emptyResult = this.buildBrowseResult(
        [],
        {
          pageSize: meta?.pageModelsOnPage ?? 0,
          currentPage: meta?.pageNumber ?? 1,
          nextCursor: meta?.nextCursor ?? null,
          totalItems: merged.length
        },
        this.browseEnumsOrFallback()
      )
      emptyResult.crawlSource = 'night'
      emptyResult.tagsInResults = []
      this.emit('crawl:page', {
        ruleId: rule.id,
        ruleName: rule.name,
        pageNumber: meta?.pageNumber ?? 1,
        pageModelsAdded: 0,
        pageModelsOnPage: meta?.pageModelsOnPage ?? 0,
        galleryTotal: merged.length,
        galleryStats: stats,
        catalogComplete: meta?.catalogComplete,
        pageQueued: meta?.pageQueued ?? 0,
        galleryMode: 'full',
        galleryGeneration: this.browseGalleryGeneration,
        result: emptyResult
      })
      return true
    }
    const result = this.buildBrowseResult(
      merged,
      {
        pageSize: merged.length,
        currentPage: meta?.pageNumber ?? 1,
        nextCursor: meta?.nextCursor ?? null,
        totalItems: merged.length
      },
      this.browseEnumsOrFallback()
    )
    result.crawlSource = 'night'
    result.tagsInResults = aggregateResultTags(merged)
    this.emit('crawl:page', {
      ruleId: rule.id,
      ruleName: rule.name,
      pageNumber: meta?.pageNumber ?? 1,
      pageModelsAdded: 0,
      pageModelsOnPage: meta?.pageModelsOnPage ?? 0,
      galleryTotal: merged.length,
      galleryStats: this.browseGalleryStats(merged),
      catalogComplete: meta?.catalogComplete,
      pageQueued: meta?.pageQueued ?? 0,
      galleryMode: 'full',
      galleryGeneration: this.browseGalleryGeneration,
      result
    })
    return true
  }

  private lastPipelineFillAt = 0
  /** One-shot: empty pipeline hit fill cooldown — top up remaining gallery New after cooldown. */
  private deferredPipelineFillTimer: ReturnType<typeof setTimeout> | null = null

  private clearDeferredPipelineFill(): void {
    if (this.deferredPipelineFillTimer) {
      clearTimeout(this.deferredPipelineFillTimer)
      this.deferredPipelineFillTimer = null
    }
  }

  private scheduleDeferredPipelineFill(delayMs: number): void {
    if (this.deferredPipelineFillTimer) return
    this.deferredPipelineFillTimer = setTimeout(() => {
      this.deferredPipelineFillTimer = null
      this.maybeFillDownloadQueue()
    }, Math.max(50, delayMs))
  }

  /** Top up auto-queue toward AUTO_QUEUE_PIPELINE_CAP when slots free. */
  maybeFillDownloadQueue(): void {
    if (!getSettings().nightMode) {
      this.clearDeferredPipelineFill()
      return
    }
    const autoPipeline = this.downloadQueue
      .getItems()
      .filter(
        (i) =>
          (i.status === 'queued' || i.status === 'downloading') && i.manual !== true
      ).length
    if (autoPipeline >= AUTO_QUEUE_PIPELINE_CAP) {
      this.clearDeferredPipelineFill()
      if (shouldCrawlAutoDownload()) this.maybeStartAutoDownloads()
      return
    }
    const now = Date.now()
    const sinceFill = now - this.lastPipelineFillAt
    // Short debounce avoids thrash when many items finish in a burst.
    if (sinceFill < 2_500) {
      this.scheduleDeferredPipelineFill(2_500 - sinceFill)
      return
    }
    this.clearDeferredPipelineFill()
    this.lastPipelineFillAt = now
    // Prefer ready Early-access unlocks, then browse gallery New.
    const fromEa = this.downloadQueue.requeueDeferred()
    // Runs after every settled download — read the gallery only until the Harvest rows are full again.
    const filled = this.fillBrowseDownloadPipeline('system', false, true)
    if (fromEa > 0 || filled > 0) {
      this.log('info', activityMessage('pipelineFilled', { fromEa, filled }), undefined, { source: 'crawl' })
    }
    if (shouldCrawlAutoDownload()) {
      this.maybeStartAutoDownloads()
    }
  }

  private crawlModelKey(m: WatchRuleTestModel): string {
    return browseModelDedupeKey(m)
  }

  constructor(
    pool: CivitaiClientPool,
    downloadQueue: DownloadQueue,
    getWindow: () => BrowserWindow | null
  ) {
    this.pool = pool
    this.downloadQueue = downloadQueue
    this.window = getWindow
    // Heavy inventory reads happen in hydrateSessionState() after the Loading popup closes.
    this.pendingVersions = []
    this.activity = []
    this.lastLibraryVersionScanAt = getLastLibraryVersionScanAt() ?? 0
    setCrawlPaceStatusHook((info) => {
      if (info.behindPriorRequest) {
        const prior = info.priorLabel?.trim()
        this.emitFetchDetail(
          prior === CRAWL_SEARCH_LABEL
            ? crawlDetail('queuedBehindSearch')
            : prior
              ? crawlDetail('queuedBehind', { prior })
              : crawlDetail('queuedBehindPrior')
        )
        return
      }
      if (info.waitMs > 40) {
        this.emitFetchDetail(
          crawlDetail('apiPause', { seconds: Math.max(1, Math.ceil(info.waitMs / 100) / 10) })
        )
      }
    })
    setCrawlHttpStatusHook((info) => {
      if (info.kind === 'http-waiting') {
        this.emitFetchDetail(
          crawlDetail(info.path.startsWith('/models/') ? 'waitingModelDetails' : 'waitingSearch')
        )
        return
      }
      if (info.kind === 'http-received') {
        this.emitFetchDetail(crawlDetail('responseReceived'))
        return
      }
      this.emitFetchDetail(crawlDetail('retry', { attempt: info.attempt, attempts: info.attempts }))
    })
  }

  /** Load pending/activity from SQLite — call only after UI Loading popup is gone. */
  private async hydrateSessionState(): Promise<void> {
    const yieldMain = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
    this.pendingVersions = inventory.getAllPendingVersions()
    await yieldMain()
    this.pendingVersions = pruneIrrelevantPendingVersions(
      this.pendingVersions,
      this.ruleQueueLog('crawl')
    )
    await yieldMain()
    // Boot UI already showed a short activity window; keep hydrate lighter.
    this.activity = inventory.getActivityLog(500)
  }

  private buildBrowseResult(...args: Parameters<typeof buildWatchRuleTestResult>): WatchRuleTestResult {
    const result = buildWatchRuleTestResult(...args)
    result.sampleModels = applyBrowseQueueAccess(result.sampleModels, this.downloadQueue.getItems(), {
      queuePaused: this.downloadQueue.isPaused()
    })
    return result
  }

  private emit(channel: string, data?: unknown): void {
    sendToRenderer(this.window, channel, data)
  }

  private flushActivityEmits(): void {
    this.activityEmitTimer = null
    const batch = this.pendingActivityEmits.splice(0)
    for (const entry of batch) {
      this.emit('activity:entry', entry)
    }
  }

  private scheduleActivityEmit(entry: ActivityEntry): void {
    this.pendingActivityEmits.push(entry)
    if (this.activityEmitTimer) return
    this.activityEmitTimer = setTimeout(() => this.flushActivityEmits(), 200)
  }

  /** `text` is activityMessage(code, vars): the English goes to `message` and main.log, the code to the UI. */
  log(
    level: ActivityEntry['level'],
    text: ActivityText,
    ruleId?: string,
    extras?: ActivityLogMeta & { source?: ActivitySource }
  ): void {
    const message = text.message
    const entry: ActivityEntry = {
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      level,
      message,
      messageMsg: text.messageMsg,
      source: extras?.source ?? 'system',
      ruleId,
      modelId: extras?.modelId,
      versionId: extras?.versionId
    }
    const logConfig = activityLogConfigFromSettings(getSettings())
    if ((level === 'warn' || level === 'error') && shouldFileLogActivity(entry, logConfig)) fileLog(level, `activity:${extras?.source ?? 'system'}`, message)
    if (!shouldPersistActivityLog(entry, logConfig)) return
    this.activity.unshift(entry)
    if (this.activity.length > 2000) this.activity.length = 2000
    inventory.appendActivityEntry(entry)
    this.scheduleActivityEmit(entry)
  }

  private ruleQueueLog(source: ActivitySource): import('../shared/types').ActivityLogFn {
    return (level, text, ruleId, meta) =>
      this.log(level, text, ruleId, { source, modelId: meta?.modelId, versionId: meta?.versionId })
  }

  setStatus(status: AppStatus): void {
    this.status = status
    this.emit('app:status', status)
    try {
      this.statusListener?.(status)
    } catch (err) {
      console.error('[scheduler] Status listener failed:', err)
    }
  }

  /** Main-process observer of status changes (keep awake while a harvest scan runs). */
  setStatusListener(listener: ((status: AppStatus) => void) | undefined): void {
    this.statusListener = listener
    listener?.(this.status)
  }

  getStatus(): AppStatus {
    return this.status
  }

  getScheduleInfo(): import('../shared/types').ScanScheduleInfo {
    const settings = getSettings()
    return {
      scanIntervalMinutes: this.effectiveScanIntervalMinutes(),
      nextScanAt:
        this.nextIntervalScanAt && this.nextIntervalScanAt > Date.now()
          ? new Date(this.nextIntervalScanAt).toISOString()
          : null,
      nightMode: Boolean(settings.nightMode),
      crawlRunning: this.crawler.isRunning()
    }
  }

  getActivity(): ActivityEntry[] {
    return [...this.activity]
  }

  isLibraryScanning(): boolean {
    return this.libraryScanning
  }

  private lastLibraryVersionScanAt = 0
  private libraryVersionScanTimer: ReturnType<typeof setTimeout> | null = null
  /** True while Harvest is in peek-only wait (catalogs done) — library version poll may run then. */
  private harvestPeekIdle = false
  /** One Missing API recheck per app session (with first library model fetch — not harvest). */
  private missingRecheckedThisSession = false

  /**
   * Probe Missing (Suspect + Unavailable) once after launch, alongside the first
   * library version fetch — keeps harvest scans free of extra /models/{id} traffic.
   */
  private async recheckMissingOnceThisSession(): Promise<void> {
    if (this.missingRecheckedThisSession) return
    this.missingRecheckedThisSession = true
    const items = inventory.getAllMissingModels()
    if (!items.length) return
    this.log('info', activityMessage('missingCheckProbing', { count: items.length }), undefined, { source: 'library' })
    try {
      const result = await recheckMissingModels(this.pool, this.window)
      this.log(
          'success',
          activityMessage(result.throttled ? 'missingCheckDoneStopped' : 'missingCheckDone', {
            checked: result.checked,
            recovered: result.recovered,
            confirmed: result.confirmed
          }),
          undefined,
          { source: 'library' }
        )
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.log('warn', activityMessage('missingCheckFailed', { error: msg }), undefined, { source: 'library' })
    }
  }

  /**
   * One Civitai GET /models/{id} per owned model (not SHA256). Slow on large libraries —
   * runs in background so New Versions fills without a manual “Check library” click.
   * Cooldown is persisted so restarting the app does not immediately re-poll.
   */
  scheduleBackgroundLibraryVersionScan(delayMs = 5_000): void {
    if (this.libraryVersionScanTimer) return
    this.libraryVersionScanTimer = setTimeout(() => {
      this.libraryVersionScanTimer = null
      void this.runLibraryVersionScanIfDue()
    }, Math.max(0, delayMs))
  }

  private async runLibraryVersionScanIfDue(minIntervalMs = 5 * 60_000): Promise<void> {
    // Do not compete with a one-shot scan or an active Harvest catalog walk.
    if (this.libraryScanning || this.scanning || (this.continuousCrawlPromise && !this.harvestPeekIdle)) {
      this.scheduleBackgroundLibraryVersionScan(60_000)
      return
    }
    if (!outputFoldersConfigured()) {
      await this.recheckMissingOnceThisSession()
      return
    }
    if (inventory.getAllVersions().length === 0) {
      await this.recheckMissingOnceThisSession()
      return
    }
    const now = Date.now()
    if (this.lastLibraryVersionScanAt > 0 && now - this.lastLibraryVersionScanAt < minIntervalMs) {
      // Library cooldown — still probe Missing once this session (Unavailable won't be harvested).
      await this.recheckMissingOnceThisSession()
      return
    }
    await this.runLibraryVersionScan()
  }

  async runLibraryVersionScan(options: { force?: boolean } = {}): Promise<LibraryVersionScanResult> {
    if (this.libraryScanning) {
      this.log('warn', activityMessage('libraryCheckRunning'), undefined, { source: 'library' })
      return { modelsChecked: 0, modelsSkipped: 0, newVersions: 0, upToDate: 0, errors: [] }
    }
    if (this.scanning) {
      this.log('warn', activityMessage('watchScanRunning'), undefined, {
        source: 'library'
      })
      return { modelsChecked: 0, modelsSkipped: 0, newVersions: 0, upToDate: 0, errors: [] }
    }

    const owned = inventory.getAllVersions()
    if (!owned.length) {
      await this.recheckMissingOnceThisSession()
      this.log('info', activityMessage('libraryCheckEmpty'), undefined, { source: 'library' })
      return { modelsChecked: 0, modelsSkipped: 0, newVersions: 0, upToDate: 0, errors: [] }
    }

    this.libraryScanning = true
    this.lastLibraryVersionScanAt = Date.now()
    markLibraryVersionScan(this.lastLibraryVersionScanAt)
    // Manual "Check library" may own the status bar. Background sweeps must NOT
    // overwrite Harvest "scanning" / crawl:progress (that hid Fetching page · Rule).
    if (options.force) {
      this.setStatus('checking')
    }
    const uniqueModels = new Set(owned.map((v) => v.modelId)).size
    this.log(
      'info',
      options.force
        ? activityMessage('libraryCheckForce', { count: uniqueModels })
        : activityMessage('libraryCheckStart'),
      undefined,
      { source: 'library' }
    )

    try {
      await this.recheckMissingOnceThisSession()
      const result = await scanOwnedModelsForNewVersions(
        this.pool,
        this.downloadQueue,
        this.pendingVersions,
        this.pendingChangeHandler,
        {
          force: options.force === true,
          log: this.ruleQueueLog('library'),
          onProgress: (current, total, modelName) => {
            this.emit('version-scan:progress', { current, total, modelName })
          }
        }
      )
      const errMsg = result.errors.length ? activityPart('libraryCheckDoneErrors', { count: result.errors.length }) : ''
      const skipMsg = result.modelsSkipped ? activityPart('libraryCheckDoneSkipped', { count: result.modelsSkipped }) : ''
      this.log(
        'success',
        activityMessage('libraryCheckDone', {
          newVersions: result.newVersions,
          upToDate: result.upToDate,
          checked: result.modelsChecked,
          skipped: skipMsg,
          errors: errMsg
        }),
        undefined,
        { source: 'library' }
      )
      if (shouldAutoDownloadNewVersions()) {
        this.maybeStartAutoDownloads()
      }
      // More due models: keep draining the ID list — but yield while catalog crawl is busy.
      if (!options.force && result.modelsSkipped > 0) {
        if (this.libraryVersionScanTimer) clearTimeout(this.libraryVersionScanTimer)
        this.libraryVersionScanTimer = setTimeout(() => {
          this.libraryVersionScanTimer = null
          if (
            this.libraryScanning ||
            this.scanning ||
            (this.continuousCrawlPromise && !this.harvestPeekIdle)
          ) {
            // Catalog still walking — retry later instead of stealing API from Page N.
            this.scheduleBackgroundLibraryVersionScan(60_000)
            return
          }
          void this.runLibraryVersionScan()
        }, 45_000)
      } else if (!options.force) {
        // Full pass done — schedule the next sweep soon (cooldown is per-model).
        this.scheduleBackgroundLibraryVersionScan(5 * 60_000)
      }
      return result
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.log('error', activityMessage('libraryCheckFailed', { error: msg }), undefined, { source: 'library' })
      return { modelsChecked: 0, modelsSkipped: 0, newVersions: 0, upToDate: 0, errors: [msg] }
    } finally {
      this.libraryScanning = false
      this.emit('version-scan:complete')
      if (this.scanning || this.crawler.isRunning() || this.continuousCrawlPromise) {
        this.setStatus('scanning')
      } else if (!this.downloadQueue.isBusy()) {
        this.setStatus('idle')
      }
    }
  }

  getPendingVersions(): PendingVersion[] {
    // Before hydrateSessionState(), pendingVersions is [] — do not prune (that used to
    // buildInventorySnapshot / SELECT * the whole library and freeze Windows title bar).
    if (this.pendingVersions.length > 0) {
      const before = this.pendingVersions.length
      this.pendingVersions = pruneIrrelevantPendingVersions(
        this.pendingVersions,
        this.ruleQueueLog('crawl')
      )
      inventory.pruneSkippedPendingVersions()
      if (this.pendingVersions.length !== before) {
        this.emitPendingVersions()
      }
      this.schedulePendingPreviewEnrich()
      this.schedulePackSiblingPendingSync()
    }
    return this.combinedPendingVersions()
  }

  /** Active Updates offers + persisted skipped rows (flagged). */
  private combinedPendingVersions(): PendingVersion[] {
    const active = this.pendingVersions.map((p) => ({ ...p, skipped: false as const }))
    const skipped = inventory.getAllSkippedPendingVersions()
    return [...active, ...skipped]
  }

  /** Restore persisted Updates after Unban, even with an empty cold-start Browse gallery. */
  restoreModelUpdatesAfterUnban(modelId: number, stub?: BanModelStub): number {
    const models: WatchRuleTestModel[] = []
    // Only materialize the affected model; no preferred-preview SQL for the whole gallery.
    for (const card of this.iterateCrawlBrowseModels()) {
      if (card.id === modelId) models.push(card)
    }
    const versionId = stub?.versionId
    // Older builds deleted the offers on Ban. Recover their last known version from
    // the saved ban metadata, still passing all normal ownership / ban / access checks.
    if (versionId && versionId > 0 && !models.some(card => card.versionId === versionId) &&
      !inventory.hasPendingVersion(versionId)) {
      models.push({
        id: modelId, versionId, name: stub.modelName || `Model #${modelId}`,
        type: stub.modelType || 'LORA', baseModel: stub.baseModel || '',
        creator: stub.author, tags: stub.tags ?? [], previewUrl: stub.previewUrl,
        previewUrls: stub.previewUrl ? [stub.previewUrl] : [], sourceDomain: stub.sourceDomain,
        downloadCount: stub.downloadCount, thumbsUpCount: stub.thumbsUpCount,
        inInventory: false, isBanned: false
      })
    }
    return this.syncBrowseUpdates(models, { refreshPending: true })
  }

  /**
   * Immediate Browse → Updates sync. Browse already holds full cards for owned-model
   * newer versions (badge "Update"), so create pending rows without waiting for the
   * Library scan (45 min per-model cooldown) or gallery crawl position.
   */
  syncBrowseUpdates(models: WatchRuleTestModel[], options?: { refreshPending?: boolean }): number {
    if (!models.length && !options?.refreshPending) return 0
    let offered = 0
    let alreadyPending = 0
    const skipped = { owned: 0, skipped: 0, banned: 0, noOwned: 0, deferred: 0, earlyAccess: 0 }
    const offeredIds: number[] = []
    for (const m of models.slice(0, 200)) {
      if (!m || m.id <= 0 || !(m.versionId > 0)) continue
      try {
        if (inventory.hasVersion(m.versionId)) {
          skipped.owned++
          continue
        }
        if (inventory.isVersionAutoDownloadBlocked(m.versionId)) {
          skipped.skipped++
          continue
        }
        if (inventory.isModelDownloadBlocked(m.id) || inventory.isMissingUnavailable(m.id)) {
          skipped.banned++
          continue
        }
        if (!inventory.getVersionsForModel(m.id).length) {
          skipped.noOwned++
          continue
        }
        if (inventory.getDeferredDownload(m.versionId)) {
          skipped.deferred++
          continue
        }
        if (
          offerPendingFromBrowseCard(m, {
            downloadQueue: this.downloadQueue,
            log: this.ruleQueueLog('crawl')
          })
        ) {
          offered++
          offeredIds.push(m.versionId)
        } else if (m.isEarlyAccess) {
          skipped.earlyAccess++
        } else {
          alreadyPending++
        }
      } catch {
        /* keep syncing the rest */
      }
    }
    // Always reconcile in-memory rows with DB (covers rows added by crawl paths too).
    const fresh = pruneIrrelevantPendingVersions(
      inventory.getAllPendingVersions(),
      this.ruleQueueLog('crawl')
    )
    const before = new Set(this.pendingVersions.map((p) => p.versionId))
    const after = new Set(fresh.map((p) => p.versionId))
    let changed = before.size !== after.size
    if (!changed) {
      for (const id of after) {
        if (!before.has(id)) {
          changed = true
          break
        }
      }
    }
    if (changed || options?.refreshPending) {
      this.pendingVersions = fresh
      // refreshPending = a user action (Unban, model actions): the Updates list is pushed at once.
      this.emitPendingVersions({ now: options?.refreshPending === true })
    }
    if (!models.length) return 0
    // Immediately-pruned offers (base filter etc.) — surface the reason in Activity.
    const pruned = offeredIds.filter((id) => !after.has(id))
    const skipParts = Object.entries(skipped)
      .filter(([, n]) => n > 0)
      .map(([k, n]) => `${k}:${n}`)
    this.log(
      pruned.length ? 'warn' : 'info',
      activityMessage(pruned.length ? 'browseSyncPruned' : 'browseSync', {
        received: models.length,
        offered,
        pending: alreadyPending,
        skipped: skipParts.length ? activityPart('browseSyncSkipped', { list: `{${skipParts.join(', ')}}` }) : '',
        ...(pruned.length ? { count: pruned.length, ids: pruned.join(', ') } : {})
      }),
      undefined,
      { source: 'crawl' }
    )
    return offered
  }

  /**
   * The Updates push carries the whole list plus every skipped row (MBs) and a crawl changed it per model
   * (4218 sends in 120 s in the lab, 26 s of IPC serialisation, renderer out of memory). Crawl changes are coalesced
   * (first at once, then at most one per second); a user action (`now`) is sent at once.
   */
  private readonly pendingVersionsSender = createCoalescedSender(
    () => this.emit('pending:versions', this.combinedPendingVersions()),
    PENDING_VERSIONS_COALESCE_MS
  )

  private emitPendingVersions(options?: { now?: boolean }): void {
    this.pendingVersionsSender()
    if (options?.now) this.pendingVersionsSender.flush()
  }

  private pendingPreviewEnrichBusy = false
  private pendingPreviewEnrichKey = ''
  private packSiblingPendingSyncBusy = false
  private packSiblingPendingSyncAt = 0
  private postDownloadVersionCheckBusy = new Set<number>()

  /** After a successful download — drop Updates row + offer remaining same-model versions. */
  offerSiblingVersionsAfterDownload(info: {
    modelId: number
    versionId?: number
    sourceDomain?: import('../shared/types').CivitaiDomain
  }): void {
    const modelId = info.modelId
    if (info.versionId && info.versionId > 0) {
      const before = this.pendingVersions.length
      this.pendingVersions = this.pendingVersions.filter((p) => p.versionId !== info.versionId)
      inventory.removePendingVersion(info.versionId)
      if (this.pendingVersions.length !== before) {
        this.emitPendingVersions()
      }
    }
    if (modelId <= 0 || this.postDownloadVersionCheckBusy.has(modelId)) return
    this.postDownloadVersionCheckBusy.add(modelId)
    inventory.clearLibraryVersionChecked(modelId)
    void (async () => {
      try {
        const result = await offerNewVersionsForOwnedModel(
          this.pool,
          this.downloadQueue,
          modelId,
          this.pendingVersions,
          this.pendingChangeHandler,
          {
            preferredDomain: info.sourceDomain,
            log: this.ruleQueueLog('library')
          }
        )
        if (result.newVersions > 0) {
          this.log('info', activityMessage('updatesOffered', { count: result.newVersions, modelId }), undefined, { source: 'library', modelId })
          if (shouldAutoDownloadNewVersions()) {
            this.maybeStartAutoDownloads()
          }
        }
      } finally {
        this.postDownloadVersionCheckBusy.delete(modelId)
      }
    })()
  }

  /**
   * Keep offering missing versions for partially owned Browse models until Updates
   * has them (or they are skipped). Not a one-shot — empty runs must not stick forever.
   */
  private schedulePackSiblingPendingSync(): void {
    if (this.packSiblingPendingSyncBusy) return
    if (Date.now() - this.packSiblingPendingSyncAt < 15_000) return
    this.packSiblingPendingSyncAt = Date.now()
    this.packSiblingPendingSyncBusy = true
    void (async () => {
      try {
        const snapshot = inventory.buildInventorySnapshot()
        const gallery = this.getBrowseGalleryModels()
        const pendingIds = new Set(this.pendingVersions.map((p) => p.versionId))
        const ids = new Set<number>()
        const domainByModel = new Map<number, import('../shared/types').CivitaiDomain>()
        for (const m of gallery) {
          if (m.id <= 0 || m.versionId <= 0) continue
          if (snapshot.versionIds.has(m.versionId)) continue
          if (pendingIds.has(m.versionId)) continue
          if (inventory.isVersionAutoDownloadBlocked(m.versionId)) continue
          const ownsOtherOnSamePage = gallery.some(
            (x) =>
              x.id === m.id &&
              x.versionId > 0 &&
              x.versionId !== m.versionId &&
              snapshot.versionIds.has(x.versionId)
          )
          const ownsByModelId = snapshot.versionsByModel.has(m.id)
          if (!ownsOtherOnSamePage && !ownsByModelId) continue
          ids.add(m.id)
          if (m.sourceDomain && !domainByModel.has(m.id)) {
            domainByModel.set(m.id, m.sourceDomain)
          }
        }
        const recentCutoff = Date.now() - 3 * 24 * 60 * 60 * 1000
        for (const v of inventory.getAllVersions()) {
          if (v.modelId <= 0 || snapshot.ignoredModelIds.has(v.modelId)) continue
          const at = Date.parse(v.downloadedAt)
          if (!Number.isFinite(at) || at < recentCutoff) continue
          ids.add(v.modelId)
          if (v.civitaiDomain && !domainByModel.has(v.modelId)) {
            domainByModel.set(v.modelId, v.civitaiDomain)
          }
        }
        if (!ids.size) return
        let offered = 0
        for (const modelId of ids) {
          const result = await offerNewVersionsForOwnedModel(
            this.pool,
            this.downloadQueue,
            modelId,
            this.pendingVersions,
            this.pendingChangeHandler,
            {
              preferredDomain: domainByModel.get(modelId),
              log: this.ruleQueueLog('library')
            }
          )
          offered += result.newVersions
        }
        if (offered > 0) {
          this.log('info', activityMessage('updatesSyncOffered', { count: offered }), undefined, { source: 'library' })
        }
      } finally {
        this.packSiblingPendingSyncBusy = false
      }
    })()
  }

  /** One-shot (per pending set) fix so Updates cards show each version’s own preview. */
  private schedulePendingPreviewEnrich(): void {
    const key = this.pendingVersions
      .map((p) => p.versionId)
      .sort((a, b) => a - b)
      .join(',')
    if (!key || key === this.pendingPreviewEnrichKey || this.pendingPreviewEnrichBusy) return
    this.pendingPreviewEnrichBusy = true
    void enrichPendingVersionPreviews(this.pool, this.pendingVersions, (pending) => {
      this.pendingVersions = pending
      this.emitPendingVersions()
    })
      .then(() => {
        this.pendingPreviewEnrichKey = key
      })
      .finally(() => {
        this.pendingPreviewEnrichBusy = false
      })
  }

  private startupPromise: Promise<void> | null = null

  /** Finish startup prep (queue purge / optional scan). Does not wait for continuous crawl. */
  start(): Promise<void> {
    if (!this.startupPromise) {
      this.startupPromise = this.startAfterLibraryReady().finally(() => {
        this.startupPromise = null
      })
    }
    return this.startupPromise
  }

  /**
   * Library ↔ disk prep, then session start.
   * Must stay fast — app:rendererReady used to await this and the Loading popup
   * stayed up through Civitai scan/harvest. Crawl is fire-and-forget below.
   */
  private async startAfterLibraryReady(): Promise<void> {
    const yieldMain = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
    // Queue restore + inventory hydrate — was in initIpc and froze the Loading popup /
    // Windows “Not Responding” (existsSync × entire library, full snapshot prune).
    this.downloadQueue.restoreFromDisk()
    await yieldMain()
    await this.hydrateSessionState()
    this.emitPendingVersions()
    await yieldMain()

    void this.browseEnumsForUi().catch(() => {})
    this.bumpBrowseGalleryGeneration()
    this.clearCrawlBrowseAccum()
    this.emitBrowseGalleryReset()
    // Clear in-memory peek counters only — keep catalogPass so we do not re-walk Page 1…N
    // when Browse rules are unchanged (UI restores from browse_card_cache + browse_rule_gallery).
    resetCatalogSessionForAppStart()
    this.crawler.resetPaginationHints()
    this.log('info', activityMessage('sessionStarting'), undefined, { source: 'crawl' })
    const settings = getSettings()
    if (outputFoldersConfigured()) {
      const reach = await probeConfiguredOutputFolders()
      if (!reach.ok) {
        this.log('error', activityMessage('reason', { text: reach.message }), undefined, { source: 'system' })
        this.downloadQueue.pause('outputMissing')
        sendToRenderer(this.window, 'app:storageError', reach.message)
      } else {
        // Full folder walk / path repair is Settings → Sync library from disk only.
        this.downloadQueue.syncWithInventory()
        this.log('info', activityMessage('diskSyncSkipped'), undefined, { source: 'system' })
      }
    }
    this.restartInterval()
    this.startEarlyAccessWatcher()
    // Harvest and the startup scan start once the renderer loaded its boot lists (Library, Updates), not in parallel
    // with those reads, or after the 60 s fallback. Never awaited (the scan must not block Loading).
    this.bootListsGate.arm()
    this.bootListsGate.whenOpen(() => {
      if (settings.scanOnStartup) void this.runScan()
      this.ensureContinuousCrawl()
    })
    // New Versions poll: GET /models/{id} in batches — wait until catalog peek settles.
    this.scheduleBackgroundLibraryVersionScan(45_000)
    // Do not wait for the first crawl page — resume the pump immediately when auto-download is on.
    this.maybeStartAutoDownloads()
  }

  private maybeStartAutoDownloads(logText?: ActivityText): void {
    if (!shouldCrawlAutoDownload()) return
    const waiting = this.downloadQueue.getItems().filter((i) => i.status === 'queued')
    if (!waiting.length) return
    this.downloadQueue.start()
    this.setStatus('downloading')
    if (logText) {
      this.log('info', logText, undefined, { source: 'system' })
    }
  }

  /**
   * Apply crawl auto-download setting — pause queue and stop in-progress work, or resume.
   * Returns true when it refilled the queue from the Harvest gallery (the caller then does not run a second pass).
   */
  applyCrawlAutoDownloadPolicy(): boolean {
    if (!shouldCrawlAutoDownload()) {
      const { cancelled, finishing } = this.downloadQueue.stopAutoDownloadsGracefully(1)
      if (cancelled > 0 || finishing > 0) {
        this.log('info', activityMessage('downloadsPausedStopped', { cancelled, finishing }), undefined, { source: 'system' })
      } else {
        this.downloadQueue.pause()
      }
      this.setStatus(
        this.downloadQueue.getItems().some((i) => i.status === 'downloading') ? 'downloading' : 'idle'
      )
      return false
    }
    // Resume: refill from harvest gallery, then start the pump.
    let refilled = false
    if (shouldAutoQueue()) {
      const allowOutsideNightMode = !getSettings().nightMode
      // Fill the 10 Harvest rows and stop (as the refill after each download). A full gallery pass here would run on
      // every settings save with downloads on and hold the main thread for seconds; Updates offers, tag-skip
      // reviews and Early access rows still come from the per-page reconcile and the idle full passes.
      const filled = this.fillBrowseDownloadPipeline('system', allowOutsideNightMode, true)
      refilled = true
      if (filled > 0) {
        this.log('info', activityMessage('autoDownloadQueued', { count: filled }), undefined, { source: 'system' })
      }
    }
    this.downloadQueue.start()
    const hasWork = this.downloadQueue
      .getItems()
      .some((i) => i.status === 'queued' || i.status === 'downloading')
    if (hasWork) {
      this.setStatus('downloading')
      this.maybeStartAutoDownloads()
    } else if (this.status !== 'scanning' && this.status !== 'checking') {
      this.setStatus('idle')
    }
    return refilled
  }

  private startEarlyAccessWatcher(): void {
    if (this.earlyAccessTimerId) clearInterval(this.earlyAccessTimerId)
    const peekMinutes = Math.max(getSettings().newestPeekIntervalMinutes || 15, 5)
    const intervalMs = peekMinutes * 60 * 1000
    // Full unlock sweep runs after startup peek (runContinuousCrawl). Here only a light
    // follow-up on the peek interval — avoids double fullSweep + preview storm on boot.
    this.earlyAccessTimerId = setInterval(() => {
      // Passed Early access dates are checked on every interval, with or
      // without autoRetryDeferred and while a crawl runs (background lane, at most one bounded pass).
      void this.runEarlyAccessCatchUp('timer')
      if (getSettings().autoRetryDeferred === true && !this.crawler.isRunning()) {
        void this.runIncompleteRecheckIfDue()
      }
    }, intervalMs)
  }

  /**
   * One bounded Early access catch-up pass (src/main/early-access-catch-up.ts), shared by the timer, startup,
   * the harvest idle point and the Early access page. Only the caller that starts a pass logs it; `tab` leaves the
   * log to the deferred:enrich handler. Never rejects.
   */
  async runEarlyAccessCatchUp(source: 'timer' | 'startup' | 'idle' | 'tab'): Promise<EarlyAccessCatchUpResult> {
    const announce = source === 'startup' || source === 'idle'
    const empty: EarlyAccessCatchUpResult = {
      due: 0, rotationDue: 0, checked: 0, unlocked: [], settled: { promoted: 0, waitingSlots: 0, needsRetry: 0 }, requeued: 0,
      notFound: 0, stopped: false
    }
    try {
      if (announce && !isEarlyAccessCatchUpRunning()) {
        const rows = inventory.getAllDeferredDownloads()
        const epoch = inventory.getEarlyAccessCatchUpEpochMs()
        const isBlocked = (row: { modelId: number; versionId: number }): boolean =>
          inventory.isModelDownloadBlocked(row.modelId) || inventory.isVersionBanned(row.versionId)
        // The slow rotation of rows without a usable date is part of the same pass.
        const batch = selectEarlyAccessCatchUp(rows, epoch, Date.now(), EA_CATCH_UP_BATCH, isBlocked).length +
          selectEarlyAccessRotation(rows, epoch, Date.now(), EA_ROTATION_BATCH, isBlocked).length
        if (batch > 0) {
          this.log('info', activityMessage('eaSweepChecking', { count: batch }), undefined, { source: 'system' })
        }
      }
      return await runEarlyAccessCatchUp({
        client: this.pool.primary(),
        getRows: () => inventory.getAllDeferredDownloads(),
        epochMs: () => inventory.getEarlyAccessCatchUpEpochMs(),
        isBlocked: (row) => inventory.isModelDownloadBlocked(row.modelId) || inventory.isVersionBanned(row.versionId),
        // Compare-and-set against the checked row; a newer download result or a removed row wins.
        persist: (item, checked) => {
          inventory.updateDeferredAccessCheck(item, checked)
        },
        confirmUnlocked: (versionId, checked) => inventory.confirmDeferredAccessUnlocked(versionId, checked),
        touch: (versionId, expected, at) => inventory.touchDeferredAccessCheck(versionId, expected, at),
        isAccessRefused: (versionId) => this.downloadQueue.isAccessRefused(versionId),
        onConfirmed: (versionId, checked) => {
          // The complete version response explicitly confirmed public access.
          this.clearBrowseVersionAccess(versionId)
          const preview = inventory.backfillDeferredPreviewForVersion(versionId) ?? checked.previewUrl
          if (preview) this.patchBrowseModelPreview(checked.modelId, versionId, preview)
        },
        disposeNotFound: (row) => this.downloadQueue.disposeDeferredNotFound(row),
        // Unlocked Harvest Checkpoints are counted as "need Retry", not as waiting for slots.
        settle: (versionIds) => this.downloadQueue.settleUnlockedDeferred(versionIds),
        requeue: () => this.downloadQueue.requeueDeferred(),
        afterPortion: ({ unlocked, requeued }) => {
          if (unlocked.length > 0) this.refreshBrowseGalleryUi()
          if (unlocked.length > 0 || requeued > 0) this.maybeStartAutoDownloads()
        }
      }, (result) => {
        if (source === 'tab') return
        if (result.unlocked.length > 0) {
          this.log('info', earlyAccessUnlockedLogMessage(result.unlocked.length, result.settled, AUTO_QUEUE_PIPELINE_CAP),
            undefined, { source: 'system' })
        }
        if (result.requeued > 0) {
          this.log('info', activityMessage('eaTopUp', { count: result.requeued }), undefined, { source: 'system' })
        }
        if (announce && result.checked > 0 && result.unlocked.length === 0 && result.requeued === 0) {
          this.log('info', activityMessage('eaSweepDone', { count: result.checked - result.notFound }), undefined, { source: 'system' })
        }
        if (result.stopped) {
          this.log('warn', activityMessage('eaCheckFailed', { error: result.error ?? '' }), undefined, { source: 'system' })
        }
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.log('warn', activityMessage('eaCheckFailed', { error: msg }), undefined, { source: 'system' })
      return empty
    }
  }

  private incompleteRecheckBusy = false

  private async runIncompleteRecheckIfDue(): Promise<void> {
    if (this.incompleteRecheckBusy) return
    if (inventory.getAllIncompleteModels().length === 0) return
    this.incompleteRecheckBusy = true
    try {
      const { checked, resolved } = await recheckIncompleteModels(this.pool, this.window)
      if (resolved > 0) {
        this.log('info', activityMessage('incompleteRestored', { resolved, checked }), undefined, { source: 'system' })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.log('warn', activityMessage('incompleteRecheckFailed', { error: msg }), undefined, { source: 'system' })
    } finally {
      this.incompleteRecheckBusy = false
    }
  }

  getIncompleteModels() {
    return inventory.getAllIncompleteModels()
  }

  async recheckIncompleteModels(force = false) {
    return recheckIncompleteModels(this.pool, this.window, { force })
  }

  notifyIncompleteList(): void {
    emitIncompleteList(this.window)
  }

  onSettingsChanged(): void {
    const settings = getSettings()
    const nightTurnedOff = this.wasNightMode && !settings.nightMode
    const nightTurnedOn = !this.wasNightMode && settings.nightMode
    const domainChanged = this.wasDomain !== settings.domain
    const autoDlNow = shouldCrawlAutoDownload()
    const autoDlChanged = this.wasCrawlAutoDownload !== autoDlNow

    const refilled = this.applyCrawlAutoDownloadPolicy()
    this.restartInterval()
    this.startEarlyAccessWatcher()
    if (domainChanged) {
      this.crawler.stop()
      this.bumpBrowseGalleryGeneration()
      this.clearCrawlBrowseAccum()
      this.crawler.resetPaginationHints()
      // Different Civitai domain → Browse catalog must be re-fetched (not a normal restart).
      invalidateAllCatalogBackfills()
      for (const rule of getWatchRules()) {
        inventory.clearBrowseRuleGallery(rule.id)
      }
      this.emitBrowseGalleryReset()
      this.cancelPendingFetchingStatus()
      this.emitCrawlProgress(null)
      this.log('info', activityMessage('domainChanged', { domain: settings.domain }), undefined, {
        source: 'system'
      })
    }
    if (settings.nightMode) {
      if (!this.validateNightModePrereqs()) {
        void this.stopContinuousCrawl()
        this.cancelPendingFetchingStatus()
        this.emitCrawlProgress(null)
        this.setStatus(
          this.downloadQueue.getItems().some((i) => i.status === 'downloading') ? 'downloading' : 'idle'
        )
      } else if (shouldRunContinuousCrawl()) {
        // Harvest on: restore Browse from cache + peek. Do NOT wipe catalogPass (that would
        // force Page 1…N again). Manual Scan is the explicit "re-fetch everything" path.
        if (nightTurnedOn) {
          this.crawler.stop()
          this.bumpBrowseGalleryGeneration()
          this.crawler.resetPaginationHints()
          this.clearCrawlBrowseAccum()
          this.emitBrowseGalleryReset()
          this.cancelPendingFetchingStatus()
          this.emitCrawlProgress(null)
          resetCatalogSessionForAppStart()
          const restored = this.seedBrowseGalleriesFromCache()
          if (restored > 0) {
            this.log('info', activityMessage('harvestRestored', { count: restored }), undefined, { source: 'crawl' })
          }
        }
        this.ensureContinuousCrawl()
        // Full scan only when Harvest turns on or domain changes — not on Pause toggle.
        if (nightTurnedOn || domainChanged) {
          void this.runScan()
        }
        // Resume already refilled from the same gallery above (same rules, night mode on); a second full pass would
        // find nothing new and hold the main thread for seconds.
        if (autoDlChanged && autoDlNow && !refilled) {
          const filled = this.fillBrowseDownloadPipeline()
          if (filled > 0) {
            this.log('info', activityMessage('nightSettingsQueued', { count: filled }), undefined, {
              source: 'system'
            })
          }
        }
      } else {
        void this.stopContinuousCrawl()
      }
    } else {
      void this.stopContinuousCrawl()
      if (nightTurnedOff) {
        // Keep already-loaded Browse cards so the user can Queue / Ban / group manually.
        // Bump generation + notify renderer (keepGallery) so late crawl pages are ignored.
        this.bumpBrowseGalleryGeneration()
        this.emitBrowseGalleryReset({ keepGallery: true })
        this.cancelPendingFetchingStatus()
        this.emitCrawlProgress(null)
      }
    }
    this.wasNightMode = settings.nightMode
    this.wasDomain = settings.domain
    this.wasCrawlAutoDownload = autoDlNow
  }

  /** Restart crawl when saved Browse rules change search criteria. */
  async onWatchRulesChanged(previous: WatchRule[], next: WatchRule[]): Promise<void> {
    const hadEnabledCheckpoint = previous.some(
      (r) => r.enabled && String(r.modelType).toUpperCase() === 'CHECKPOINT'
    )
    const hasEnabledCheckpoint = next.some(
      (r) => r.enabled && String(r.modelType).toUpperCase() === 'CHECKPOINT'
    )
    const purgedCkpt = this.downloadQueue.purgeAutoQueuedCheckpoints()
    if (purgedCkpt > 0) {
      this.log('info', activityMessage('checkpointAutoRemoved', { count: purgedCkpt }), undefined, { source: 'system' })
    }
    // Enabling a Checkpoint rule → Pause downloads so large files are not started by accident.
    if (hasEnabledCheckpoint && !hadEnabledCheckpoint) {
      const wasRunning = getSettings().crawlAutoDownload !== false
      saveSettings({ crawlAutoDownload: false })
      this.downloadQueue.pause()
      // The renderer says why downloads are paused (only when this switched them off).
      if (wasRunning) reportSettingsForced(['crawlAutoDownload'], 'checkpointRule')
      sendToRenderer(this.window, 'settings:changed', toPublicSettings(getSettings()))
      this.log('info', activityMessage('checkpointPaused'), undefined, { source: 'system' })
    }

    const purgedAwaiting = this.downloadQueue.purgeStaleAwaitingDeferred()
    if (purgedAwaiting > 0) {
      this.log('info', activityMessage('eaRowsRemoved', { count: purgedAwaiting }), undefined, { source: 'system' })
    }

    // Reconcile EA rows from Browse cache when rules change (rows are no longer purged from DB).
    const reconciled = this.downloadQueue.reconcileEarlyAccessFromBrowseCache()
    if (reconciled > 0) {
      this.log('info', activityMessage('eaRestored', { count: reconciled }), undefined, { source: 'system' })
    }

    if (!watchRulesCrawlChanged(previous, next)) return

    // Stop the old crawl before clearing UI — otherwise late pages / preview enrich
    // from the previous base model re-merge into the emptied gallery.
    await this.stopContinuousCrawl()

    const prevById = new Map(previous.map((r) => [r.id, r]))
    const nextIds = new Set(next.map((r) => r.id))
    for (const rule of next) {
      const prev = prevById.get(rule.id)
      if (!prev || watchRuleCrawlSignature(prev) !== watchRuleCrawlSignature(rule)) {
        this.invalidateBrowseRuleCrawl(rule.id)
        this.clearCrawlBrowseAccum(rule.id)
        for (const key of [...this.scanPageCounts.keys()]) {
          if (key.startsWith(`${rule.id}:`)) this.scanPageCounts.delete(key)
        }
      }
    }
    for (const prev of previous) {
      if (!nextIds.has(prev.id)) {
        this.invalidateBrowseRuleCrawl(prev.id)
        this.clearCrawlBrowseAccum(prev.id)
        for (const key of [...this.scanPageCounts.keys()]) {
          if (key.startsWith(`${prev.id}:`)) this.scanPageCounts.delete(key)
        }
      }
    }

    this.bumpBrowseGalleryGeneration()
    this.clearCrawlBrowseAccum()
    this.crawler.resetPaginationHints()
    this.emitBrowseGalleryReset()
    this.downloadQueue.purgeStaleAutoQueued()
    this.downloadQueue.purgeNonMatchingWatchRules()
    this.downloadQueue.purgeAutoQueuedCheckpoints()

    const enabledNext = next.filter((r) => r.enabled)
    if (!enabledNext.length) {
      this.cancelPendingFetchingStatus()
      this.emitCrawlProgress(null)
      this.setStatus('idle')
      if (getSettings().nightMode) {
        saveSettings({ nightMode: false })
        this.wasNightMode = false
        sendToRenderer(this.window, 'settings:changed', toPublicSettings(getSettings()))
        this.log('info', activityMessage('rulesOffHarvestOff'), undefined, {
          source: 'system'
        })
      } else {
        this.log('info', activityMessage('rulesOffCrawlIdle'), undefined, { source: 'system' })
      }
      return
    }

    const settings = getSettings()

    this.log('info', activityMessage('rulesChangedRestart'), undefined, {
      source: 'system'
    })

    await this.refreshBrowseAfterRuleChange()

    if (settings.nightMode && shouldRunContinuousCrawl()) {
      if (this.validateNightModePrereqs()) {
        this.ensureContinuousCrawl()
      }
    }
  }

  private validateNightModePrereqs(): boolean {
    const settings = getSettings()
    if (!outputFoldersConfigured()) {
      this.log('warn', activityMessage('setFoldersHarvest'))
      return false
    }
    const reach = checkConfiguredOutputFoldersReachable()
    if (!reach.ok) {
      this.log('error', activityMessage('reason', { text: reach.message }))
      return false
    }
    const enabled = getWatchRules().filter((r) => r.enabled)
    if (!enabled.length) {
      this.log('warn', activityMessage('nightNeedsRule'))
      return false
    }
    return true
  }

  private effectiveScanIntervalMinutes(): number {
    const settings = getSettings()
    // Honor Settings exactly. 0 = timer off. Enabling Night writes 60 as default when was Off.
    return settings.scanIntervalMinutes
  }

  private ruleSearchDomains(_rule: WatchRule): CivitaiDomain[] {
    return resolveSearchDomains(getSettings().domain)
  }

  restartInterval(): void {
    if (this.intervalId) clearInterval(this.intervalId)
    this.intervalId = null
    const settings = getSettings()
    const minutes = this.effectiveScanIntervalMinutes()
    if (minutes <= 0) {
      this.log('info', activityMessage('scheduledScanDisabled'), undefined, { source: 'scheduled' })
      return
    }
    const ms = Math.max(minutes, 5) * 60 * 1000
    const enabled = getWatchRules().filter((r) => r.enabled).length
    const domains = resolveSearchDomains(settings.domain).length
    this.log('info', activityMessage('scheduledScanTimer', { minutes, rules: enabled, domains }), undefined, { source: 'scheduled' })
    this.intervalId = setInterval(() => {
      this.nextIntervalScanAt = Date.now() + ms
      void this.runScan()
    }, ms)
    this.nextIntervalScanAt = Date.now() + ms
  }

  stop(): void {
    if (this.intervalId) clearInterval(this.intervalId)
    this.intervalId = null
    if (this.earlyAccessTimerId) clearInterval(this.earlyAccessTimerId)
    this.earlyAccessTimerId = null
    this.clearDeferredPipelineFill()
    if (this.libraryVersionScanTimer) {
      clearTimeout(this.libraryVersionScanTimer)
      this.libraryVersionScanTimer = null
    }
    if (this.activityEmitTimer) {
      clearTimeout(this.activityEmitTimer)
      this.activityEmitTimer = null
    }
    // Drop any leftover activity emits so a post-stop flush cannot resurrect the timer.
    this.pendingActivityEmits = []
    // No trailing Updates push after stop (it would read the library after it is closed).
    this.pendingVersionsSender.cancel()
    this.bootListsGate.dispose()
    void this.stopContinuousCrawl()
  }

  /** IPC app:bootListsLoaded: the renderer loaded its boot lists; Harvest may start. */
  markBootListsLoaded(): void {
    this.bootListsGate.open('renderer')
  }

  private pendingChangeHandler = (pending: PendingVersion[]): void => {
    this.pendingVersions = pending.filter((p) => !p.skipped)
    this.emitPendingVersions()
  }

  private crawlQueueOptions(
    requireTagMatch: boolean,
    _includeNewVersions: boolean,
    source: ActivitySource = 'scheduled'
  ) {
    return {
      // Pause only stops the download pump — Harvest may still fill the queue.
      queueEnabled: source === 'manual' ? true : shouldAutoQueue(),
      requireTagMatch,
      includeNewVersions: shouldAutoDownloadNewVersions(),
      markManual: source === 'manual',
      log: (level: ActivityEntry['level'], text: ActivityText, ruleId?: string) => this.log(level, text, ruleId, { source }),
      onFetchProgress: (payload: import('../shared/types').CrawlProgressPayload) => {
        if (payload.detailMsg && payload.detail?.trim()) {
          this.emitFetchDetail({ detail: payload.detail.trim(), detailMsg: payload.detailMsg }, {
            phase: payload.phase,
            tagFetchStep: payload.tagFetchStep,
            tagFetchTotal: payload.tagFetchTotal,
            fetchTagLabel: payload.fetchTagLabel,
            fetchLoaded: payload.fetchLoaded,
            fetchMatched: payload.fetchMatched,
            fetchSkipped: payload.fetchSkipped,
            fetchDuplicates: payload.fetchDuplicates,
            fetchPurpose: payload.fetchPurpose,
            ruleId: payload.ruleId,
            ruleName: payload.ruleName,
            domain: payload.domain,
            pageNumber: payload.pageNumber
          })
          return
        }
        this.emitCrawlProgress(payload)
      }
    }
  }

  private async browseEnumsForUi(): Promise<WatchRuleTestResult['enums']> {
    if (this.browseEnums) return this.browseEnums
    const e = await this.pool.primary().getEnums()
    this.browseEnums = {
      modelTypes: e.ModelType,
      baseModels: e.BaseModel,
      sortOptions: ['Newest', 'Most Downloaded', 'Highest Rated']
    }
    return this.browseEnums
  }

  private browseEnumsOrFallback(): WatchRuleTestResult['enums'] {
    return (
      this.browseEnums ?? {
        modelTypes: [],
        baseModels: [],
        sortOptions: ['Newest', 'Most Downloaded', 'Highest Rated']
      }
    )
  }

  /**
   * Browse progress-bar categories.
   * Pass `models` when already materialized; otherwise walk accum in place (no preview SQL).
   */
  private browseGalleryStats(
    models?: WatchRuleTestModel[],
    ruleId?: string
  ): import('../shared/types').BrowseGalleryStats {
    // Cheap path during live harvest: reuse stats for a few seconds while length is unchanged.
    if (!models) {
      const len = this.crawlBrowseGalleryLength(ruleId)
      const key = `${ruleId ?? '*'}:${len}`
      const hit = this.browseGalleryStatsCache
      if (hit && hit.key === key && Date.now() - hit.at < 4_000) {
        return hit.stats
      }
    }

    const settings = getSettings()
    const paused = settings.hiddenTags ?? []
    const banned = settings.bannedTags ?? []
    const policyOpts = getTagPolicyOptions()
    const sets = this.getBrowseStatsSets()
    // Download failures can change during this crawl; do not retain them in the
    // 45-second tag/ownership cache. This is one ID query per stats calculation.
    const unavailable = inventory.getUnavailableBrowseIds()
    let owned = 0
    let excluded = 0
    let skipTag = 0
    let awaiting = 0
    let awaitingConfirm = 0
    let missing = 0
    let total = 0

    const visit = (m: WatchRuleTestModel): void => {
      if (unavailable.modelIds.has(m.id) || unavailable.versionIds.has(m.versionId)) return
      total++
      const isBanned =
        m.isBanned === true ||
        sets.bannedIds.has(m.id) ||
        (m.versionId > 0 && sets.bannedVersions.has(m.versionId))
      if (m.inInventory) {
        owned++
        return
      }
      if (isBanned) {
        excluded++
        return
      }
      if (!sets.tagSkipAllow.has(m.id) && modelHasPolicyTag(m.tags ?? [], paused, banned, policyOpts)) {
        skipTag++
        return
      }
      if (m.isEarlyAccess || m.isAwaitingAccess) {
        awaiting++
        return
      }
      if (sets.ownedModelIds.has(m.id)) {
        if (m.versionId > 0 && sets.skippedPending.has(m.versionId)) {
          return
        }
        awaitingConfirm++
        return
      }
      missing++
    }

    if (models) {
      for (const m of models) visit(m)
    } else {
      for (const m of this.iterateCrawlBrowseModels(ruleId)) visit(m)
    }

    const stats = {
      owned,
      excluded,
      skipTag,
      awaiting,
      awaitingConfirm,
      missing,
      total
    }
    if (!models) {
      this.browseGalleryStatsCache = {
        key: `${ruleId ?? '*'}:${total}`,
        at: Date.now(),
        stats
      }
    }
    return stats
  }

  private async emitCrawlPage(
    rule: WatchRule,
    pageNumber: number,
    page: RulePageQueueResult,
    source: 'night' | 'queue',
    client: CivitaiClient,
    catalogComplete = false,
    hasMorePages?: boolean
  ): Promise<void> {
    const pageGeneration = this.browseGalleryGeneration
    if (!this.isWatchRuleStillEnabled(rule.id)) return

    // If a newer Civitai fetch already started, do not overwrite its status.
    const gateSeq = this.crawlStatusSeq

    // Yield so the crawler can start Page N+1 / sleep without waiting for this sync merge.
    await new Promise<void>((resolve) => setImmediate(resolve))
    if (!this.isWatchRuleStillEnabled(rule.id)) return
    // Do not abort gallery/DB work just because Page N+1 fetch status already started
    // (gateSeq is only for status-bar emits below).

    // Start downloads first. Do not put "Saving…" on the status bar — that looked like a
    // fetch stall. Local SQLite cache is silent background work for the next app launch.
    if (page.queued > 0 && shouldCrawlAutoDownload()) {
      this.maybeStartAutoDownloads()
    }

    void this.browseEnumsForUi().catch(() => {})
    const filter = rule.contentFilter ?? getSettings().contentFilter
    const morePages =
      hasMorePages ?? (catalogComplete ? false : Boolean(page.nextCursor))

    // sampleModels are already filtered in queueModelsFromPage — do not re-filter them away
    let pageModels: WatchRuleTestModel[] = []
    if (page.sampleModels.length > 0) {
      pageModels = page.sampleModels
    } else if (page.rawModels.length > 0) {
      pageModels = buildSampleModels(page.rawModels, client, filter)
    }
    if (pageModels.length > 0) {
      pageModels = mergeCachedBrowseCards(pageModels)
    }
    // Incomplete registrations happen inside buildSampleModels — refresh Incomplete tab badge.
    if (inventory.getAllIncompleteModels().length > 0) {
      emitIncompleteList(this.window)
    }

    const pageHasApiData =
      page.sampleModels.length > 0 ||
      page.rawModels.length > 0 ||
      (page.apiReturnCount ?? 0) > 0 ||
      page.pageModels > 0

    // Merge into gallery BEFORE preview enrich so status "N in gallery" matches cards immediately.
    let added = 0
    if (
      pageModels.length > 0 &&
      this.isBrowseGalleryGenerationCurrent(pageGeneration) &&
      this.isWatchRuleStillEnabled(rule.id)
    ) {
      const bucket = this.crawlBrowseRuleBucket(rule.id)
      const order = this.crawlBrowseRuleOrder(rule.id)
      for (const m of pageModels) {
        const key = this.crawlModelKey(m)
        const prev = bucket.get(key)
        const mergedModel = prev ? preferBrowseModel(prev, m) : m
        if (!prev) {
          added++
          order.push(key)
        }
        bucket.set(key, mergedModel)
      }
      this.browseGalleryStatsCache = null
    } else if (pageModels.length > 0) {
      return
    } else if (pageHasApiData) {
      const fromApi = page.apiReturnCount ?? page.pageModels ?? page.rawModels.length
      if (fromApi > 0) {
        this.log(
        'warn',
        activityMessage('browsePageNoMatch', { page: pageNumber, count: fromApi }),
        rule.id,
        { source: source === 'night' ? 'crawl' : 'manual' }
      )
      }
    }

    const emitGalleryPage = (
      cards: WatchRuleTestModel[],
      pageModelsAdded: number,
      galleryMode: 'delta' | 'full' = 'delta'
    ): void => {
      if (!this.isBrowseGalleryGenerationCurrent(pageGeneration)) return
      if (!this.isWatchRuleStillEnabled(rule.id)) return
      const quiet = source === 'night' && getSettings().updateBrowseOnCrawl === false

      // Quiet harvest: counts only — walk accum in place (no array clone / preview SQL).
      if (quiet) {
        const galleryStats = this.browseGalleryStats()
        const galleryTotal = galleryStats.total
        const emptyResult = this.buildBrowseResult(
          [],
          {
            pageSize: page.pageModels,
            currentPage: pageNumber,
            nextCursor: page.nextCursor ?? null,
            totalItems: galleryTotal
          },
          this.browseEnumsOrFallback()
        )
        emptyResult.crawlSource = source
        emptyResult.tagsInResults = []
        this.emit('crawl:page', {
          ruleId: rule.id,
          ruleName: rule.name,
          pageNumber,
          pageModelsAdded,
          pageModelsOnPage: pageModels.length,
          galleryTotal,
          galleryStats,
          catalogComplete,
          hasMorePages: morePages,
          pageQueued: page.queued,
          pageFound: page.newModels + page.newVersions,
          galleryMode: 'full',
          galleryGeneration: pageGeneration,
          result: emptyResult
        })
        return
      }

      // Live delta: never materialize the full gallery (preferred-preview SQL × N) just for
      // the status bar — length + in-place stats walk is enough; renderer merges cards.
      const galleryStats = this.browseGalleryStats()
      const galleryTotal = galleryStats.total

      if (cards.length === 0 && galleryTotal === 0) {
        if (!pageHasApiData) return
        const emptyResult = this.buildBrowseResult(
          [],
          {
            pageSize: page.pageModels,
            currentPage: pageNumber,
            nextCursor: page.nextCursor ?? null,
            totalItems: 0
          },
          this.browseEnumsOrFallback()
        )
        emptyResult.crawlSource = source
        emptyResult.tagsInResults = []
        this.emit('crawl:page', {
          ruleId: rule.id,
          ruleName: rule.name,
          pageNumber,
          pageModelsAdded: 0,
          pageModelsOnPage: pageModels.length,
          galleryTotal: 0,
          galleryStats,
          catalogComplete,
          hasMorePages: morePages,
          pageQueued: page.queued,
          pageFound: page.newModels + page.newVersions,
          // This rule has no matches; it is not an empty snapshot of all other rules.
          galleryMode: 'delta',
          galleryGeneration: pageGeneration,
          result: emptyResult
        })
        return
      }

      const result = this.buildBrowseResult(
        cards,
        {
          pageSize: page.pageModels || cards.length,
          currentPage: pageNumber,
          nextCursor: page.nextCursor ?? null,
          totalItems: galleryTotal
        },
        this.browseEnumsOrFallback()
      )
      result.crawlSource = source
      // Page-local tags only — renderer incrementally merges into the sidebar tally.
      result.tagsInResults = aggregateResultTags(cards)

      const payload: CrawlPagePayload = {
        ruleId: rule.id,
        ruleName: rule.name,
        pageNumber,
        pageModelsAdded,
        pageModelsOnPage: pageModels.length,
        galleryTotal,
        galleryStats,
        catalogComplete,
        hasMorePages: morePages,
        pageQueued: page.queued,
        pageFound: page.newModels + page.newVersions,
        galleryMode,
        galleryGeneration: pageGeneration,
        result
      }
      this.emit('crawl:page', payload)
    }

    // Live Browse: send only this page's cards; renderer merges. Snapshots use galleryMode full.
    emitGalleryPage(pageModels.length > 0 ? pageModels : [], added, 'delta')

    // --- Downloads first ---------------------------------------------------------
    // Model was already queued in queueModelsFromPage. Start the pump NOW.
    // Do not wait for SQLite upsert / CDN preview disk-cache (that used to sit on
    // "Saving Browse cards…" for ~30s while the queue looked stuck).
    if (page.queued > 0 || shouldCrawlAutoDownload()) {
      this.maybeStartAutoDownloads()
    }

    // Library-owned versions already have on-disk preview + .json + model file from download.
    // Harvest must not re-write Browse cache or re-hit CDN for them.
    // Already-cached Browse cards (not owned) keep their SQLite row — no per-peek refresh
    // (optional "update model info" later; direction is always Civitai → us).
    const alreadyCached = inventory.getBrowseCardCache(
      pageModels.map((m) => m.versionId).filter((id) => id > 0)
    )
    const browseNewCards = pageModels.filter((m) => {
      if (!m.versionId || m.versionId <= 0) return false
      if (inventory.hasVersion(m.versionId)) return false
      if (alreadyCached.has(m.versionId)) return false
      return true
    })
    // Rule membership only for not-owned (Browse candidates). Owned stay Library-only here.
    const browseMembers = pageModels.filter(
      (m) => m.versionId > 0 && !inventory.hasVersion(m.versionId)
    )

    if (browseNewCards.length > 0 || browseMembers.length > 0) {
      try {
        if (browseNewCards.length > 0) {
          const clearedMissing = upsertBrowseCardsForRule(rule.id, browseNewCards)
          if (clearedMissing > 0) emitMissingList(this.window)
        }
        // Already-cached (not owned) still join this rule's gallery index — no card JSON rewrite.
        const memberOnly = browseMembers.filter((m) => alreadyCached.has(m.versionId))
        if (memberOnly.length > 0) {
          inventory.appendBrowseRuleGalleryMembers(
            rule.id,
            memberOnly.map((c) => c.versionId)
          )
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        this.log('warn', activityMessage('browseCacheUpsertFailed', { page: pageNumber, error: msg }), rule.id, {
          source: 'crawl'
        })
      }
    }

    // Do NOT warm CDN → disk during Harvest. That raced with GET /models, filled Activity
    // with preview fetch-failed retries, and is unrelated to Library sidecar previews.
    // Browse UI loads thumbnails on demand; optional warm can live under Settings later.

    // Light queue reconcile for THIS page only — never crawlBrowseModels(entire gallery).
    // (That full-gallery path was the ~30s hang after peek with catalogComplete=true.)
    if (pageModels.length > 0) {
      const freshPageModels = pageModels.map((m) => ({
        ...m,
        inInventory: inventory.hasVersion(m.versionId)
      }))
      const allowOutsideNightMode = !getSettings().nightMode
      this.reconcileBrowseDownloadQueue({
        models: freshPageModels,
        ruleId: rule.id,
        source: source === 'night' ? 'crawl' : 'manual',
        allowOutsideNightMode
      })
    }
    if (shouldCrawlAutoDownload()) {
      this.maybeStartAutoDownloads()
    }

    if (added === 0) {
      this.crawlZeroAddStreak++
    } else {
      this.crawlZeroAddStreak = 0
    }

    if (added > 0 || pageNumber <= 3 || this.crawlZeroAddStreak >= 2) {
      const sameAsBefore = added === 0 && this.crawlZeroAddStreak >= 2
      const galleryLen = this.crawlBrowseGalleryLength(rule.id)
      this.log(
        'info',
        activityMessage(sameAsBefore ? 'browsePageSame' : 'browsePage', {
          page: pageNumber,
          onPage: pageModels.length,
          added,
          total: galleryLen,
          domain: domainLabel(client.getDomain())
        }),
        rule.id,
        { source: 'crawl' }
      )
    }

    if (catalogComplete && gateSeq === this.crawlStatusSeq) {
      this.emitCrawlProgress({
        ruleId: rule.id,
        ruleName: rule.name,
        phase: 'catalog-complete',
        pageNumber,
        galleryTotal: this.crawlBrowseGalleryLength(),
        hasMorePages: false,
        catalogComplete: true,
        pageModelsOnPage: pageModels.length,
        domain: client.getDomain(),
        ...crawlDetail('catalogDone'),
        gateSeq
      })
    }
    // Otherwise leave status alone — Page N+1 "Civitai API…" must stay visible.
  }

  private crawlPageHandler =
    (source: 'night' | 'queue') =>
    (info: {
      rule: WatchRule
      pageNumber: number
      page: RulePageQueueResult
      client: CivitaiClient
      catalogComplete?: boolean
    }): void | Promise<void> => {
      const domain = info.client.getDomain()
      const thisDomainEnded = Boolean(info.catalogComplete)
      // Pass not incremented yet when this fires — treat this domain as done if the page ended.
      const otherDomainsPending = this.ruleSearchDomains(info.rule).some(
        (d) => d !== domain && !isCatalogBackfillDone(info.rule.id, d)
      )
      const ruleFullyDone = thisDomainEnded && !otherDomainsPending
      const hasMorePages = Boolean(info.page.nextCursor) || otherDomainsPending
      // Defer to next macrotask so Harvest can start Page N+1 immediately.
      // emitCrawlPage is mostly sync until first await — running it inline blocked the
      // event loop and made the bar flash "Saving…" between every Civitai page.
      setImmediate(() => {
        void this.emitCrawlPage(
          info.rule,
          info.pageNumber,
          info.page,
          source,
          info.client,
          ruleFullyDone,
          hasMorePages
        ).catch((err) => {
          const msg = err instanceof Error ? err.message : String(err)
          this.log('error', activityMessage('browseGalleryFailed', { error: msg }), info.rule.id, {
            source: 'crawl'
          })
        })
      })
    }

  private crawlRuleOptions(
    requireTagMatch: boolean,
    includeNewVersions: boolean,
    source: 'night' | 'queue',
    extra: Partial<CrawlRuleOptions> = {}
  ): CrawlRuleOptions {
    const logSource: ActivitySource = source === 'night' ? 'crawl' : 'manual'
    const settings = getSettings()
    return {
      queue: this.crawlQueueOptions(requireTagMatch, includeNewVersions, logSource),
      continuous: settings.backfillCatalog,
      pendingVersions: this.pendingVersions,
      onPendingChange: this.pendingChangeHandler,
      onDownloadsStarted: () => this.setStatus('downloading'),
      onCrawlPage: this.crawlPageHandler(source),
      onCrawlFetchStart: ({ rule, pageNumber, domain, purpose }) => {
        const domains = this.ruleSearchDomains(rule)
        const ruleLabel =
          domains.length > 1 ? `${rule.name} · ${domainLabel(domain)}` : rule.name
        this.scheduleFetchingStatus({
          ruleId: rule.id,
          ruleName: ruleLabel,
          pageNumber,
          domain,
          purpose: purpose ?? 'catalog'
        })
      },
      onCrawlWaiting: ({ rule, waitMs, domain }) => {
        this.cancelPendingFetchingStatus()
        const domains = this.ruleSearchDomains(rule)
        const catalogDone = domains.every((d) => isCatalogBackfillDone(rule.id, d))
        const ruleLabel =
          domains.length > 1 ? `${rule.name} · ${domainLabel(domain)}` : rule.name
        // Progress only — re-sending the full gallery snapshot on every wait froze the UI.
        this.emitCrawlProgress({
          ruleId: rule.id,
          ruleName: ruleLabel,
          phase: 'waiting',
          waitMs,
          waitUntil: Date.now() + waitMs,
          domain,
          catalogComplete: catalogDone,
          hasMorePages: !catalogDone,
          galleryTotal: this.crawlBrowseGalleryLength()
        })
      },
      onCrawlFetchDone: ({ rule, pageNumber, page, errors, catalogComplete, domain }) => {
        this.cancelPendingFetchingStatus()
        const galleryTotal = this.crawlBrowseGalleryLength(rule.id)
        const fromApi = page.apiReturnCount ?? page.pageModels
        if (errors.length) {
          this.log('warn', activityMessage('pageFetchIssues', { errors: errors.join('; ') }), rule.id, { source: logSource })
        } else if (page.pageModels === 0 && !page.nextCursor) {
          if (fromApi > 0) {
            this.log('warn', activityMessage('catalogZeroMatch', { count: fromApi }), rule.id, { source: logSource })
          } else {
            this.log('info', activityMessage('catalogPageEmpty'), rule.id, { source: logSource })
          }
        } else if (catalogComplete) {
          this.log(
        'info',
        activityMessage('catalogCompleteRule', { rule: rule.name, domain: domainLabel(domain), pages: pageNumber, total: galleryTotal }),
        rule.id,
        { source: logSource }
      )
        }
        const hasMorePages = Boolean(page.nextCursor)
        const domains = this.ruleSearchDomains(rule)
        const otherDomainsPending = domains.some(
          (d) => d !== domain && !isCatalogBackfillDone(rule.id, d)
        )
        // Don't flash "Catalog complete" when another domain for the same rule still needs backfill.
        const ruleFullyDone = catalogComplete && !otherDomainsPending
        const multiDomain = domains.length > 1
        const ruleLabel = multiDomain ? `${rule.name} · ${domainLabel(domain)}` : rule.name
        // Start downloads here — do not wait for deferred Browse UI/DB work.
        if (page.queued > 0) {
          this.maybeStartAutoDownloads()
        }
        let fields: import('../shared/crawl-detail').CrawlDetailFields = {}
        if (page.queued > 0) {
          fields = crawlDetail('downloadStarting')
        } else if (ruleFullyDone) {
          fields = crawlDetail('catalogDone')
        } else if (hasMorePages || otherDomainsPending) {
          fields = crawlDetail(
            otherDomainsPending && !hasMorePages ? 'nextOtherDomain' : 'nextCatalogContinues'
          )
        }
        this.emitCrawlProgress({
          ruleId: rule.id,
          ruleName: ruleLabel,
          phase: hasMorePages || otherDomainsPending ? 'page-done' : 'catalog-complete',
          pageNumber,
          hasMorePages: hasMorePages || otherDomainsPending,
          catalogComplete: ruleFullyDone,
          pageModelsOnPage: page.pageModels,
          apiModelsOnPage: fromApi,
          pageQueued: page.queued,
          pageFound: page.newModels + page.newVersions,
          domain,
          ...fields
        })
      },
      onCatalogPassComplete: (rule, domain) => {
        this.scanPageCounts.delete(`${rule.id}:${domain}`)
      },
      ...extra
    }
  }

  ensureContinuousCrawl(): void {
    // Other callers (settings change, scan end) wait too; the gate starts Harvest when it opens.
    if (this.bootListsGate.blocking()) return
    if (!shouldRunContinuousCrawl()) return
    if (this.continuousCrawlPromise) return

    // Fresh abort controller for this crawl — stopContinuousCrawl calls .abort() to break
    // any blocking `waitUntilIdle` poll promptly.
    this.continuousCrawlAbort = new AbortController()
    this.continuousCrawlPromise = this.runContinuousCrawl().finally(() => {
      this.continuousCrawlPromise = null
      this.continuousCrawlAbort = null
      // Yield before restart — avoids a tight loop when crawl exits immediately (e.g. no rules).
      if (
        shouldRunContinuousCrawl() &&
        !this.continuousCrawlStopRequested &&
        !this.crawler.isRunning()
      ) {
        setTimeout(() => this.ensureContinuousCrawl(), 1500)
      }
    })
  }

  async stopContinuousCrawl(): Promise<void> {
    this.continuousCrawlStopRequested = true
    // Abort any blocking waits (e.g. download-queue idle poll) so the crawl promise exits promptly
    // instead of completing the 500ms × 6h wait loop after the user already stopped Harvest.
    this.continuousCrawlAbort?.abort()
    this.continuousCrawlAbort = null
    this.crawler.stop()
    if (this.continuousCrawlPromise) {
      await this.continuousCrawlPromise.catch(() => {})
      this.continuousCrawlPromise = null
    }
    this.continuousCrawlStopRequested = false
  }

  /** Sleep that exits early when continuous crawl is being stopped (rule change, etc.). */
  private async interruptibleSleep(ms: number): Promise<void> {
    // Long peek waits used to wake every 400ms for 15+ minutes — pointless event-loop churn.
    const step = ms > 30_000 ? 5_000 : ms > 5_000 ? 1_000 : 400
    let left = ms
    while (left > 0 && !this.continuousCrawlStopRequested) {
      await sleep(Math.min(step, left))
      left -= step
    }
  }

  /** Fetch first API page for each enabled rule — repopulate Browse gallery after rule edits. */
  private async refreshBrowseAfterRuleChange(): Promise<void> {
    const rules = getWatchRules().filter((r) => r.enabled)
    if (!rules.length) {
      this.setStatus('idle')
      return
    }
    this.scanning = true
    this.setStatus('scanning')
    try {
      for (const rule of rules) {
        for (const domain of this.ruleSearchDomains(rule)) {
          await this.scanRule(rule, domain)
        }
      }
    } finally {
      this.scanning = false
      if (
        !shouldRunContinuousCrawl() &&
        !this.crawler.isRunning() &&
        !this.downloadQueue.isBusy()
      ) {
        this.setStatus('idle')
      }
    }
  }

  private async runContinuousCrawl(): Promise<void> {
    if (!this.validateNightModePrereqs()) return

    const settings = getSettings()
    const modeLabel = activityPart(settings.nightDownloadAll ? 'nightModeDownloadAll' : 'nightModeBackfill')
    this.harvestPeekIdle = false
    this.log('info', activityMessage('nightCrawlStarted', { mode: modeLabel }), undefined, {
      source: 'crawl'
    })
    this.setStatus('scanning')

    try {
      // Browse UI from SQLite first (when a prior catalog walk finished). Not Library.
      const restored = this.seedBrowseGalleriesFromCache()
      if (restored > 0) {
        this.log('info', activityMessage('browseRestoredSkip', { count: restored }), undefined, { source: 'crawl' })
      }

      // Always peek newest page(s) for *new* models (delta). Full catalog only if not done.
      {
        const bootRules = getWatchRules().filter((r) => r.enabled)
        const requireTagMatch = crawlRequireTagMatch()
        if (
          bootRules.length > 0 &&
          shouldRunContinuousCrawl() &&
          !this.continuousCrawlStopRequested
        ) {
          await this.runRuleNewestPeeks(bootRules, requireTagMatch, {
            mode: 'startup',
            respectCooldown: false,
            // Peek even when catalog is already done — that is the "new models" path.
            requireCatalogDone: false
          })
        }
        // Unlock EA in the background — awaiting this before Page 1 blocked catalog for a long time.
        // Passed dates are checked with or without autoRetryDeferred.
        void this.runEarlyAccessCatchUp('startup')
      }

      while (shouldRunContinuousCrawl() && !this.continuousCrawlStopRequested) {
        this.maybeFillDownloadQueue()

        const rules = getWatchRules().filter((r) => r.enabled)
        if (!rules.length) {
          this.log('warn', activityMessage('nightNoRules'))
          break
        }

        const requireTagMatch = crawlRequireTagMatch()

        for (const rule of rules) {
          if (!shouldRunContinuousCrawl() || this.continuousCrawlStopRequested) return
          if (rule.modelId && rule.modelId > 0) continue
          for (const domain of this.ruleSearchDomains(rule)) {
            if (!shouldRunContinuousCrawl() || this.continuousCrawlStopRequested) return
            // Already finished one full catalog — peek-only handles page 1 on interval.
            if (getSettings().backfillCatalog && isCatalogBackfillDone(rule.id, domain)) continue
            this.harvestPeekIdle = false
            const domains = this.ruleSearchDomains(rule)
            if (domains.length > 1) {
              this.log('info', activityMessage('catalogWalk', { rule: rule.name, domain: domainLabel(domain) }), rule.id, { source: 'crawl' })
            }
            const client = this.pool.forDomain(domain)
            try {
              await this.crawler.crawlRule(
                client,
                this.downloadQueue,
                rule,
                this.crawlRuleOptions(requireTagMatch, true, 'night'),
                this.ruleQueueLog('crawl')
              )
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err)
              if (msg !== 'Crawl already in progress') {
                this.log('error', activityMessage('crawlError', { rule: rule.name, domain: domainLabel(domain), error: msg }), rule.id)
              }
              return
            }
          }
        }

        if (!shouldRunContinuousCrawl()) return

        const peekIntervalMs = Math.max(getSettings().newestPeekIntervalMinutes, 5) * 60 * 1000
        const allCatalogsDone = rules.every((rule) => {
          if (rule.modelId && rule.modelId > 0) return true
          return this.ruleSearchDomains(rule).every((domain) =>
            isCatalogBackfillDone(rule.id, domain)
          )
        })

        if (allCatalogsDone) {
          const pipeline = this.downloadQueue
            .getItems()
            .filter((i) => i.status === 'queued' || i.status === 'downloading').length
          if (pipeline === 0) {
            const filled = this.fillBrowseDownloadPipeline('crawl')
            if (filled > 0) {
              startDownloadsIfQueued(this.downloadQueue, filled, () => this.setStatus('downloading'))
            }
          }
          await this.runPeekOnlyMaintenance(rules, requireTagMatch)
          // Catalogs finished — peek wait is idle enough for a due library version poll.
          this.harvestPeekIdle = true
          this.scheduleBackgroundLibraryVersionScan(2_000)
          // The idle point checks passed Early access dates too, with or
          // without autoRetryDeferred (the timer skips nothing for a running crawl either).
          await this.runEarlyAccessCatchUp('idle')
          if (getSettings().autoRetryDeferred === true) {
            const pipelineBusy = this.downloadQueue
              .getItems()
              .some((i) => i.status === 'queued' || i.status === 'downloading')
            if (pipelineBusy) {
              // Pass the continuous-crawl abort signal — stopContinuousCrawl breaks this wait
              // right away instead of leaving a 500ms poll running up to 6h after the user
              // stopped Harvest.
              await this.downloadQueue
                .waitUntilIdle(500, 6 * 60 * 60 * 1000, this.continuousCrawlAbort?.signal)
                .catch(() => {})
            }
          }
          this.log('info', activityMessage('catalogsComplete'), undefined, {
            source: 'crawl'
          })
          // One waiting payload with every peekable rule — status bar must not show only the last emit.
          const peekRules = rules.filter((r) => !(r.modelId && r.modelId > 0))
          const peekRuleNames = (peekRules.length ? peekRules : rules).map((r) => r.name)
          const focus = peekRules[0] ?? rules[0]
          this.emitCrawlProgress({
            ruleId: focus.id,
            ruleName: focus.name,
            ruleNames: peekRuleNames,
            phase: 'waiting',
            waitMs: peekIntervalMs,
            waitUntil: Date.now() + peekIntervalMs,
            galleryTotal: this.crawlBrowseGalleryLength(),
            catalogComplete: true,
            hasMorePages: false
          })
          await this.interruptibleSleep(peekIntervalMs)
          continue
        }

        // Still have incomplete rule/domain catalogs — continue backfill without treating it as a full restart.
        if (getSettings().autoRetryDeferred === true) {
          const requeued = this.downloadQueue.requeueDeferred()
          if (requeued > 0) {
            this.log('info', activityMessage('requeuedInterrupted', { count: requeued }))
            this.maybeStartAutoDownloads()
          }
        }

        this.log('info', activityMessage('continuingBackfill'), undefined, {
          source: 'crawl'
        })
        await this.interruptibleSleep(2_000)
      }
    } finally {
      this.harvestPeekIdle = false
      if (!this.crawler.isRunning() && !this.downloadQueue.isBusy()) {
        this.setStatus('idle')
      }
    }
  }

  /** After backfill done: only check page 1 for new models per peek interval. */
  private async runPeekOnlyMaintenance(rules: WatchRule[], requireTagMatch: boolean): Promise<void> {
    await this.runRuleNewestPeeks(rules, requireTagMatch, {
      mode: 'maintenance',
      respectCooldown: true,
      requireCatalogDone: true
    })
  }

  /**
   * Page-1 (Newest) check for enabled Browse rules.
   * - startup: every rule before catalog walk (no cooldown) so multi-rule harvests see new models first
   * - maintenance: catalog-done rules only, respects peek interval
   */
  private async runRuleNewestPeeks(
    rules: WatchRule[],
    requireTagMatch: boolean,
    opts: {
      mode: 'startup' | 'maintenance'
      respectCooldown: boolean
      requireCatalogDone: boolean
    }
  ): Promise<void> {
    if (!this.downloadQueue.isBusy()) {
      const filled = this.fillBrowseDownloadPipeline('crawl')
      if (filled > 0) {
        startDownloadsIfQueued(this.downloadQueue, filled, () => this.setStatus('downloading'))
      }
    }

    const peekRules = rules.filter((r) => !(r.modelId && r.modelId > 0))
    if (!peekRules.length) return
    const peekRuleNames = peekRules.map((r) => r.name)

    if (opts.mode === 'startup') {
      this.log('info', activityMessage('startupPeek', { count: peekRules.length }), undefined, { source: 'crawl' })
    }

    for (const rule of peekRules) {
      if (!shouldRunContinuousCrawl() || this.continuousCrawlStopRequested) return
      for (const domain of this.ruleSearchDomains(rule)) {
        if (!shouldRunContinuousCrawl() || this.continuousCrawlStopRequested) return
        if (opts.requireCatalogDone && !isCatalogBackfillDone(rule.id, domain)) continue

        const galleryEmpty = this.crawlBrowseGalleryLength(rule.id) === 0
        if (opts.respectCooldown) {
          const waitMs = msUntilNewestPeekAllowed(
            rule.id,
            getSettings().newestPeekIntervalMinutes,
            domain
          )
          // Always seed Browse gallery after restart (accum is in-memory and cleared on start).
          if (waitMs > 0 && !galleryEmpty) continue
        }

        const client = this.pool.forDomain(domain)
        const queueOpts = {
          ...this.crawlQueueOptions(requireTagMatch, true, 'crawl'),
          pageNumber: 1
        }
        const domains = this.ruleSearchDomains(rule)
        const ruleLabel =
          domains.length > 1 ? `${rule.name} · ${domainLabel(domain)}` : rule.name
        try {
          this.scheduleFetchingStatus({
            ruleId: rule.id,
            ruleName: ruleLabel,
            ruleNames: peekRuleNames,
            pageNumber: 1,
            domain,
            purpose: 'peek',
            detail: crawlDetail(opts.mode === 'startup' ? 'startupPeek' : 'peekSearching')
          })
          const { combined } = await runDualRulePageCheck(
            client,
            this.downloadQueue,
            rule,
            queueOpts,
            undefined,
            this.pendingVersions,
            this.pendingChangeHandler,
            {
              skipBackfill: true,
              respectPeekCooldown: opts.respectCooldown && !galleryEmpty
            }
          )
          this.cancelPendingFetchingStatus()
          // As with cursor pages, local gallery/cache work must not delay the
          // next rule's API request. emitCrawlPage guards generation/status races.
          void this.emitCrawlPage(rule, 1, combined, 'night', client, false).catch((err) => {
            this.log('warn', activityMessage('browseUpdateFailed', { error: err instanceof Error ? err.message : String(err) }),
              rule.id, { source: 'crawl' })
          })
          if (combined.queued > 0) {
            this.log(
            'info',
            activityMessage(opts.mode === 'startup' ? 'startupPeekQueued' : 'peekQueued', { count: combined.queued, rule: rule.name }),
            rule.id,
            { source: 'crawl' }
          )
            startDownloadsIfQueued(this.downloadQueue, combined.queued, () =>
              this.setStatus('downloading')
            )
          }
        } catch (err) {
          this.cancelPendingFetchingStatus()
          const msg = err instanceof Error ? err.message : String(err)
          this.log(
          'warn',
          activityMessage(opts.mode === 'startup' ? 'startupPeekFailed' : 'peekFailed', {
            rule: rule.name,
            domain: domainLabel(domain),
            error: msg
          }),
          rule.id,
          { source: 'crawl' }
        )
        }
      }
    }

    if (opts.mode === 'startup') {
      this.log('info', activityMessage('startupPeekDone'), undefined, { source: 'crawl' })
    }
  }

  async queueAllForRule(rule: WatchRule): Promise<RuleQueueAllResult> {
    const wasContinuous = shouldRunContinuousCrawl()
    await this.stopContinuousCrawl()

    clearCrawlCursor(rule.id)
    this.log(
      'info',
      rule.modelId
        ? activityMessage('queueAllPoll', { modelId: rule.modelId, rule: rule.name })
        : activityMessage('queueAllCrawl', { rule: rule.name }),
      rule.id,
      { source: 'manual' }
    )

    const aggregate: RuleQueueAllResult = {
      queued: 0,
      newModels: 0,
      newVersions: 0,
      upToDate: 0,
      pagesProcessed: 0,
      reachedEnd: false,
      errors: []
    }

    try {
      const domains = this.ruleSearchDomains(rule)
      for (const domain of domains) {
        const client = this.pool.forDomain(domain)
        const domainTag = domains.length > 1 ? ` (${domainLabel(domain)})` : ''
        if (rule.modelId && rule.modelId > 0) {
          const page = await queuePinnedModel(
            client,
            this.downloadQueue,
            rule,
            this.crawlQueueOptions(false, true, 'manual'),
            this.pendingVersions,
            this.pendingChangeHandler
          )
          aggregate.pagesProcessed += 1
          aggregate.reachedEnd = true
          aggregate.queued += page.queued
          aggregate.newModels += page.newModels
          aggregate.newVersions += page.newVersions
          aggregate.upToDate += page.upToDate
          aggregate.errors.push(...page.errors)
        } else {
          const summary = await this.crawler.crawlRule(
            client,
            this.downloadQueue,
            rule,
            this.crawlRuleOptions(false, true, 'queue', { startCursor: null }),
            this.ruleQueueLog('manual')
          )

          aggregate.pagesProcessed += summary.pagesProcessed
          aggregate.reachedEnd = aggregate.reachedEnd && summary.reachedEnd
          aggregate.queued += summary.totalQueued
          aggregate.newModels += summary.newModels
          aggregate.newVersions += summary.newVersions
          aggregate.upToDate += summary.upToDate
          aggregate.errors.push(...summary.errors)
          if (domainTag && summary.totalQueued > 0) {
            this.log('info', activityMessage('queueAllDomain', { domain: domainTag, count: summary.totalQueued }), rule.id, {
              source: 'manual'
            })
          }
        }
      }

      if (aggregate.queued > 0) {
        this.downloadQueue.start()
        this.setStatus('downloading')
        this.log(
          'success',
          activityMessage('queueAllDone', { count: aggregate.queued, pages: aggregate.pagesProcessed }),
          rule.id,
          { source: 'manual' }
        )
      } else {
        this.log('info', activityMessage('queueAllNothing'), rule.id, { source: 'manual' })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      aggregate.errors.push(msg)
      this.log('error', activityMessage('queueAllFailed', { error: msg }), rule.id, { source: 'manual' })
    } finally {
      if (wasContinuous) this.ensureContinuousCrawl()
    }

    return aggregate
  }

  async runScan(options?: { manual?: boolean }): Promise<ScanResult[]> {
    const manual = options?.manual ?? false
    // Wait for any in-flight scan to settle. Non-manual scans silently abort; manual scans get a
    // bounded 30s wait — a hung scan can no longer block the user's manual retry forever.
    if (this.scanning) {
      if (!manual) return []
      const BUSY_WAIT_MS = 30_000
      const started = Date.now()
      while (this.scanning && Date.now() - started < BUSY_WAIT_MS) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      if (this.scanning) {
        this.log('warn', activityMessage('manualScanTimeout'), undefined, { source: 'manual' })
        return []
      }
    }
    if (!outputFoldersConfigured()) {
      this.log('warn', activityMessage('setFoldersScan'), undefined, {
        source: manual ? 'manual' : 'scheduled'
      })
      throw new Error(ipcError('outputFoldersRequired'))
    }
    // Atomic claim: set scanning synchronously before any await so a concurrent caller sees it.
    this.scanning = true
    this.setStatus('scanning')
    const rules = getWatchRules().filter((r) => r.enabled)
    const settings = getSettings()
    const downloadAll = settings.nightMode && settings.nightDownloadAll
    const continuousCrawl = shouldRunContinuousCrawl()
    const minutes = this.effectiveScanIntervalMinutes()
    const domainCount = resolveSearchDomains(settings.domain).length
    this.log(
      'info',
      manual
        ? activityMessage('manualScanStarted', { rules: rules.length, domains: domainCount })
        : activityMessage('scheduledScanStarted', { minutes, rules: rules.length, domains: domainCount }),
      undefined,
      { source: manual ? 'manual' : 'scheduled' }
    )

    // Manual Scan:
    // - Without Harvest: replace gallery with newest API page only.
    // - With Harvest: restart full catalog walk (do NOT wipe to page-1 forever under peek-only).
    if (manual) {
      this.bumpBrowseGalleryGeneration()
      this.clearCrawlBrowseAccum()
      this.cancelPendingFetchingStatus()
      this.emitCrawlProgress(null)
      this.emitBrowseGalleryReset()
      if (continuousCrawl) {
        // Explicit user request: re-fetch Browse catalog from Civitai (not a normal restart).
        invalidateAllCatalogBackfills()
        for (const rule of getWatchRules()) {
          inventory.clearBrowseRuleGallery(rule.id)
        }
        this.crawler.resetPaginationHints()
        this.log('info', activityMessage('manualScanHarvest'), undefined, { source: 'manual' })
        await this.stopContinuousCrawl()
        this.ensureContinuousCrawl()
      }
    }

    const results: ScanResult[] = []

    if (continuousCrawl && !manual) {
      this.ensureContinuousCrawl()
    }

    try {
      for (const rule of rules) {
        // Continuous crawl owns page walking — scheduled scan is a no-op per rule.
        // Manual Scan during Harvest already restarted the walk above.
        if (continuousCrawl) {
          results.push({
            ruleId: rule.id,
            ruleName: rule.name,
            newModels: 0,
            newVersions: 0,
            upToDate: 0,
            autoQueued: 0,
            errors: []
          })
          continue
        }
        const domains = this.ruleSearchDomains(rule)
        for (const domain of domains) {
          const result = await this.scanRule(rule, domain, { manual })
          if (domains.length > 1) {
            result.ruleName = `${rule.name} (${domainLabel(domain)})`
          }
          results.push(result)
        }
      }
      if (!continuousCrawl) {
        this.setStatus('idle')
      }
      const autoTotal = results.reduce((n, r) => n + (r.autoQueued ?? 0), 0)
      if (autoTotal > 0) {
        this.log('success', activityMessage('scanCompleteQueued', { count: autoTotal }), undefined, {
          source: 'scheduled'
        })
      } else if (!continuousCrawl) {
        this.log('success', activityMessage('scanCompleteRules', { count: rules.length }), undefined, {
          source: 'scheduled'
        })
      }
      this.emit('scan:complete', results)
      if (getSettings().autoRetryDeferred === true) {
        const count = this.downloadQueue.requeueDeferred()
        if (count > 0) {
          this.log('info', activityMessage('awaitingRequeued', { count }))
        }
      }
      if (getSettings().nightMode && !downloadAll) {
        const queued = this.downloadQueue.getItems().filter((i) => i.status === 'queued')
        if (queued.length > 0) {
          this.maybeStartAutoDownloads(activityMessage('nightStartedDownloads', { count: queued.length }))
        }
      }
      return results
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.log('error', activityMessage('scanFailed', { error: msg }), undefined, { source: manual ? 'manual' : 'scheduled' })
      this.setStatus('idle')
      return results
    } finally {
      this.scanning = false
      this.refreshBrowseGalleryUi()
    }
  }

  private async scanRule(
    rule: WatchRule,
    domain: CivitaiDomain,
    opts?: { manual?: boolean }
  ): Promise<ScanResult> {
    const manual = opts?.manual === true
    const settings = getSettings()
    const nightMode = settings.nightMode
    const client = this.pool.forDomain(domain)
    const domainSuffix = resolveSearchDomains(settings.domain).length > 1 ? ` · ${domainLabel(domain)}` : ''
    const logSource: ActivitySource = manual ? 'manual' : 'scheduled'

    const result: ScanResult = {
      ruleId: rule.id,
      ruleName: rule.name,
      newModels: 0,
      newVersions: 0,
      upToDate: 0,
      autoQueued: 0,
      errors: []
    }

    this.log(
      'info',
      activityMessage(manual ? 'manualScanRule' : 'scheduledScanRule', {
        rule: rule.name,
        domain: domainSuffix,
        model: rule.modelId ? activityPart('scanRuleModel', { modelId: rule.modelId }) : ''
      }),
      rule.id,
      { source: logSource }
    )
    this.setStatus('checking')

    let scanPageNumber = 1

    try {
      const page =
        rule.modelId && rule.modelId > 0
          ? await (async () => {
              this.log('info', activityMessage('apiGetModel', { modelId: rule.modelId ?? 0 }), rule.id, { source: logSource })
              return queuePinnedModel(
                client,
                this.downloadQueue,
                rule,
                {
                  queueEnabled: nightMode && shouldAutoQueue(),
                  requireTagMatch: crawlRequireTagMatch(),
                  includeNewVersions: shouldAutoDownloadNewVersions(),
                  log: this.ruleQueueLog(logSource)
                },
                this.pendingVersions,
                this.pendingChangeHandler
              )
            })()
          : await (async () => {
              // Manual Scan always loads the newest page into a cleared gallery.
              const skipBackfill = manual || !settings.backfillCatalog
              if (!manual && !skipBackfill && isCatalogBackfillDone(rule.id, domain)) {
                return {
                  queued: 0,
                  newModels: 0,
                  newVersions: 0,
                  upToDate: 0,
                  deferredEarlyAccess: 0,
                  errors: [] as string[],
                  pageModels: 0,
                  sampleModels: [],
                  rawModels: [],
                  nextCursor: null as string | null
                }
              }
              const cursor = skipBackfill ? undefined : getCrawlCursor(rule.id, domain) ?? undefined
              const nextPageNumber = skipBackfill ? 1 : getBackfillPage(rule.id, domain) + 1
              this.scheduleFetchingStatus({
                ruleId: rule.id,
                ruleName: rule.name,
                pageNumber: nextPageNumber,
                domain,
                purpose: skipBackfill ? 'peek' : 'catalog',
                detail: rule.modelId
                  ? crawlDetail('fetchingModel', { id: rule.modelId })
                  : crawlDetail(skipBackfill ? 'newestPage' : cursor ? 'catalogWaiting' : 'firstCatalogPage')
              })
              const apiCalls = skipBackfill ? 1 : cursor ? 2 : 1
              const apiDetail = rule.modelId
                ? ''
                : activityPart(skipBackfill ? 'apiSearchNewestPage' : cursor ? 'apiSearchPeekBackfill' : 'apiSearchFirstPage')
              this.log(
                'info',
                activityMessage('apiSearch', { rule: rule.name, domain: domainSuffix, calls: apiCalls, detail: apiDetail }),
                rule.id,
                { source: logSource }
              )
              const queueOpts = {
                queueEnabled: nightMode && shouldAutoQueue(),
                requireTagMatch: crawlRequireTagMatch(),
                includeNewVersions: shouldAutoDownloadNewVersions(),
                log: this.ruleQueueLog(logSource),
                onFetchProgress: (p: import('../shared/types').CrawlProgressPayload) =>
                  this.emitCrawlProgress(p)
              }
              const { peek, backfill, combined } = await runDualRulePageCheck(
                client,
                this.downloadQueue,
                rule,
                queueOpts,
                cursor,
                this.pendingVersions,
                this.pendingChangeHandler,
                { skipBackfill }
              )
              this.cancelPendingFetchingStatus()
              if (peek?.queued) {
                startDownloadsIfQueued(this.downloadQueue, peek.queued)
                this.log('info', activityMessage('newestPeekQueued', { count: peek.queued }), rule.id, { source: logSource })
              }
              if (backfill.queued) {
                startDownloadsIfQueued(this.downloadQueue, backfill.queued)
              }
              // Manual newest-page refresh must not advance / complete night backfill state.
              if (!manual) {
                if (backfill.nextCursor) {
                  setCrawlCursor(rule.id, backfill.nextCursor, domain)
                  setBackfillPage(rule.id, nextPageNumber, domain)
                } else if (cursor || backfill.pageModels > 0 || nextPageNumber > 1) {
                  setCrawlCursor(rule.id, null, domain)
                  clearLegacyUnscopedCursor(rule.id)
                  const pass = incrementCatalogPass(rule.id, domain, watchRuleCrawlSignature(rule))
                  setBackfillPage(rule.id, 0, domain)
                  this.log('info', activityMessage('ruleCatalogChecked', { rule: rule.name, pass }), rule.id, { source: 'scheduled' })
                }
              }
              scanPageNumber = nextPageNumber
              return combined
            })()

      result.newModels = page.newModels
      result.newVersions = page.newVersions
      result.upToDate = page.upToDate
      result.autoQueued = page.queued
      result.errors = page.errors

      if (page.queued > 0) {
        this.setStatus('downloading')
      }

      await this.emitCrawlPage(
        rule,
        scanPageNumber,
        page,
        manual ? 'queue' : 'night',
        client,
        manual ? false : !page.nextCursor && page.pageModels > 0,
        manual ? Boolean(page.nextCursor) : undefined
      )

      const galleryTotal = this.crawlBrowseGalleryLength()
      if (manual) {
        this.emitCrawlProgress({
          ruleId: rule.id,
          ruleName: rule.name,
          phase: 'page-done',
          pageNumber: scanPageNumber,
          galleryTotal,
          hasMorePages: Boolean(page.nextCursor),
          catalogComplete: false,
          pageModelsOnPage: page.pageModels,
          domain
        })
      } else {
        const hasMorePages = Boolean(page.nextCursor)
        this.emitCrawlProgress({
          ruleId: rule.id,
          ruleName: rule.name,
          phase: hasMorePages ? 'page-done' : 'catalog-complete',
          pageNumber: scanPageNumber,
          galleryTotal,
          hasMorePages,
          catalogComplete: !hasMorePages,
          pageModelsOnPage: page.pageModels,
          domain
        })
      }

      const autoMsg = result.autoQueued > 0 ? activityPart('ruleResultAuto', { count: result.autoQueued }) : ''
      this.log(
        'success',
        activityMessage('ruleResult', {
          rule: rule.name,
          newModels: result.newModels,
          newVersions: result.newVersions,
          upToDate: result.upToDate,
          auto: autoMsg
        }),
        rule.id,
        { source: logSource }
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      result.errors.push(msg)
      this.log('error', activityMessage('ruleError', { rule: rule.name, error: msg }), rule.id, { source: logSource })
    }

    return result
  }

  dismissPending(versionId: number): void {
    const item = this.pendingVersions.find((p) => p.versionId === versionId)
    inventory.removePendingVersion(versionId)
    this.pendingVersions = this.pendingVersions.filter((p) => p.versionId !== versionId)
    this.emitPendingVersions({ now: true })
    if (item) {
      this.log(
      'info',
      activityMessage('dismissedVersion', { name: item.modelName, version: item.versionName, base: item.baseModel, modelId: item.modelId }),
      undefined,
        { source: 'library', modelId: item.modelId, versionId: item.versionId }
      )
    }
  }

  dismissPendingForModel(modelId: number): void {
    if (inventory.isModelBanned(modelId)) {
      // A reversible Ban hides offers; Unban must retain their version identities,
      // previews and Skip choices even without the current Browse gallery.
      inventory.clearPendingSeenForModel(modelId)
    } else {
      inventory.removePendingForModel(modelId)
      inventory.removeSkippedPendingForModel(modelId)
    }
    this.pendingVersions = this.pendingVersions.filter((p) => p.modelId !== modelId)
    this.emitPendingVersions({ now: true })
  }

  /** Persist skip for one Updates version (keeps library; survives rescans). */
  skipPending(versionId: number): void {
    const item =
      this.pendingVersions.find((p) => p.versionId === versionId) ??
      inventory.getAllPendingVersions().find((p) => p.versionId === versionId) ??
      inventory.getAllSkippedPendingVersions().find((p) => p.versionId === versionId && p.forgotten)
    if (!item) return
    inventory.skipPendingVersion({ ...item, forgotten: false, skipped: true })
    this.pendingVersions = this.pendingVersions.filter((p) => p.versionId !== versionId)
    // Drop any in-flight / queued / deferred / failed download for this version only.
    this.downloadQueue.purgeVersion(versionId)
    this.emitPendingVersions({ now: true })
    this.log(
      'info',
      activityMessage('skippedUpdate', { name: item.modelName, version: item.versionName, base: item.baseModel, modelId: item.modelId }),
      undefined,
      { source: 'library', modelId: item.modelId, versionId: item.versionId }
    )
  }

  /** Restore a skipped Updates offer into the active pending list. */
  unskipPending(versionId: number): void {
    const restored = inventory.unskipPendingVersion(versionId)
    if (!restored) return
    if (inventory.hasVersion(versionId) || inventory.isModelDownloadBlocked(restored.modelId)) {
      return
    }
    inventory.addPendingVersion(restored)
    if (!this.pendingVersions.some((p) => p.versionId === versionId)) {
      this.pendingVersions = [...this.pendingVersions, restored]
    }
    this.emitPendingVersions({ now: true })
    this.log(
      'info',
      activityMessage('unskippedUpdate', { name: restored.modelName, version: restored.versionName, modelId: restored.modelId }),
      undefined,
      { source: 'library', modelId: restored.modelId, versionId: restored.versionId }
    )
  }

  /** An unbanned, unowned version of an owned model is available in Updates again. */
  restoreUnbannedVersion(item: PendingVersion | null): void {
    if (!item || inventory.hasVersion(item.versionId) || !inventory.isModelOwned(item.modelId) ||
      inventory.isModelDownloadBlocked(item.modelId) || inventory.isVersionAutoDownloadBlocked(item.versionId)) return
    const restored = { ...item, skipped: false, forgotten: false }
    inventory.addPendingVersion(restored)
    if (!this.pendingVersions.some(row => row.versionId === restored.versionId)) {
      this.pendingVersions = [...this.pendingVersions, restored]
    }
    this.emitPendingVersions({ now: true })
  }

  /** Drop a model from the in-memory Browse crawl gallery (all rules). */
  removeModelFromBrowseGallery(modelId: number): void {
    this.browseGalleryStatsCache = null
    for (const [ruleId, bucket] of this.crawlBrowseAccumByRule) {
      const order = this.crawlBrowseOrderByRule.get(ruleId)
      if (!order?.length) continue
      let removed = false
      for (const key of [...bucket.keys()]) {
        const m = bucket.get(key)
        if (!m || m.id !== modelId) continue
        bucket.delete(key)
        removed = true
      }
      if (!removed) continue
      this.crawlBrowseOrderByRule.set(
        ruleId,
        order.filter((key) => bucket.has(key))
      )
    }
  }

  forgetSelection(modelId: number, versionId?: number): void {
    const matches = (id: number, vid: number) => id === modelId && (versionId == null || vid === versionId)
    this.pendingVersions = this.pendingVersions.filter(row => !matches(row.modelId, row.versionId))
    for (const [ruleId, bucket] of this.crawlBrowseAccumByRule) {
      for (const [key, row] of bucket) if (matches(row.id, row.versionId)) bucket.delete(key)
      this.crawlBrowseOrderByRule.set(ruleId, (this.crawlBrowseOrderByRule.get(ruleId) ?? []).filter(key => bucket.has(key)))
    }
    this.invalidateBrowseStatsSetsCache()
    this.emitPendingVersions({ now: true })
  }

  /**
   * Keep the model visible in Browse as banned (do not remove the card).
   * If it was never in the gallery (e.g. Incomplete-only), seed a banned stub.
   */
  markModelBannedInBrowseGallery(
    modelId: number,
    hint?: {
      modelName?: string
      versionId?: number
      modelType?: string
      baseModel?: string
      author?: string
      previewUrl?: string
      pageUrl?: string
      sourceDomain?: CivitaiDomain
      tags?: string[]
    }
  ): void {
    if (modelId <= 0) return
    this.invalidateBrowseStatsSetsCache()
    let found = false
    for (const bucket of this.crawlBrowseAccumByRule.values()) {
      for (const [key, m] of bucket) {
        if (m.id !== modelId) continue
        bucket.set(key, { ...m, isBanned: true })
        found = true
      }
    }
    if (!found) {
      const versionId = hint?.versionId && hint.versionId > 0 ? hint.versionId : 0
      const name = hint?.modelName?.trim() || `Model #${modelId}`
      const stub: WatchRuleTestModel = {
        id: modelId,
        versionId,
        name,
        type: hint?.modelType || 'LORA',
        baseModel: hint?.baseModel || '',
        previewUrl: hint?.previewUrl,
        previewUrls: hint?.previewUrl ? [hint.previewUrl] : [],
        pageUrl: hint?.pageUrl,
        tags: hint?.tags ?? [],
        creator: hint?.author,
        inInventory: false,
        isBanned: true,
        sourceDomain: hint?.sourceDomain
      }
      const allRules = getWatchRules()
      const rule = allRules.find((r) => r.enabled) ?? allRules[0]
      this.seedBrowseModels(rule?.id ?? '__banned__', [stub])
    }
    // Light emit — skip preferred-preview rematerialize of the whole harvest gallery.
    const models: WatchRuleTestModel[] = []
    for (const bucket of this.crawlBrowseAccumByRule.values()) {
      for (const m of bucket.values()) {
        if (m.id === modelId) models.push(m)
      }
    }
    let galleryTotal = 0
    for (const _ of this.iterateCrawlBrowseModels()) galleryTotal++
    const stats = this.browseGalleryStats(undefined)
    const enabled = getWatchRules().filter((r) => r.enabled)
    const rule = enabled[0] ?? getWatchRules()[0]
    const result = this.buildBrowseResult(
      models,
      {
        pageSize: models.length,
        currentPage: 1,
        nextCursor: null,
        totalItems: galleryTotal
      },
      this.browseEnumsOrFallback()
    )
    result.crawlSource = 'night'
    // Delta only — avoid quiet-harvest "full" snapshot wiping the live Browse gallery.
    this.emit('crawl:page', {
      ruleId: rule?.id ?? '__banned__',
      ruleName: rule?.name ?? 'Banned',
      pageNumber: 1,
      pageModelsAdded: models.length,
      pageModelsOnPage: models.length,
      galleryTotal,
      galleryStats: stats,
      galleryMode: 'delta',
      galleryGeneration: this.browseGalleryGeneration,
      galleryPatch: true,
      result
    })
  }

  /** Clear banned flag on every version card for this model in the live Browse gallery. */
  markModelUnbannedInBrowseGallery(modelId: number): void {
    if (modelId <= 0) return
    this.invalidateBrowseStatsSetsCache()
    const versionBans = inventory.getBannedVersionIds()
    let found = false
    for (const bucket of this.crawlBrowseAccumByRule.values()) {
      for (const [key, m] of bucket) {
        if (m.id !== modelId || !m.isBanned) continue
        bucket.set(key, { ...m, isBanned: versionBans.has(m.versionId) })
        found = true
      }
    }
    if (!found) return
    // Light emit — skip preferred-preview rematerialize of the whole harvest gallery.
    const models: WatchRuleTestModel[] = []
    for (const bucket of this.crawlBrowseAccumByRule.values()) {
      for (const m of bucket.values()) {
        if (m.id === modelId) models.push(m)
      }
    }
    let galleryTotal = 0
    for (const _ of this.iterateCrawlBrowseModels()) galleryTotal++
    const stats = this.browseGalleryStats(undefined)
    const enabled = getWatchRules().filter((r) => r.enabled)
    const rule = enabled[0] ?? getWatchRules()[0]
    const result = this.buildBrowseResult(
      models,
      {
        pageSize: models.length,
        currentPage: 1,
        nextCursor: null,
        totalItems: galleryTotal
      },
      this.browseEnumsOrFallback()
    )
    result.crawlSource = 'night'
    this.emit('crawl:page', {
      ruleId: rule?.id ?? '__unbanned__',
      ruleName: rule?.name ?? 'Unbanned',
      pageNumber: 1,
      pageModelsAdded: models.length,
      pageModelsOnPage: models.length,
      galleryTotal,
      galleryStats: stats,
      galleryMode: 'delta',
      galleryGeneration: this.browseGalleryGeneration,
      galleryPatch: true,
      result
    })
  }

  /** After deleting one library version — clear Owned on that card only (siblings stay). */
  markVersionRemovedFromBrowseGallery(modelId: number, versionId: number): void {
    if (modelId <= 0 || versionId <= 0) return
    let found = false
    for (const bucket of this.crawlBrowseAccumByRule.values()) {
      for (const [key, m] of bucket) {
        if (m.id !== modelId || m.versionId !== versionId) continue
        if (!m.inInventory) continue
        bucket.set(key, { ...m, inInventory: false })
        found = true
      }
    }
    if (!found) return
    this.invalidateBrowseStatsSetsCache()
    this.emitBrowseVersionDelta(modelId, versionId, '__version-removed__', 'Removed')
  }

  /** Set isBanned on one version card only (Browse multi-version packs). */
  markVersionBannedInBrowseGallery(modelId: number, versionId: number, banned: boolean): void {
    if (modelId <= 0 || versionId <= 0) return
    let found = false
    for (const bucket of this.crawlBrowseAccumByRule.values()) {
      for (const [key, m] of bucket) {
        if (m.id !== modelId || m.versionId !== versionId) continue
        if (m.isBanned === banned) continue
        bucket.set(key, { ...m, isBanned: banned })
        found = true
      }
    }
    if (!found) return
    // bannedVersions / skipped sets change when Browse exclude writes DB.
    this.invalidateBrowseStatsSetsCache()
    this.emitBrowseVersionDelta(
      modelId,
      versionId,
      banned ? '__version-banned__' : '__version-allowed__',
      banned ? 'Banned' : 'Allowed'
    )
  }

  /**
   * After allowing one version: clear model-level ban flags, allow `versionId`,
   * keep `siblingVersionIds` marked banned — one gallery emit.
   */
  applyVersionBanFlags(modelId: number, allowedVersionId: number, siblingVersionIds: number[]): void {
    if (modelId <= 0 || allowedVersionId <= 0) return
    const siblingSet = new Set(siblingVersionIds.filter((id) => id > 0 && id !== allowedVersionId))
    const touched: WatchRuleTestModel[] = []
    for (const bucket of this.crawlBrowseAccumByRule.values()) {
      for (const [key, m] of bucket) {
        if (m.id !== modelId) continue
        let nextBanned = m.isBanned
        if (m.versionId === allowedVersionId) nextBanned = false
        else if (siblingSet.has(m.versionId)) nextBanned = true
        else nextBanned = false
        if (m.isBanned === nextBanned) {
          touched.push(m)
          continue
        }
        const updated = { ...m, isBanned: nextBanned }
        bucket.set(key, updated)
        touched.push(updated)
      }
    }
    if (!touched.length) return
    let galleryTotal = 0
    for (const _ of this.iterateCrawlBrowseModels()) galleryTotal++
    const stats = this.browseGalleryStats(undefined)
    const enabled = getWatchRules().filter((r) => r.enabled)
    const rule = enabled[0] ?? getWatchRules()[0]
    const result = this.buildBrowseResult(
      touched,
      {
        pageSize: touched.length,
        currentPage: 1,
        nextCursor: null,
        totalItems: galleryTotal
      },
      this.browseEnumsOrFallback()
    )
    result.crawlSource = 'night'
    this.emit('crawl:page', {
      ruleId: rule?.id ?? '__version-allow__',
      ruleName: rule?.name ?? 'Allow version',
      pageNumber: 1,
      pageModelsAdded: touched.length,
      pageModelsOnPage: touched.length,
      galleryTotal,
      galleryStats: stats,
      galleryMode: 'delta',
      galleryGeneration: this.browseGalleryGeneration,
      galleryPatch: true,
      result
    })
  }

  private emitBrowseVersionDelta(
    modelId: number,
    versionId: number,
    ruleId: string,
    ruleName: string
  ): void {
    // Light path — do not rematerialize the full gallery with preferred-preview SQL.
    // Ban/allow of one undownloaded card was stalling the UI during harvest.
    const models: WatchRuleTestModel[] = []
    for (const bucket of this.crawlBrowseAccumByRule.values()) {
      for (const m of bucket.values()) {
        if (m.id === modelId && m.versionId === versionId) models.push(m)
      }
    }
    if (!models.length) return
    let galleryTotal = 0
    for (const _ of this.iterateCrawlBrowseModels()) galleryTotal++
    const stats = this.browseGalleryStats(undefined)
    const enabled = getWatchRules().filter((r) => r.enabled)
    const rule = enabled[0] ?? getWatchRules()[0]
    const result = this.buildBrowseResult(
      models,
      {
        pageSize: models.length,
        currentPage: 1,
        nextCursor: null,
        totalItems: galleryTotal
      },
      this.browseEnumsOrFallback()
    )
    result.crawlSource = 'night'
    this.emit('crawl:page', {
      ruleId: rule?.id ?? ruleId,
      ruleName: rule?.name ?? ruleName,
      pageNumber: 1,
      pageModelsAdded: models.length,
      pageModelsOnPage: models.length,
      galleryTotal,
      galleryStats: stats,
      galleryMode: 'delta',
      galleryGeneration: this.browseGalleryGeneration,
      galleryPatch: true,
      result
    })
  }

  async banModel(modelId: number, modelName = ''): Promise<void> {
    const pending = inventory.getAllPendingVersions().find((p) => p.modelId === modelId)
    const incomplete = inventory.getIncompleteModel(modelId)
    const deleted = inventory.getVersionsForModel(modelId)
    const autoUpdateOff = inventory.banModelAndMarkSeen(modelId, modelName || deleted[0]?.modelName || '')
    inventory.clearBrowseCardCacheForModel(modelId)
    this.invalidateBrowseStatsSetsCache()
    this.dismissPendingForModel(modelId)
    // Drop any leftover pipeline rows (Updates Ban used to leave queued ghosts).
    this.downloadQueue.cancelByModelId(modelId)
    this.markModelBannedInBrowseGallery(modelId, {
      modelName: modelName || pending?.modelName || incomplete?.modelName || deleted[0]?.modelName,
      versionId: pending?.versionId ?? incomplete?.resolvedVersionId,
      modelType: incomplete?.modelType,
      baseModel: pending?.baseModel || incomplete?.baseModel,
      author: pending?.author || incomplete?.author,
      previewUrl: pending?.previewUrl || incomplete?.previewUrl,
      pageUrl: incomplete?.pageUrl,
      sourceDomain: incomplete?.sourceDomain,
      tags: incomplete?.tags
    })
    if (deleted.length > 0) {
      this.log('info', activityMessage('bannedModel', { name: modelName || modelId }))
    } else {
      this.log('info', activityMessage('excludedModel', { modelId }))
    }
    announceAutoUpdateOff(autoUpdateOff, 'banned', (text, id) => this.log('info', text, undefined, { source: 'system', modelId: id }), this.window)
  }

  /** Resume downloads and night crawl after a transient network crash. */
  recoverAfterNetworkError(): void {
    // Offline / DNS outages must not restart crawl — that floods retries.
    if (isNetworkOfflineCircuitOpen()) return

    const requeued = this.downloadQueue.requeueDeferred()
    if (requeued > 0) {
      this.log('info', activityMessage('networkRequeued', { count: requeued }))
    }

    const waiting = this.downloadQueue.getItems().filter((i) => i.status === 'queued')
    if (waiting.length > 0) {
      this.maybeStartAutoDownloads()
    } else if (this.downloadQueue.isBusy()) {
      this.setStatus('downloading')
    }

    this.ensureContinuousCrawl()
  }

  ignoreModel(modelId: number): void {
    void this.banModel(modelId)
  }
}
