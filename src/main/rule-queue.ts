import type { CivitaiClient } from '../shared/civitai-client'
import type { CivitaiClientPool } from '../shared/civitai-client-pool'
import type {
  CivitaiDomain,
  CivitaiModel,
  CivitaiModelVersion,
  InventoryRecord,
  InventorySnapshot,
  PendingVersion,
  WatchRule,
  WatchRuleTestModel
} from '../shared/types'
import type { ActivityLogFn } from '../shared/types'
import { activityMessage, activityPart, type ActivityMessage, type ActivityMessageCode } from '../shared/activity-message'
import { crawlDetail, type CrawlScopePart } from '../shared/crawl-detail'
import {
  resolveVersionPreviewUrl,
  resolveModelPreviewUrl,
  apiNsfwParam,
  apiEarlyAccessParam,
  apiTagSearchVariants,
  matchesContentFilter,
  domainLabel,
  civitaiSearchParamsFromRule,
  downloadDomainForModel,
  parseRuleFilterTags,
  modelMatchesRuleKeywords,
  getModelPageUrl,
  isDisplayablePreviewUrl
} from '../shared/utils'
import { modelVersionAccess, isEarlyAccessActive, formatEarlyAccessReason } from '../shared/early-access'
import { resolveSearchNextCursor, sanitizeCrawlCursor } from '../shared/civitai-pagination'
import {
  collectUsedTags,
  findFirstUsedTag,
  firstPolicyMatch,
  isCustomAssignmentInventoryRecord,
  modelHasPolicyTag,
  parseTagRuleNames,
  resolveModelRoutingTag
} from '../shared/tag-routing'
import { isLocalInventoryRecord } from '../shared/local-inventory'
import type { DownloadQueue } from './download-queue'
import { buildSampleModels } from './browse-models'
import { supplementRuleSearchWithTagVariants } from './rule-search-supplement'
import { resolvePreviewsForModelWithFallback } from './preview-enrich'
import * as inventory from './inventory'
import { markNewestPeek, msUntilNewestPeekAllowed } from './crawl-state'
import { getSettings, getTagRules, getTagPolicyOptions, getWatchRules, shouldAutoQueue, shouldCrawlAutoDownload } from './settings-store'
import { pickVersionStats } from '../shared/civitai-meta'

export interface RuleQueueOptions {
  /** When false, only detect and report — do not enqueue */
  queueEnabled: boolean
  /** When true, only queue models whose Civitai tags match tags you already use */
  requireTagMatch: boolean
  /** Queue new versions of models you already own (not only brand-new models) */
  includeNewVersions: boolean
  /** Mark enqueued rows as user-activated (Queue all, explicit actions) */
  markManual?: boolean
  log?: ActivityLogFn
  onFetchProgress?: (payload: import('../shared/types').CrawlProgressPayload) => void
  /** Catalog page number (1-based) for status — must stay stable during this page's processing. */
  pageNumber?: number
}

interface RuleQueueResult {
  queued: number
  newModels: number
  newVersions: number
  upToDate: number
  /** Early-access models sent to Awaiting access instead of download queue */
  deferredEarlyAccess: number
  errors: string[]
}

export interface RulePageQueueResult extends RuleQueueResult {
  nextCursor?: string | null
  pageModels: number
  /** Raw count from Civitai search before content/keyword filters */
  apiReturnCount?: number
  sampleModels: WatchRuleTestModel[]
  rawModels: CivitaiModel[]
}

interface RuleQueueContext {
  snapshot: ReturnType<typeof inventory.buildInventorySnapshot>
  usedTags: Set<string>
  tagRules: ReturnType<typeof getTagRules>
  filter: ReturnType<typeof getSettings>['contentFilter']
  pendingVersionIds: Set<number>
  incompleteModelIds: Set<number>
  pendingVersions: PendingVersion[]
  onPendingChange?: (pending: PendingVersion[]) => void
}

function createRuleQueueContext(
  pendingVersions: PendingVersion[],
  onPendingChange?: (pending: PendingVersion[]) => void
): RuleQueueContext {
  const settings = getSettings()
  const tagRules = getTagRules()
  const snapshot = inventory.getInventorySnapshotCached()
  const usedTags = new Set<string>()
  for (const records of snapshot.versionsByModel.values()) {
    for (const r of records) {
      const t = r.routingTag?.trim()
      if (t) usedTags.add(t.toLowerCase())
    }
  }
  for (const rule of tagRules) {
    for (const t of parseTagRuleNames(rule.tagName)) {
      if (t) usedTags.add(t.toLowerCase())
    }
  }
  return {
    snapshot,
    usedTags,
    tagRules,
    filter: settings.contentFilter,
    pendingVersionIds: new Set(pendingVersions.map((p) => p.versionId)),
    incompleteModelIds: new Set(inventory.getAllIncompleteModels().map(row => row.modelId)),
    pendingVersions,
    onPendingChange
  }
}

/** "base · #id" after a model event in the Activity log (data). */
function modelLogDetails(model: CivitaiModel, version: { id: number; baseModel?: string }): string {
  const parts: string[] = []
  const base = version.baseModel?.trim()
  if (base) parts.push(base)
  parts.push(`#${model.id}`)
  return parts.join(' · ')
}

function logModelEvent(
  options: RuleQueueOptions,
  ruleId: string,
  level: 'info' | 'success' | 'warn' | 'error',
  event: ActivityMessage,
  model: CivitaiModel,
  version: { id: number; baseModel?: string }
): void {
  options.log?.(level, activityMessage('modelEvent', { event, details: modelLogDetails(model, version) }), ruleId, {
    modelId: model.id,
    versionId: version.id
  })
}

function normalizeBaseModel(base: string | undefined): string {
  return (base ?? '').trim().toLowerCase()
}

/** Parse WatchRule / Browse `baseModels` (comma or pipe separated) into a lowercase set. */
function parseRuleBaseModels(baseModels: string | undefined): Set<string> {
  const bases = new Set<string>()
  for (const part of (baseModels ?? '').split(/[,|]/)) {
    const b = part.trim().toLowerCase()
    if (b) bases.add(b)
  }
  return bases
}

function ownedBaseModels(knownVersions: { baseModel: string }[]): Set<string> {
  const bases = new Set<string>()
  for (const v of knownVersions) {
    const b = normalizeBaseModel(v.baseModel)
    if (b) bases.add(b)
  }
  return bases
}

/**
 * New Versions must match bases you already own for that model.
 * When Browse Rules also allow other bases, those count too — a Browse "Update"
 * badge ignores base, so Updates must keep rule-matching rows confirmable instead
 * of pruning them on read. Empty sets (missing metadata / unrestricted rules)
 * fall back to the other filter; both empty → keep.
 */
function versionMatchesBaseFilters(
  baseModel: string | undefined,
  ownedBases: Set<string>,
  ruleBases: Set<string>
): boolean {
  const b = normalizeBaseModel(baseModel)
  if (!b) return false
  if (ownedBases.size > 0 && ruleBases.size > 0) {
    return ownedBases.has(b) || ruleBases.has(b)
  }
  if (ownedBases.size > 0 && !ownedBases.has(b)) return false
  if (ruleBases.size > 0 && !ruleBases.has(b)) return false
  return true
}

/**
 * All API `modelVersions` not in library whose base matches owned (+ optional rule) filters.
 * Order follows Civitai (typically newest first).
 */
function pickNewVersionsForOwnedModel(
  model: CivitaiModel,
  knownVersions: { baseModel: string }[],
  ruleBaseModels: Set<string>,
  ownedVersionIds: Set<number>
): CivitaiModelVersion[] {
  const ownedBases = ownedBaseModels(knownVersions)
  const out: CivitaiModelVersion[] = []
  for (const version of model.modelVersions ?? []) {
    if (ownedVersionIds.has(version.id)) continue
    if (!versionMatchesBaseFilters(version.baseModel, ownedBases, ruleBaseModels)) continue
    out.push(version)
  }
  return out
}

/**
 * Brand-new model (not in library): all versions matching Browse rule baseModels,
 * or — when rules leave base unrestricted — every version sharing the primary
 * version's base (so LoRA packs like "Official Loras" are not reduced to one file).
 */
function pickVersionsForNewModel(
  model: CivitaiModel,
  ruleBaseModels: Set<string>,
  ownedVersionIds: Set<number>
): CivitaiModelVersion[] {
  const versions = model.modelVersions ?? []
  if (!versions.length) return []
  const primaryBase = normalizeBaseModel(versions[0]?.baseModel)
  const out: CivitaiModelVersion[] = []
  for (const version of versions) {
    if (ownedVersionIds.has(version.id)) continue
    const b = normalizeBaseModel(version.baseModel)
    if (!b) continue
    if (ruleBaseModels.size > 0) {
      if (!ruleBaseModels.has(b)) continue
    } else if (primaryBase && b !== primaryBase) {
      continue
    }
    out.push(version)
  }
  return out
}

/**
 * Drop New Versions rows that are already owned or whose baseModel no longer
 * matches owned bases / Browse Rules baseModels.
 */
export function pruneIrrelevantPendingVersions(
  pending: PendingVersion[],
  log?: ActivityLogFn
): PendingVersion[] {
  if (!pending.length) return pending
  const ruleBases = allowedBaseModelsFromRules()
  const ruleSet = ruleBases ?? new Set<string>()
  // Reuse recent snapshot — boot used to call getAllVersions() on every pending:get.
  const snapshot = inventory.getInventorySnapshotCached(60_000)
  const kept: PendingVersion[] = []
  const incompleteIds = new Set(inventory.getAllIncompleteModels().map(row => row.modelId))
  const dropped: Record<string, number> = {}
  const droppedIds: number[] = []
  const drop = (p: PendingVersion, reason: string) => {
    inventory.removePendingVersion(p.versionId)
    dropped[reason] = (dropped[reason] ?? 0) + 1
    if (droppedIds.length < 10) droppedIds.push(p.versionId)
  }
  for (const p of pending) {
    if (incompleteIds.has(p.modelId)) {
      drop(p, 'incomplete')
      continue
    }
    if (inventory.isVersionAutoDownloadBlocked(p.versionId)) {
      drop(p, 'version-excluded')
      continue
    }
    if (inventory.isModelDownloadBlocked(p.modelId) || inventory.isMissingUnavailable(p.modelId)) {
      // A late pre-Ban scan can still carry this row. Suspend it without deleting
      // its saved offer; Forget and confirmed Missing retain their removal semantics.
      if (!inventory.isModelBanned(p.modelId) || inventory.isForgotten(p.modelId, p.versionId)) {
        drop(p, 'banned/missing')
      }
      continue
    }
    if (snapshot.versionIds.has(p.versionId) || inventory.hasVersion(p.versionId)) {
      drop(p, 'already-owned')
      continue
    }
    // Already approved → waiting Early access / deferred download — leave Updates.
    if (inventory.getDeferredDownload(p.versionId)) {
      drop(p, 'deferred-ea')
      continue
    }
    const known = snapshot.versionsByModel.get(p.modelId) ?? []
    if (!known.length) {
      drop(p, 'model-not-owned')
      continue
    }
    if (!versionMatchesBaseFilters(p.baseModel, ownedBaseModels(known), ruleSet)) {
      drop(p, 'base-mismatch')
      continue
    }
    kept.push(p)
  }
  const total = Object.values(dropped).reduce((n, c) => n + c, 0)
  if (total > 0) {
    const parts = Object.entries(dropped).map(([k, n]) => `${k}:${n}`)
    log?.(
      'warn',
      activityMessage('updatesPrune', { total, list: `{${parts.join(', ')}}`, ids: droppedIds.join(', v') })
    )
  }
  return kept
}

/**
 * Refresh Updates-card preview URLs so each pending row uses that version’s image
 * (not the shared first model thumbnail). Mutates `pending` in place.
 */
export async function enrichPendingVersionPreviews(
  pool: CivitaiClientPool,
  pending: PendingVersion[],
  onPendingChange?: (pending: PendingVersion[]) => void
): Promise<boolean> {
  if (!pending.length) return false

  const byModel = new Map<number, PendingVersion[]>()
  for (const p of pending) {
    const list = byModel.get(p.modelId) ?? []
    list.push(p)
    byModel.set(p.modelId, list)
  }

  const domainByModel = libraryDomainByModelId()
  let changed = false
  let fetched = 0
  const FETCH_CAP = 12

  for (const [modelId, items] of byModel) {
    // Cache-first: skip models whose Updates cards already have displayable previews.
    const needNetwork = items.some((item) => !isDisplayablePreviewUrl(item.previewUrl))
    if (!needNetwork) continue
    if (fetched >= FETCH_CAP) break
    fetched++
    try {
      const preferred = domainByModel.get(modelId) ?? 'com'
      const { model, domain } = await fetchLibraryModel(pool, modelId, preferred)
      for (const item of items) {
        let url = resolveVersionPreviewUrl(model, item.versionId)
        if (!url) {
          const resolved = await resolvePreviewsForModelWithFallback(
            pool,
            modelId,
            item.versionId,
            domain,
            model,
            'all',
            { model },
            true
          )
          url = resolved.previewUrls[0]
        }
        if (url && url !== item.previewUrl) {
          inventory.updatePendingPreviewUrl(item.versionId, url)
          item.previewUrl = url
          changed = true
        }
        const version = model.modelVersions?.find((v) => v.id === item.versionId)
        const stats = pickVersionStats(version)
        if (
          (stats.downloadCount != null && stats.downloadCount !== item.downloadCount) ||
          (stats.thumbsUpCount != null && stats.thumbsUpCount !== item.thumbsUpCount)
        ) {
          inventory.updatePendingCardStats(item.versionId, stats)
          if (stats.downloadCount != null) item.downloadCount = stats.downloadCount
          if (stats.thumbsUpCount != null) item.thumbsUpCount = stats.thumbsUpCount
          changed = true
        }
      }
    } catch {
      /* keep existing preview */
    }
  }

  if (changed) onPendingChange?.([...pending])
  return changed
}

/** Align Updates-card previews + version stats with each pending version on this model. */
function refreshPendingPreviewsFromModel(model: CivitaiModel, ctx: RuleQueueContext): void {
  let changed = false
  for (const p of ctx.pendingVersions) {
    if (p.modelId !== model.id) continue
    const version = model.modelVersions?.find((v) => v.id === p.versionId)
    const url = resolveVersionPreviewUrl(model, p.versionId)
    if (url && url !== p.previewUrl) {
      inventory.updatePendingPreviewUrl(p.versionId, url)
      p.previewUrl = url
      changed = true
    }
    const stats = pickVersionStats(version)
    if (
      (stats.downloadCount != null && stats.downloadCount !== p.downloadCount) ||
      (stats.thumbsUpCount != null && stats.thumbsUpCount !== p.thumbsUpCount)
    ) {
      inventory.updatePendingCardStats(p.versionId, stats)
      if (stats.downloadCount != null) p.downloadCount = stats.downloadCount
      if (stats.thumbsUpCount != null) p.thumbsUpCount = stats.thumbsUpCount
      changed = true
    }
  }
  if (changed) ctx.onPendingChange?.([...ctx.pendingVersions])
}

/**
 * Library rows for this Civitai model page — by modelId, or by matching version IDs
 * (repairs cases where an owned file still has modelId 0 / stale id).
 */
function resolveKnownVersionsForModel(
  model: CivitaiModel,
  snapshot: InventorySnapshot
): InventoryRecord[] {
  const byModel = snapshot.versionsByModel.get(model.id) ?? []
  if (byModel.length) return byModel
  const found: InventoryRecord[] = []
  for (const v of model.modelVersions ?? []) {
    if (!snapshot.versionIds.has(v.id) && !inventory.hasVersion(v.id)) continue
    const row = inventory.getVersion(v.id)
    if (row) found.push(row)
  }
  if (found.length && model.id > 0) {
    for (const row of found) {
      if (row.modelId !== model.id) {
        inventory.repairVersionModelId(row.versionId, model.id)
        row.modelId = model.id
      }
    }
    snapshot.versionsByModel.set(model.id, found)
  }
  return found
}

function processModel(
  client: CivitaiClient,
  downloadQueue: DownloadQueue,
  rule: WatchRule,
  options: RuleQueueOptions,
  ctx: RuleQueueContext,
  result: RuleQueueResult,
  model: CivitaiModel
): void {
  if (!client.isSupportedType(model, rule.modelType)) return
  if (inventory.isForgotten(model.id)) return
  if (ctx.incompleteModelIds.has(model.id)) return
  const filter = rule.contentFilter ?? ctx.filter
  if (!matchesContentFilter(model.nsfw, filter)) return

  const civitaiTags = model.tags ?? []
  const knownVersions = resolveKnownVersionsForModel(model, ctx.snapshot)
  const isOwnedModel = knownVersions.length > 0

  const settings = getSettings()
  const pausedTags = settings.hiddenTags ?? []
  const bannedTags = settings.bannedTags ?? []
  const policyOpts = getTagPolicyOptions()

  refreshPendingPreviewsFromModel(model, ctx)

  const matchedUsedTag = findFirstUsedTag(civitaiTags, ctx.usedTags)
  const ruleBases = parseRuleBaseModels(rule.baseModels)

  const tryDeferEarlyAccess = (version: CivitaiModelVersion): boolean => {
    if (inventory.isForgotten(model.id, version.id)) return false
    const access = modelVersionAccess(model, version)
    if (!access.isEarlyAccess) return false
    if (model.id <= 0 || version.id <= 0) return false
    if (inventory.isModelDownloadBlocked(model.id)) return false
    if (inventory.isMissingUnavailable(model.id)) return false
    if (inventory.hasVersion(version.id)) return false
    if (inventory.getDeferredDownload(version.id)) {
      result.upToDate++
      return true
    }
    if (options.requireTagMatch && !matchedUsedTag) return false

    const activeTag = options.requireTagMatch ? (matchedUsedTag ?? '') : ''
    const { routingTag } = resolveModelRoutingTag(
      civitaiTags,
      activeTag,
      ctx.tagRules,
      version.baseModel
    )
    const deferred = downloadQueue.deferEarlyAccess({
      modelId: model.id,
      versionId: version.id,
      modelName: model.name,
      versionName: version.name,
      modelType: model.type,
      routingTag,
      previewUrl:
        resolveVersionPreviewUrl(model, version.id) ?? resolveModelPreviewUrl(model),
      reason: formatEarlyAccessReason(access.endsAt),
      earlyAccessEndsAt: access.endsAt,
      civitaiTags,
      ...pickVersionStats(version),
      baseModel: version.baseModel
    })
    if (deferred) {
      inventory.removeTagSkipReview(model.id)
      result.deferredEarlyAccess++
      logModelEvent(
        options,
        rule.id,
        'info',
        activityPart('eaToAwaiting', { name: model.name }),
        model,
        version
      )
    }
    return deferred
  }

  const policyHit =
    !inventory.isTagSkipAllowed(model.id) &&
    firstPolicyMatch(model.tags ?? [], pausedTags, bannedTags, policyOpts)
  // Pause/Ban on brand-new models: Early Access versions → EA tab (indicator only).
  // Non-EA → Missing tag-skip. Never hide Updates for an already-owned model.
  if (policyHit && !isOwnedModel) {
    const versions = model.modelVersions ?? []
    let deferredEa = false
    for (const version of versions) {
      if (tryDeferEarlyAccess(version)) deferredEa = true
    }
    if (!deferredEa) {
      const version = versions[0]
      const domain = downloadDomainForModel(model, client.getDomain())
      inventory.recordTagSkipReview({
        modelId: model.id,
        versionId: version?.id,
        modelName: model.name,
        modelType: model.type,
        author: model.creator?.username || '',
        baseModel: version?.baseModel || '',
        previewUrl: resolveModelPreviewUrl(model),
        pageUrl: getModelPageUrl(domain, model.id, version?.id),
        sourceDomain: domain,
        tags: model.tags ?? [],
        blockedTag: policyHit.policyTag,
        matchedModelTag: policyHit.modelTag,
        policy: policyHit.kind,
        ...pickVersionStats(version)
      })
    } else {
      inventory.removeTagSkipReview(model.id)
    }
    return
  }

  const tryQueue = (version: CivitaiModelVersion, label: ActivityMessage): boolean => {
    if (inventory.isForgotten(model.id, version.id)) return false
    if (!options.queueEnabled) return false
    if (model.id <= 0 || version.id <= 0) return false
    {
      const s = getSettings()
      if (
        !inventory.isTagSkipAllowed(model.id) &&
        modelHasPolicyTag(civitaiTags, s.hiddenTags, s.bannedTags, getTagPolicyOptions())
      ) {
        return false
      }
    }
    if (inventory.isModelDownloadBlocked(model.id)) return false
    if (inventory.isMissingUnavailable(model.id)) return false
    if (inventory.hasVersion(version.id)) return false
    if (modelVersionAccess(model, version).isEarlyAccess) return false
    if (inventory.getDeferredDownload(version.id)) {
      result.upToDate++
      return false
    }
    if (downloadQueue.hasActiveItem(version.id)) return false
    if (options.requireTagMatch && !matchedUsedTag) return false

    const activeTag = options.requireTagMatch ? (matchedUsedTag ?? '') : ''
    const { routingTag } = resolveModelRoutingTag(
      civitaiTags,
      activeTag,
      ctx.tagRules,
      version.baseModel
    )

    const id = downloadQueue.enqueue(
      {
        modelId: model.id,
        versionId: version.id,
        routingTag: routingTag || undefined,
        sourceDomain: downloadDomainForModel(model, client.getDomain())
      },
      {
        modelName: model.name,
        versionName: version.name,
        previewUrl: resolveVersionPreviewUrl(model, version.id),
        routingTag,
        modelType: model.type,
        baseModel: version.baseModel,
        author: model.creator?.username,
        civitaiTags,
        nsfw: model.nsfw,
        nsfwLevel: model.nsfwLevel,
        manual: options.markManual === true
      }
    )
    if (!id) return false
    result.queued++
    logModelEvent(options, rule.id, 'info', label, model, version)
    return true
  }

  // Brand-new model (not in library): all same-base (or rule-matching) versions.
  if (knownVersions.length === 0) {
    const versions = pickVersionsForNewModel(model, ruleBases, ctx.snapshot.versionIds)
    if (!versions.length) return

    let offered = 0
    for (const version of versions) {
      if (ctx.snapshot.versionIds.has(version.id) || inventory.hasVersion(version.id)) continue
      if (inventory.isForgotten(model.id, version.id)) continue
      if (ctx.pendingVersionIds.has(version.id)) continue
      if (downloadQueue.hasActiveItem(version.id)) continue
      if (inventory.getDeferredDownload(version.id)) {
        result.upToDate++
        continue
      }

      const newModelSkipReason = (): ActivityMessageCode | null => {
        if (model.id <= 0 || version.id <= 0) return 'whyInvalidId'
        {
          const s = getSettings()
          if (
            !inventory.isTagSkipAllowed(model.id) &&
            modelHasPolicyTag(civitaiTags, s.hiddenTags, s.bannedTags, getTagPolicyOptions())
          ) {
            return 'whyBlockedTag'
          }
        }
        if (inventory.isModelDownloadBlocked(model.id)) return 'whyBanned'
        if (inventory.isMissingUnavailable(model.id)) return 'whyUnavailable'
        if (inventory.hasVersion(version.id)) return 'whyInLibrary'
        if (modelVersionAccess(model, version).isEarlyAccess) return 'whyEarlyAccess'
        if (inventory.getDeferredDownload(version.id)) return 'whyAwaitingAccess'
        if (downloadQueue.hasActiveItem(version.id)) return 'whyInDownloadList'
        if (options.requireTagMatch && !matchedUsedTag) return 'whyNoMatchingTag'
        return null
      }

      const why = newModelSkipReason()
      if (tryDeferEarlyAccess(version)) continue
      if (
        tryQueue(
          version,
          options.requireTagMatch
            ? activityPart('queuedModelTag', { name: model.name, version: version.name, tag: matchedUsedTag ?? '' })
            : activityPart('queuedModel', { name: model.name, version: version.name })
        )
      ) {
        offered++
        if (offered === 1) result.newModels++
        else result.newVersions++
        continue
      }
      if (!why) {
        // Auto-download off — still a downloadable find for Browse / Queue all.
        offered++
        if (offered === 1) result.newModels++
        else result.newVersions++
        logModelEvent(options, rule.id, 'info', activityPart('newModelFound', { name: model.name }), model, version)
      } else {
        logModelEvent(
          options,
          rule.id,
          'info',
          activityPart('newModelFoundWhy', { name: model.name, why: activityPart(why) }),
          model,
          version
        )
      }
    }
    if (!offered) result.upToDate++
    return
  }

  // Owned model: all missing versions matching owned (+ rule) base models.
  // Live ban check — snapshot can be stale if user bans mid-scan / mid-harvest.
  if (
    ctx.snapshot.ignoredModelIds.has(model.id) ||
    inventory.isModelDownloadBlocked(model.id) ||
    inventory.isMissingUnavailable(model.id)
  ) {
    result.upToDate++
    return
  }
  const versions = pickNewVersionsForOwnedModel(
    model,
    knownVersions,
    ruleBases,
    ctx.snapshot.versionIds
  )
  if (!versions.length) {
    result.upToDate++
    return
  }
  if (inventory.isModelDownloadBlocked(model.id) || inventory.isMissingUnavailable(model.id)) {
    result.upToDate++
    return
  }

  let offered = 0
  for (const version of versions) {
    if (ctx.pendingVersionIds.has(version.id)) continue
    if (inventory.hasVersion(version.id)) continue
    if (inventory.isVersionAutoDownloadBlocked(version.id)) {
      // User skipped this version on Updates — do not re-offer.
      continue
    }
    // User already queued this update (e.g. Updates → Sync/Download) and it sits in Early access.
    if (inventory.getDeferredDownload(version.id)) {
      result.upToDate++
      continue
    }
    offered++
    result.newVersions++
    if (tryDeferEarlyAccess(version)) continue

    // Always list on Updates first. Auto-update used to tryQueue-and-skip-pending, so pack
    // siblings vanished from Updates whenever the download strip was purged — and Browse
    // showed them as brand-new models. Pending is the source of truth for "decide to update".
    const existing =
      knownVersions.find(
        (k) => normalizeBaseModel(k.baseModel) === normalizeBaseModel(version.baseModel)
      ) ?? knownVersions[0]
    const pending: PendingVersion = {
      modelId: model.id,
      modelName: model.name,
      versionId: version.id,
      versionName: version.name,
      baseModel: version.baseModel,
      author: model.creator?.username ?? '',
      previewUrl:
        resolveVersionPreviewUrl(model, version.id) ?? resolveModelPreviewUrl(model),
      existingFolder: existing.outputFolder,
      totalVersions: model.modelVersions?.length ?? undefined,
      modelType: model.type || undefined,
      nsfw: model.nsfw,
      nsfwLevel: model.nsfwLevel,
      civitaiTags: Array.isArray(model.tags)
        ? model.tags.filter((t): t is string => typeof t === 'string')
        : undefined,
      ...pickVersionStats(version),
      modelDescription: model.description,
      versionDescription: version.description
    }
    inventory.addPendingVersion(pending)
    ctx.pendingVersions.push(pending)
    ctx.pendingVersionIds.add(pending.versionId)
    ctx.onPendingChange?.([...ctx.pendingVersions])
    logModelEvent(options, rule.id, 'warn', activityPart('newVersionAvailable', { name: model.name, version: version.name }), model, version)

    const autoUpdateThis =
      options.includeNewVersions === true || inventory.isModelAutoUpdate(model.id)
    if (autoUpdateThis && !downloadQueue.hasActiveItem(version.id)) {
      tryQueue(version, activityPart('queuedNewVersion', { name: model.name, version: version.name }))
    }
  }
  if (!offered) result.upToDate++
}

export async function queueModelsFromPage(
  client: CivitaiClient,
  downloadQueue: DownloadQueue,
  rule: WatchRule,
  options: RuleQueueOptions,
  cursor?: string,
  pendingVersions: PendingVersion[] = [],
  onPendingChange?: (pending: PendingVersion[]) => void
): Promise<RulePageQueueResult> {
  const result: RulePageQueueResult = {
    queued: 0,
    newModels: 0,
    newVersions: 0,
    upToDate: 0,
    deferredEarlyAccess: 0,
    errors: [],
    pageModels: 0,
    sampleModels: [],
    rawModels: []
  }

  const filter = rule.contentFilter ?? getSettings().contentFilter
  const searchOpts = civitaiSearchParamsFromRule(rule)
  const apiCursor = sanitizeCrawlCursor(cursor) ?? undefined
  const keywords = parseRuleFilterTags(rule.query ?? '')
  const tagPrimary = !apiCursor && keywords.length > 0 ? apiTagSearchVariants(keywords[0])[0] : undefined

  let searchResult
  try {
    const scope: CrawlScopePart[] = []
    if (tagPrimary) scope.push({ kind: 'tag', value: tagPrimary })
    else if (rule.query?.trim()) scope.push({ kind: 'query', value: rule.query.trim().slice(0, 36) })
    if (searchOpts.sort) scope.push({ kind: 'sort', value: searchOpts.sort })
    if (rule.modelType) scope.push({ kind: 'modelType', value: rule.modelType })
    options.onFetchProgress?.({
      ruleId: rule.id,
      ruleName: rule.name,
      phase: 'fetching',
      domain: client.getDomain(),
      fetchPurpose: apiCursor ? 'catalog' : 'peek',
      ...crawlDetail(apiCursor ? 'searchingCatalog' : 'searching', {}, scope)
    })
    searchResult = await client.searchModels({
      query: tagPrimary ? undefined : rule.query || undefined,
      tag: tagPrimary,
      types: rule.modelType,
      baseModels: rule.baseModels || undefined,
      cursor: apiCursor,
      nsfw: apiNsfwParam(filter),
      earlyAccess: apiEarlyAccessParam(),
      sort: searchOpts.sort,
      period: searchOpts.period,
      username: searchOpts.username,
      checkpointType: searchOpts.checkpointType,
      // Own lane — never queue behind preview enrich / library polls (~1.25s each).
      pace: 'crawl'
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    result.errors.push(msg)
    options.log?.('error', activityMessage('apiSearchFailed', { error: msg }), rule.id)
    return result
  }

  let models = searchResult.items
  result.apiReturnCount = models.length
  const pageNumber = options.pageNumber
  // Yield so the status bar can leave "Waiting for Civitai…" — HTTP is already done (~1s).
  // Sync SQLite/queue work used to freeze the UI on that label for tens of seconds.
  options.onFetchProgress?.({
    ruleId: rule.id,
    ruleName: rule.name,
    phase: 'processing',
    pageNumber,
    domain: client.getDomain(),
    fetchPurpose: apiCursor ? 'catalog' : 'peek',
    ...crawlDetail('gotPage', { count: models.length })
  })
  await new Promise<void>((r) => setImmediate(r))

  models = await supplementRuleSearchWithTagVariants(client, rule, filter, models, {
    hasCursor: Boolean(apiCursor),
    pageNumber: apiCursor ? pageNumber : 1,
    domain: client.getDomain(),
    onProgress: options.onFetchProgress
  })
  models = models.filter((m) => matchesContentFilter(m.nsfw, filter))
  // Civitai query/tag search already scopes results — model.tags often omits the searched tag.
  result.pageModels = models.length
  result.rawModels = models

  // Queue / Updates / EA FIRST — start downloads as soon as anything is queued.
  // Browse card materialization used to run before this and delayed the pump by ~1 min.
  const ctx = createRuleQueueContext(pendingVersions, onPendingChange)
  const total = models.length
  let lastQueued = 0
  for (let i = 0; i < models.length; i++) {
    if (i === 0 || (i + 1) % 20 === 0 || i === total - 1) {
      const onPage = i + 1
      const pct = total > 0 ? Math.round((onPage / total) * 100) : 100
      options.onFetchProgress?.({
        ruleId: rule.id,
        ruleName: rule.name,
        phase: 'processing',
        pageNumber,
        domain: client.getDomain(),
        // Percent of this API page only (≤100 models). Cursor responses have no catalog totalItems.
        ...(total > 0 ? crawlDetail('checkingQueue', { pct }) : crawlDetail('noModelsOnPage'))
      })
      await new Promise<void>((r) => setImmediate(r))
    }
    processModel(client, downloadQueue, rule, options, ctx, result, models[i])
    if (result.queued > lastQueued) {
      lastQueued = result.queued
      startDownloadsIfQueued(downloadQueue, result.queued)
    }
  }

  options.onFetchProgress?.({
    ruleId: rule.id,
    ruleName: rule.name,
    phase: 'processing',
    pageNumber,
    domain: client.getDomain(),
    ...crawlDetail('buildingCards')
  })
  await new Promise<void>((r) => setImmediate(r))
  result.sampleModels = buildSampleModels(models, client, filter)

  result.nextCursor = resolveSearchNextCursor(searchResult.metadata)
  if (
    !result.nextCursor &&
    models.length > 0 &&
    models.length < (searchResult.metadata.pageSize ?? 100)
  ) {
    options.log?.('info', activityMessage('catalogEnd', { count: models.length }), rule.id)
  } else if (!result.nextCursor && models.length >= 100) {
    options.log?.('warn', activityMessage('paginationMaybeStuck', { count: models.length }), rule.id)
  }
  return result
}

function mergePageResults(
  peek: RulePageQueueResult | null,
  backfill: RulePageQueueResult
): RulePageQueueResult {
  if (!peek) return backfill
  const seen = new Set(backfill.sampleModels.map((m) => m.versionId))
  const extraSamples = peek.sampleModels.filter((m) => !seen.has(m.versionId))
  return {
    queued: peek.queued + backfill.queued,
    newModels: peek.newModels + backfill.newModels,
    newVersions: peek.newVersions + backfill.newVersions,
    upToDate: peek.upToDate + backfill.upToDate,
    deferredEarlyAccess: peek.deferredEarlyAccess + backfill.deferredEarlyAccess,
    errors: [...peek.errors, ...backfill.errors],
    pageModels: peek.pageModels + backfill.pageModels,
    sampleModels: [...extraSamples, ...backfill.sampleModels],
    rawModels: [...peek.rawModels, ...backfill.rawModels],
    nextCursor: backfill.nextCursor
  }
}

/**
 * Check page 1 (newest) when backfill cursor is past page 1, then advance backfill.
 * When no cursor yet, a single page-1 fetch covers both roles.
 */
export async function runDualRulePageCheck(
  client: CivitaiClient,
  downloadQueue: DownloadQueue,
  rule: WatchRule,
  options: RuleQueueOptions,
  backfillCursor: string | undefined,
  pendingVersions: PendingVersion[] = [],
  onPendingChange?: (pending: PendingVersion[]) => void,
  dualOptions: {
    forcePeek?: boolean
    respectPeekCooldown?: boolean
    skipBackfill?: boolean
    /** When true, never fetch the newest page alongside backfill (catalog walk). */
    skipPeek?: boolean
  } = {}
): Promise<{
  peek: RulePageQueueResult | null
  backfill: RulePageQueueResult
  combined: RulePageQueueResult
  peekSkipped?: boolean
  peekSkippedMs?: number
}> {
  const settings = getSettings()

  if (dualOptions.skipBackfill) {
    const respectCooldown = dualOptions.respectPeekCooldown === true
    const waitMs = respectCooldown
      ? msUntilNewestPeekAllowed(rule.id, settings.newestPeekIntervalMinutes, client.getDomain())
      : 0
    if (respectCooldown && waitMs > 0) {
      const empty: RulePageQueueResult = {
        queued: 0,
        newModels: 0,
        newVersions: 0,
        upToDate: 0,
        deferredEarlyAccess: 0,
        errors: [],
        pageModels: 0,
        sampleModels: [],
        rawModels: [],
        nextCursor: null
      }
      return {
        peek: null,
        backfill: empty,
        combined: empty,
        peekSkipped: true,
        peekSkippedMs: waitMs
      }
    }
    const page = await queueModelsFromPage(
      client,
      downloadQueue,
      rule,
      options,
      backfillCursor,
      pendingVersions,
      onPendingChange
    )
    markNewestPeek(rule.id, client.getDomain())
    return { peek: null, backfill: page, combined: page, peekSkipped: false, peekSkippedMs: 0 }
  }

  const hasBackfillCursor = Boolean(backfillCursor)
  const respectCooldown = dualOptions.respectPeekCooldown === true
  const waitMs = respectCooldown
    ? msUntilNewestPeekAllowed(rule.id, settings.newestPeekIntervalMinutes, client.getDomain())
    : 0
  const shouldPeek =
    !dualOptions.skipPeek &&
    hasBackfillCursor &&
    (dualOptions.forcePeek === true || !respectCooldown || waitMs <= 0)

  let peek: RulePageQueueResult | null = null
  let peekSkipped = false
  let peekSkippedMs = 0

  if (shouldPeek) {
    peek = await queueModelsFromPage(
      client,
      downloadQueue,
      rule,
      options,
      undefined,
      pendingVersions,
      onPendingChange
    )
    markNewestPeek(rule.id, client.getDomain())
  } else if (hasBackfillCursor && respectCooldown && waitMs > 0) {
    peekSkipped = true
    peekSkippedMs = waitMs
  }

  const backfill = await queueModelsFromPage(
    client,
    downloadQueue,
    rule,
    options,
    backfillCursor,
    pendingVersions,
    onPendingChange
  )

  return {
    peek,
    backfill,
    combined: mergePageResults(peek, backfill),
    peekSkipped,
    peekSkippedMs
  }
}

/** Start downloads if anything was queued; never blocks the caller. */
export function startDownloadsIfQueued(
  downloadQueue: DownloadQueue,
  queued: number,
  onStarted?: () => void
): void {
  if (queued <= 0) return
  if (!shouldCrawlAutoDownload()) return
  downloadQueue.start()
  onStarted?.()
}

/**
 * Browse saw an unowned version of a model you already own → list it on Updates only.
 * Cheap (SQLite upsert); no extra Civitai API. Optional auto-queue when Always update /
 * Settings auto-download owned versions is on.
 */
export function offerPendingFromBrowseCard(
  m: WatchRuleTestModel,
  options?: {
    downloadQueue?: DownloadQueue
    onOffered?: (pending: PendingVersion) => void
    log?: RuleQueueOptions['log']
    ruleId?: string
  }
): boolean {
  if (m.id <= 0 || m.versionId <= 0) return false
  if (inventory.hasVersion(m.versionId)) return false
  if (inventory.isVersionAutoDownloadBlocked(m.versionId)) return false
  if (inventory.isModelDownloadBlocked(m.id) || inventory.isMissingUnavailable(m.id)) return false
  const owned = inventory.getVersionsForModel(m.id)
  if (!owned.length) return false
  if (inventory.getDeferredDownload(m.versionId)) return false

  // Early access siblings belong on Early access, not Updates.
  if ((m.isEarlyAccess || isEarlyAccessActive(m.earlyAccessEndsAt)) && options?.downloadQueue) {
    const tagRules = getTagRules()
    const { routingTag } = resolveModelRoutingTag(m.tags ?? [], '', tagRules, m.baseModel)
    options.downloadQueue.deferEarlyAccess({
      modelId: m.id,
      versionId: m.versionId,
      modelName: m.name,
      versionName: m.versionName,
      modelType: m.type,
      routingTag,
      previewUrl: m.previewUrl,
      reason: formatEarlyAccessReason(m.earlyAccessEndsAt),
      earlyAccessEndsAt: m.earlyAccessEndsAt,
      civitaiTags: m.tags,
      downloadCount: m.downloadCount,
      thumbsUpCount: m.thumbsUpCount,
      baseModel: m.baseModel
    })
    return false
  }

  const existing = owned[0]
  const wasPending = inventory.hasPendingVersion(m.versionId)
  const pending: PendingVersion = {
    modelId: m.id,
    modelName: m.name,
    versionId: m.versionId,
    versionName: m.versionName || `v${m.versionId}`,
    baseModel: m.baseModel || existing.baseModel || '',
    author: m.creator || existing.author || '',
    previewUrl: m.previewUrl || existing.previewPath || undefined,
    existingFolder: existing.outputFolder || existing.routingTag || '',
    modelType: m.type || existing.modelType || undefined,
    nsfw: m.nsfw,
    nsfwLevel: m.nsfwLevel,
    civitaiTags: m.tags,
    downloadCount: m.downloadCount,
    thumbsUpCount: m.thumbsUpCount,
    modelDescription: m.modelDescription,
    versionDescription: m.versionDescription
  }
  inventory.addPendingVersion(pending)
  if (!wasPending) {
    options?.onOffered?.(pending)
    options?.log?.(
      'warn',
      activityMessage('newVersionAvailable', { name: m.name, version: pending.versionName }),
      options.ruleId,
      { modelId: m.id, versionId: m.versionId }
    )
  }

  const autoUpdateThis =
    getSettings().autoDownloadNewVersions === true || inventory.isModelAutoUpdate(m.id)
  const dq = options?.downloadQueue
  if (
    autoUpdateThis &&
    dq &&
    !m.isEarlyAccess &&
    !isEarlyAccessActive(m.earlyAccessEndsAt) &&
    !dq.hasActiveItem(m.versionId) &&
    shouldAutoQueue()
  ) {
    const tagRules = getTagRules()
    const { routingTag } = resolveModelRoutingTag(m.tags ?? [], '', tagRules, m.baseModel)
    dq.enqueue(
      {
        modelId: m.id,
        versionId: m.versionId,
        routingTag: routingTag || undefined,
        modelName: m.name,
        previewUrl: m.previewUrl
      },
      {
        modelType: m.type,
        civitaiTags: m.tags,
        baseModel: m.baseModel
      }
    )
  }

  return !wasPending
}

/** Queue Browse harvest models that are missing from Library — fills download pipeline.
 * Never queues Library (owned) cards. Owned-model siblings go to Updates via
 * `offerPendingFromBrowseCard` (not the download strip). */
export function queueEligibleTestModels(
  client: CivitaiClient,
  downloadQueue: DownloadQueue,
  models: WatchRuleTestModel[],
  options: Pick<RuleQueueOptions, 'requireTagMatch' | 'queueEnabled'> & {
    /** Refill after a settled download: stop reading the gallery once Harvest rows are at the cap. */
    stopWhenAutoFull?: boolean
  },
  log?: RuleQueueOptions['log'],
  rule?: WatchRule | null,
  onPendingOffered?: (pending: PendingVersion) => void
): number {
  const settings = getSettings()
  const pausedTags = settings.hiddenTags ?? []
  const bannedTags = settings.bannedTags ?? []
  const policyOpts = getTagPolicyOptions()
  const tagRules = getTagRules()
  // Harvest always has requireTagMatch=false — skip full-library SELECT * for used tags.
  const usedTags = options.requireTagMatch
    ? collectUsedTags(inventory.getAllVersions(), tagRules)
    : collectUsedTags([], tagRules)
  const tagSkipAllow = new Set(inventory.getTagSkipAllowlistIds())
  let queued = 0
  const skipped = {
    noVersion: 0,
    owned: 0,
    needsConfirm: 0,
    banned: 0,
    earlyAccess: 0,
    hiddenTag: 0,
    deferred: 0,
    inQueue: 0,
    noTagMatch: 0,
    noRuleMatch: 0
  }

  // The 10-row Harvest pipeline count walks the whole queue (thousands of rows); taken per card (thousands of cards
  // on a full pass) it costs seconds on the main thread. It is taken once and again only after a step that may add a row
  // while not full (a successful enqueue always). enqueue's own cap check stays the authority.
  let full = downloadQueue.autoPipelineFull()
  const recount = (): void => {
    full = downloadQueue.autoPipelineFull()
  }
  for (const m of models) {
    if (options.stopWhenAutoFull && full) break
    if (rule && !modelMatchesRuleKeywords(m, rule)) {
      skipped.noRuleMatch++
      continue
    }
    if (!m.versionId || m.versionId <= 0) {
      skipped.noVersion++
      continue
    }
    if (inventory.hasVersion(m.versionId)) {
      skipped.owned++
      continue
    }
    // User skipped this exact version on Updates — never auto-queue until Unskip.
    if (inventory.isVersionAutoDownloadBlocked(m.versionId)) {
      skipped.needsConfirm++
      continue
    }
    // Already own this model (any version) → Updates offer only (never Browse harvest queue).
    // One indexed row check, not every owned version's full record (per gallery card on each refill).
    if (m.id > 0 ? inventory.isModelOwned(m.id) : inventory.getVersionsForModel(m.id).length > 0) {
      skipped.needsConfirm++
      offerPendingFromBrowseCard(m, {
        downloadQueue,
        onOffered: onPendingOffered,
        log,
        ruleId: rule?.id
      })
      if (!full) recount()
      continue
    }
    if (m.isBanned || inventory.isModelDownloadBlocked(m.id) || inventory.isMissingUnavailable(m.id)) {
      skipped.banned++
      continue
    }
    // Early Access first — pause/ban are indicators on EA, not Missing diversions.
    if (m.isEarlyAccess || isEarlyAccessActive(m.earlyAccessEndsAt)) {
      skipped.earlyAccess++
      if (
        !inventory.getDeferredDownload(m.versionId) &&
        !downloadQueue.hasActiveItem(m.versionId)
      ) {
        const matchedUsedTag = findFirstUsedTag(m.tags ?? [], usedTags)
        if (!options.requireTagMatch || matchedUsedTag) {
          const activeTag = options.requireTagMatch ? (matchedUsedTag ?? '') : ''
          const { routingTag } = resolveModelRoutingTag(
            m.tags ?? [],
            activeTag,
            tagRules,
            m.baseModel
          )
          if (
            downloadQueue.deferEarlyAccess({
              modelId: m.id,
              versionId: m.versionId,
              modelName: m.name,
              modelType: m.type,
              routingTag,
              previewUrl: m.previewUrl,
              reason: formatEarlyAccessReason(m.earlyAccessEndsAt),
              earlyAccessEndsAt: m.earlyAccessEndsAt,
              civitaiTags: m.tags,
              downloadCount: m.downloadCount,
              thumbsUpCount: m.thumbsUpCount,
              baseModel: m.baseModel
            })
          ) {
            inventory.removeTagSkipReview(m.id)
          }
          if (!full) recount()
        }
      }
      continue
    }
    // Pause/Ban tags → Missing only for non-EA public models.
    const policyHit =
      !tagSkipAllow.has(m.id) && firstPolicyMatch(m.tags ?? [], pausedTags, bannedTags, policyOpts)
    if (policyHit) {
      inventory.recordTagSkipReview({
        modelId: m.id,
        versionId: m.versionId,
        modelName: m.name,
        modelType: m.type,
        author: m.creator || '',
        baseModel: m.baseModel || '',
        previewUrl: m.previewUrl,
        pageUrl: m.pageUrl || getModelPageUrl(m.sourceDomain ?? client.getDomain(), m.id, m.versionId),
        sourceDomain: m.sourceDomain ?? client.getDomain(),
        tags: m.tags ?? [],
        blockedTag: policyHit.policyTag,
        matchedModelTag: policyHit.modelTag,
        policy: policyHit.kind,
        downloadCount: m.downloadCount,
        thumbsUpCount: m.thumbsUpCount
      })
      skipped.hiddenTag++
      continue
    }
    if (inventory.getDeferredDownload(m.versionId)) {
      skipped.deferred++
      continue
    }
    if (downloadQueue.hasActiveItem(m.versionId)) {
      skipped.inQueue++
      continue
    }

    if (!options.queueEnabled) continue
    // Full pipeline: enqueue would return '' at its cap check with no side effect for this auto row.
    if (full) continue

    const matchedUsedTag = findFirstUsedTag(m.tags ?? [], usedTags)
    if (options.requireTagMatch && !matchedUsedTag) {
      skipped.noTagMatch++
      continue
    }

    const activeTag = options.requireTagMatch ? (matchedUsedTag ?? '') : ''
    const { routingTag } = resolveModelRoutingTag(m.tags ?? [], activeTag, tagRules, m.baseModel)

    const id = downloadQueue.enqueue(
      {
        modelId: m.id,
        versionId: m.versionId,
        routingTag: routingTag || undefined,
        sourceDomain: m.sourceDomain ?? client.getDomain()
      },
      {
        modelName: m.name,
        previewUrl: m.previewUrl,
        routingTag,
        modelType: m.type,
        baseModel: m.baseModel,
        author: m.creator,
        civitaiTags: m.tags,
        fileSizeBytes: m.fileSizeBytes,
        nsfw: m.nsfw,
        nsfwLevel: m.nsfwLevel,
        manual: false
      }
    )
    if (!id) continue
    recount()
    queued++
    log?.('info', activityMessage('queuedName', { name: m.name }), rule?.id)
  }

  const missing = models.length - skipped.owned - skipped.noVersion
  void missing

  return queued
}

/** Poll one Civitai model by ID — single GET /models/{id} (all versions in response). */
export async function queuePinnedModel(
  client: CivitaiClient,
  downloadQueue: DownloadQueue,
  rule: WatchRule,
  options: RuleQueueOptions,
  pendingVersions: PendingVersion[] = [],
  onPendingChange?: (pending: PendingVersion[]) => void
): Promise<RulePageQueueResult> {
  const result: RulePageQueueResult = {
    queued: 0,
    newModels: 0,
    newVersions: 0,
    upToDate: 0,
    deferredEarlyAccess: 0,
    errors: [],
    pageModels: 0,
    sampleModels: [],
    rawModels: [],
    nextCursor: null
  }

  const modelId = rule.modelId
  if (!modelId || modelId <= 0) {
    result.errors.push('No model ID set on rule')
    return result
  }

  const filter = rule.contentFilter ?? getSettings().contentFilter

  try {
    const model = await client.getModel(modelId)
    result.pageModels = 1
    result.rawModels = [model]
    result.sampleModels = buildSampleModels([model], client, filter)

    const ctx = createRuleQueueContext(pendingVersions, onPendingChange)
    processModel(client, downloadQueue, rule, options, ctx, result, model)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    result.errors.push(msg)
    options.log?.('error', activityMessage('modelPollFailed', { modelId, error: msg }), rule.id)
  }

  return result
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isNotFoundError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return msg.includes('404')
}

/** Prefer domain from the most recently downloaded version per model. */
function libraryDomainByModelId(): Map<number, CivitaiDomain> {
  const map = new Map<number, CivitaiDomain>()
  const versions = [...inventory.getAllVersions()].sort((a, b) =>
    b.downloadedAt.localeCompare(a.downloadedAt)
  )
  for (const v of versions) {
    if (!map.has(v.modelId)) {
      map.set(v.modelId, v.civitaiDomain ?? 'com')
    }
  }
  return map
}

async function fetchLibraryModel(
  pool: CivitaiClientPool,
  modelId: number,
  preferredDomain: CivitaiDomain
): Promise<{ model: CivitaiModel; domain: CivitaiDomain }> {
  // Library Updates poll must NOT use the crawl lane — that blocked Browse catalog pages
  // for 10–30s behind Early-Access / version checks ("prior Civitai search still running").
  const pace = { pace: 'background' as const }
  const client = pool.forDomain(preferredDomain)
  try {
    return { model: await client.getModel(modelId, pace), domain: preferredDomain }
  } catch (err) {
    if (!isNotFoundError(err) || pool.getSetting() !== 'both') throw err
    const alt: CivitaiDomain = preferredDomain === 'com' ? 'red' : 'com'
    return { model: await pool.forDomain(alt).getModel(modelId, pace), domain: alt }
  }
}

function libraryCheckRule(model: CivitaiModel, baseModels = ''): WatchRule {
  const modelType = model.type?.toUpperCase() === 'CHECKPOINT' ? 'Checkpoint' : 'LORA'
  const settings = getSettings()
  return {
    id: 'library-version-check',
    name: 'Library',
    enabled: true,
    query: '',
    baseModels,
    modelType,
    contentFilter: settings.contentFilter,
    autoDownloadNew: false
  }
}

interface LibraryVersionScanOptions {
  onProgress?: (current: number, total: number, modelName: string) => void
  log?: RuleQueueOptions['log']
  /** When true (manual Check again), ignore per-model cooldown and re-poll everything. */
  force?: boolean
}

/** Background polls skip models checked within this window (per modelId). */
const LIBRARY_VERSION_CHECK_COOLDOWN_MS = 45 * 60 * 1000 // 45 minutes — catch new versions quickly
/** Cap API calls per background sweep so Harvest / downloads stay responsive. */
const LIBRARY_VERSION_CHECK_BATCH = 50

function libraryCooldownLabel(): ActivityMessage {
  const mins = Math.round(LIBRARY_VERSION_CHECK_COOLDOWN_MS / 60_000)
  if (mins < 120) return activityPart('cooldownMinutes', { count: mins })
  const hours = Math.round(mins / 60)
  return activityPart('cooldownHours', { count: hours })
}

function allowedBaseModelsFromRules(): Set<string> | null {
  const bases = new Set<string>()
  for (const rule of getWatchRules().filter((r) => r.enabled)) {
    for (const part of rule.baseModels.split(/[,|]/)) {
      const b = part.trim().toLowerCase()
      if (b) bases.add(b)
    }
  }
  return bases.size > 0 ? bases : null
}

export async function scanOwnedModelsForNewVersions(
  pool: CivitaiClientPool,
  downloadQueue: DownloadQueue,
  pendingVersions: PendingVersion[] = [],
  onPendingChange?: (pending: PendingVersion[]) => void,
  options: LibraryVersionScanOptions = {}
): Promise<{
  modelsChecked: number
  modelsSkipped: number
  newVersions: number
  upToDate: number
  errors: string[]
}> {
  const snapshot = inventory.buildInventorySnapshot()
  const domainByModel = libraryDomainByModelId()
  const tagRules = getTagRules()
  const modelIds = [
    ...new Set(
      inventory
        .getAllVersions()
        .filter(
          (v) =>
            v.modelId > 0 &&
            !snapshot.ignoredModelIds.has(v.modelId) &&
            !isLocalInventoryRecord(v) &&
            !isCustomAssignmentInventoryRecord(v, tagRules)
        )
        .map((v) => v.modelId)
    )
  ].filter((id) => !inventory.isModelDownloadBlocked(id) && !inventory.isMissingUnavailable(id))

  const allowedBases = allowedBaseModelsFromRules()
  const ruleBaseModelsStr = allowedBases ? [...allowedBases].join(',') : ''
  const scopedModelIds = allowedBases
    ? modelIds.filter((id) =>
        inventory.getVersionsForModel(id).some((v) => allowedBases.has(v.baseModel.toLowerCase()))
      )
    : modelIds

  const dueAll = options.force
    ? scopedModelIds
    : inventory.filterModelsDueForVersionCheck(scopedModelIds, LIBRARY_VERSION_CHECK_COOLDOWN_MS)
  const dueModelIds = options.force ? dueAll : dueAll.slice(0, LIBRARY_VERSION_CHECK_BATCH)
  const modelsSkipped = scopedModelIds.length - dueModelIds.length
  const deferredMore = !options.force && dueAll.length > dueModelIds.length

  const result = {
    modelsChecked: 0,
    modelsSkipped,
    newVersions: 0,
    upToDate: 0,
    errors: [] as string[]
  }
  if (!dueModelIds.length) {
    options.log?.(
      'info',
      modelsSkipped
        ? activityMessage('libraryCheckAllRecent', { count: modelsSkipped, cooldown: libraryCooldownLabel() })
        : activityMessage('libraryCheckNoScope')
    )
    return result
  }

  const comCount = dueModelIds.filter((id) => (domainByModel.get(id) ?? 'com') === 'com').length
  const redCount = dueModelIds.length - comCount
  const skipNote = modelsSkipped
    ? activityPart('libraryCheckPlanSkipped', { count: modelsSkipped })
    : options.force
      ? activityPart('libraryCheckPlanManual')
      : ''
  const batched = deferredMore && !options.force
  options.log?.(
    'info',
    activityMessage(batched ? 'libraryCheckPlanBatch' : 'libraryCheckPlan', {
      count: dueModelIds.length,
      base: allowedBases ? activityPart('libraryCheckPlanBase') : '',
      skip: skipNote,
      ...(batched ? { due: dueModelIds.length, all: dueAll.length } : {}),
      com: comCount,
      comLabel: domainLabel('com'),
      red: redCount,
      redLabel: domainLabel('red')
    })
  )

  const autoNv = getSettings().autoDownloadNewVersions === true
  const queueOpts: RuleQueueOptions = {
    // Allow per-model auto-update even when global auto-download is off.
    queueEnabled: shouldAutoQueue(),
    requireTagMatch: false,
    includeNewVersions: autoNv,
    log: options.log
  }

  const ctx = createRuleQueueContext(pendingVersions, onPendingChange)
  const total = dueModelIds.length

  for (let i = 0; i < dueModelIds.length; i++) {
    const modelId = dueModelIds[i]
    if (inventory.isModelDownloadBlocked(modelId) || inventory.isMissingUnavailable(modelId)) {
      result.modelsChecked++
      continue
    }
    let modelName = `#${modelId}`
    const preferredDomain = domainByModel.get(modelId) ?? 'com'
    try {
      const { model, domain } = await fetchLibraryModel(pool, modelId, preferredDomain)
      modelName = model.name
      options.onProgress?.(i + 1, total, modelName)

      const pageResult: RuleQueueResult = {
        queued: 0,
        newModels: 0,
        newVersions: 0,
        upToDate: 0,
        deferredEarlyAccess: 0,
        errors: []
      }
      processModel(
        pool.forDomain(domain),
        downloadQueue,
        libraryCheckRule(model, ruleBaseModelsStr),
        queueOpts,
        ctx,
        pageResult,
        model
      )
      inventory.markLibraryVersionChecked(modelId)
      result.newVersions += pageResult.newVersions
      result.upToDate += pageResult.upToDate
      result.errors.push(...pageResult.errors)
      result.modelsChecked++

      if (i + 1 === total) {
        options.log?.('info', activityMessage('libraryCheckProgress', { done: total, total }))
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      result.errors.push(`Model ${modelId}: ${msg}`)
      options.log?.('error', activityMessage('libraryCheckModelFailed', { name: modelName, domain: domainLabel(preferredDomain), error: msg }))
      result.modelsChecked++
      // Do not mark checked on failure — allow retry on next sweep.
    }

    if (i + 1 < dueModelIds.length) await sleep(150)
  }

  return result
}

/**
 * After owning a new file, immediately offer every other matching-base version
 * on that Civitai model page to Updates (pack siblings + true newer versions).
 */
export async function offerNewVersionsForOwnedModel(
  pool: CivitaiClientPool,
  downloadQueue: DownloadQueue,
  modelId: number,
  pendingVersions: PendingVersion[],
  onPendingChange?: (pending: PendingVersion[]) => void,
  options: {
    preferredDomain?: CivitaiDomain
    log?: RuleQueueOptions['log']
  } = {}
): Promise<{ newVersions: number; upToDate: number; error?: string }> {
  if (modelId <= 0) return { newVersions: 0, upToDate: 0 }
  if (inventory.isModelDownloadBlocked(modelId) || inventory.isMissingUnavailable(modelId)) {
    return { newVersions: 0, upToDate: 0 }
  }
  const preferred = options.preferredDomain ?? 'com'
  try {
    const { model, domain } = await fetchLibraryModel(pool, modelId, preferred)
    const allowedBases = allowedBaseModelsFromRules()
    const ruleBaseModelsStr = allowedBases ? [...allowedBases].join(',') : ''
    const autoNv = getSettings().autoDownloadNewVersions === true
    const queueOpts: RuleQueueOptions = {
      queueEnabled: shouldAutoQueue(),
      requireTagMatch: false,
      includeNewVersions: autoNv,
      log: options.log
    }
    const ctx = createRuleQueueContext(pendingVersions, onPendingChange)
    const pageResult: RuleQueueResult = {
      queued: 0,
      newModels: 0,
      newVersions: 0,
      upToDate: 0,
      deferredEarlyAccess: 0,
      errors: []
    }
    processModel(
      pool.forDomain(domain),
      downloadQueue,
      libraryCheckRule(model, ruleBaseModelsStr),
      queueOpts,
      ctx,
      pageResult,
      model
    )
    inventory.markLibraryVersionChecked(modelId)
    return { newVersions: pageResult.newVersions, upToDate: pageResult.upToDate }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    options.log?.('error', activityMessage('versionCheckFailed', { modelId, error: msg }))
    return { newVersions: 0, upToDate: 0, error: msg }
  }
}
