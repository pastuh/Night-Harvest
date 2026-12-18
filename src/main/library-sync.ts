import { access, readdir, readFile, stat, writeFile } from 'fs/promises'
import { basename, dirname, join } from 'path'
import type { CivitaiClientPool } from '../shared/civitai-client-pool'
import type { CivitaiModel, InventoryRecord, LibrarySyncProgress, TagFolderRule } from '../shared/types'
import { busyAction, type BusyActionCode } from '../shared/busy-action'
import * as inventory from './inventory'
import { importModelsFromDisk } from './disk-import'
import { fetchFirstWorkingPreview } from './preview-fetch'
import { resolvePreviewsForModelWithFallback } from './preview-enrich'
import { buildSwarmJson, buildUsageHint, hasHardcodedLoraStrengthHint, normalizeSwarmResolutionFields } from './swarm-json'
import { normalizeModelResolution } from '../shared/model-resolution'
import {
  checkConfiguredOutputFoldersReachable,
  safePathExistsAsync
} from './output-paths'
import { backfillCivitaiIdentityFiles, invalidateIdentityBackfillCache } from './backfill-civitai-ids'
import { getTagRules } from './settings-store'
import { isCustomAssignmentInventoryRecord } from '../shared/tag-routing'
import { isLocalInventoryRecord } from '../shared/local-inventory'

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

function pathsForSlug(record: InventoryRecord, slug: string, ext: string): InventoryRecord {
  const folder = record.outputFolder
  return {
    ...record,
    slug,
    modelPath: join(folder, `${slug}.${ext}`),
    previewPath: join(folder, `${slug}.preview.jpg`),
    swarmPath: join(folder, `${slug}.swarm.json`)
  }
}

async function tryRepairRecordPaths(record: InventoryRecord): Promise<InventoryRecord | null> {
  const modelExists = await safePathExistsAsync(record.modelPath)
  if (modelExists === 'unreachable') return null
  if (modelExists) return null
  const folderExists = await safePathExistsAsync(record.outputFolder)
  if (folderExists !== true) return null

  const ext = basename(record.modelPath).includes('.')
    ? basename(record.modelPath).split('.').pop()!
    : 'safetensors'

  const bySlug = join(record.outputFolder, `${record.slug}.${ext}`)
  if (await safePathExistsAsync(bySlug) === true) return pathsForSlug(record, record.slug, ext)

  const expectedTitle = `${record.modelName} - ${record.versionName}`
  let entries: string[]
  try {
    entries = await readdir(record.outputFolder)
  } catch {
    return null
  }

  for (const name of entries) {
    if (!name.endsWith(`.${ext}`)) continue
    const slug = name.slice(0, -(ext.length + 1))
    const modelPath = join(record.outputFolder, name)
    const swarmPath = join(record.outputFolder, `${slug}.swarm.json`)
    if (await safePathExistsAsync(swarmPath) !== true) continue
    try {
      const swarm = JSON.parse(await readFile(swarmPath, 'utf-8')) as Record<string, unknown>
      const title = typeof swarm['modelspec.title'] === 'string' ? swarm['modelspec.title'] : ''
      if (title === expectedTitle || title.includes(record.versionName)) {
        return pathsForSlug(record, slug, ext)
      }
    } catch {
      /* skip */
    }
  }

  return null
}

/** Fix DB paths when files were renamed on disk but inventory still points elsewhere. */
export async function repairBrokenInventoryPaths(): Promise<number> {
  let repaired = 0
  for (const record of inventory.getAllVersions()) {
    const fixed = await tryRepairRecordPaths(record)
    // A Forget may have started during the disk checks: leave its rows to Forget.
    if (fixed && !inventory.isForgetBlocked(fixed.modelId, fixed.versionId)) {
      inventory.addVersion(fixed)
      repaired++
    }
  }
  return repaired
}

export function resetLibraryDiskSyncCache(): void {
  lastDiskSyncAt = 0
  lastFullImportAt = 0
}

/** Re-download preview.jpg for on-disk models missing a preview image; backfill missing ratings. */
export async function repairMissingPreviews(
  pool: CivitaiClientPool,
  records: InventoryRecord[],
  maxRepairs = Infinity,
  onProgress?: (p: LibrarySyncProgress) => void,
  signal?: AbortSignal
): Promise<{ repairedPreviews: number; repairedRatings: number; cancelled?: boolean }> {
  let repairedPreviews = 0
  let repairedRatings = 0
  const total = records.length
  const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
  const tagRules = getTagRules()

  const needsRating = (record: InventoryRecord): boolean =>
    record.isNsfw === undefined || record.nsfwLevel === undefined

  const skipCivitaiApi = (record: InventoryRecord): boolean =>
    isCustomAssignmentInventoryRecord(record, tagRules) ||
    isLocalInventoryRecord(record) ||
    record.modelId <= 0 ||
    record.versionId <= 0

  const backfillRating = async (
    record: InventoryRecord,
    model?: CivitaiModel
  ): Promise<boolean> => {
    let changed = false
    try {
      const client = pool.forDomain(record.civitaiDomain ?? pool.primaryDomain())
      const fetched = model ?? (await client.getModel(record.modelId))
      const version = fetched.modelVersions?.find((v) => v.id === record.versionId)
      const primaryFile =
        version?.files?.find((f) => f.type === 'Model') ?? version?.files?.[0]
      if (!record.primaryFileName?.trim() && primaryFile?.name?.trim()) {
        inventory.patchVersionPrimaryFileName(record.versionId, primaryFile.name)
        changed = true
      }
      if (!needsRating(record)) return changed
      const patch: { isNsfw?: boolean; nsfwLevel?: number } = {}
      if (record.isNsfw === undefined && fetched.nsfw !== undefined) {
        patch.isNsfw = Boolean(fetched.nsfw)
      }
      if (record.nsfwLevel === undefined && fetched.nsfwLevel !== undefined) {
        patch.nsfwLevel = fetched.nsfwLevel
      }
      if (!Object.keys(patch).length) return changed
      inventory.patchVersionFileMeta(record.versionId, patch)
      return true
    } catch {
      return changed
    }
  }

  if (total > 0) {
    onProgress?.({
      phase: 'preview',
      current: 0,
      total,
      modelName: records[0]?.modelName ?? '…',
      ...busyAction('previewStart')
    })
  }

  for (let i = 0; i < records.length; i++) {
    if (signal?.aborted) return { repairedPreviews, repairedRatings, cancelled: true }
    if (i > 0 && i % 16 === 0) await yieldToEventLoop()
    const record = records[i]
    // Forgotten or being forgotten: no Civitai lookup, no new preview / swarm and no row update. A Forget that starts
    // during the two writes below can still leave those files behind.
    const forgetting = (): boolean => inventory.isForgetBlocked(record.modelId, record.versionId)
    if (forgetting()) continue
    const report = (code: BusyActionCode) =>
      onProgress?.({
        phase: 'preview',
        current: i + 1,
        total,
        modelName: record.modelName,
        ...busyAction(code)
      })

    if (!(await pathExists(record.modelPath))) {
      report('modelFileMissing')
      continue
    }

    if (skipCivitaiApi(record)) {
      report('skippedLocal')
      continue
    }

    const previewMissing =
      !record.previewPath ||
      (await stat(record.previewPath).then((info) => info.size < 128, () => true))
    // The saved preview is canonical. A missing Swarm thumbnail must not cause a
    // remote cover lookup/download when the preview file is already present.
    if (!previewMissing) {
      if (needsRating(record)) {
        report('fetchingRating')
        if (await backfillRating(record)) {
          repairedRatings++
          report('ratingUpdated')
        } else {
          report('previewOk')
        }
      } else {
        report('previewOk')
      }
      continue
    }

    if (repairedPreviews >= maxRepairs) {
      if (needsRating(record)) {
        report('fetchingRating')
        if (await backfillRating(record)) {
          repairedRatings++
          report('ratingUpdatedLimit')
        } else {
          report('repairSkippedLimit')
        }
      } else {
        report('repairSkippedLimit')
      }
      continue
    }

    report('downloadingPreview')
    try {
      const resolved = await resolvePreviewsForModelWithFallback(
        pool,
        record.modelId,
        record.versionId,
        record.civitaiDomain,
        undefined,
        'all',
        { nsfw: record.isNsfw, nsfwLevel: record.nsfwLevel },
        true
      )
      if (!resolved.previewUrls.length) {
        if (await backfillRating(record)) {
          repairedRatings++
          report('ratingUpdatedNoUrls')
        } else {
          report('noPreviewUrls')
        }
        continue
      }

      const preview = await fetchFirstWorkingPreview(resolved.previewUrls)
      if (!preview) {
        if (await backfillRating(record)) {
          repairedRatings++
          report('ratingUpdatedDownloadFailed')
        } else {
          report('previewDownloadFailed')
        }
        continue
      }

      const client = pool.forDomain(record.civitaiDomain ?? pool.primaryDomain())
      const model = await client.getModel(record.modelId)
      const version =
        model.modelVersions.find((v) => v.id === record.versionId) ?? model.modelVersions[0]
      if (!version) {
        if (await backfillRating(record, model)) {
          repairedRatings++
          report('ratingUpdatedNoVersion')
        } else {
          report('versionNotFound')
        }
        continue
      }

      if (forgetting()) continue
      const previewPath = join(dirname(record.modelPath), `${record.slug}.preview.jpg`)
      await writeFile(previewPath, preview.buffer)

      const swarmPath =
        record.swarmPath || join(dirname(record.modelPath), `${record.slug}.swarm.json`)
      const sourceUrl = client.getModelPageUrl(model.id, record.versionId)
      const swarm = buildSwarmJson(model, version, sourceUrl, preview.base64, preview.mime)
      await writeFile(swarmPath, JSON.stringify(swarm, null, 2), 'utf-8')

      if (forgetting()) continue
      inventory.addVersion({ ...record, previewPath, swarmPath })
      repairedPreviews++
      if (await backfillRating(record, model)) repairedRatings++
      report('previewRestored')
    } catch {
      if (await backfillRating(record)) {
        repairedRatings++
        report('ratingUpdatedRepairFailed')
      } else {
        report('previewRepairFailed')
      }
    }
  }

  return { repairedPreviews, repairedRatings }
}

/**
 * Repair invalid resolution fields locally and old invented LoRA usage hints via Civitai.
 */
export async function repairHardcodedSwarmUsageHints(
  pool: CivitaiClientPool,
  records: InventoryRecord[],
  onProgress?: (p: LibrarySyncProgress) => void,
  signal?: AbortSignal
): Promise<{ repaired: number; checked: number; failed: number; cancelled?: boolean }> {
  const tagRules = getTagRules()
  let resolutionsRepaired = 0
  const candidates: InventoryRecord[] = []
  for (let i = 0; i < records.length; i++) {
    if (signal?.aborted) return { repaired: resolutionsRepaired, checked: i, failed: 0, cancelled: true }
    if (i % 8 === 0) await new Promise<void>(resolve => setImmediate(resolve))
    const r = records[i]
    if (!r.modelId || r.modelId <= 0 || !r.versionId || r.versionId <= 0) continue
    if (isCustomAssignmentInventoryRecord(r, tagRules) || isLocalInventoryRecord(r)) continue
    if (!r.swarmPath || await safePathExistsAsync(r.swarmPath) !== true) continue
    try {
      const swarm = JSON.parse(await readFile(r.swarmPath, 'utf-8')) as Record<string, unknown>
      if (normalizeSwarmResolutionFields(swarm, r.trainingResolution)) {
        await writeFile(r.swarmPath, JSON.stringify(swarm, null, 2), 'utf-8')
        resolutionsRepaired++
      }
      const hint =
        typeof swarm['modelspec.usage_hint'] === 'string' ? swarm['modelspec.usage_hint'] : ''
      if (hasHardcodedLoraStrengthHint(hint)) candidates.push(r)
    } catch {
      /* Leave unreadable or malformed sidecars unchanged. */
    }
    onProgress?.({ phase: 'metadata', current: i + 1, total: records.length,
      modelName: r.modelName, ...busyAction('checkingSwarm') })
  }

  const total = candidates.length
  let repaired = resolutionsRepaired
  let failed = 0
  const modelCache = new Map<string, CivitaiModel>()
  const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

  if (total === 0) {
    onProgress?.({
      phase: 'metadata',
      current: 0,
      total: 1,
      modelName: '…',
      ...busyAction(resolutionsRepaired ? 'swarmResolutionRepaired' : 'swarmChecked')
    })
    return { repaired, checked: records.length, failed: 0 }
  }

  onProgress?.({
    phase: 'metadata',
    current: 0,
    total,
    modelName: candidates[0]?.modelName ?? '…',
    ...busyAction('fixingUsageHints', { total })
  })

  for (let i = 0; i < candidates.length; i++) {
    if (signal?.aborted) return { repaired, checked: i, failed, cancelled: true }
    if (i > 0 && i % 8 === 0) await yieldToEventLoop()
    const record = candidates[i]
    const report = (code: BusyActionCode) =>
      onProgress?.({
        phase: 'metadata',
        current: i + 1,
        total,
        modelName: record.modelName,
        ...busyAction(code)
      })

    report('fetchingForUsageHint')
    try {
      const domain = record.civitaiDomain ?? pool.primaryDomain()
      const cacheKey = `${domain}:${record.modelId}`
      let model = modelCache.get(cacheKey)
      if (!model) {
        model = await pool.forDomain(domain).getModel(record.modelId)
        modelCache.set(cacheKey, model)
      }
      const version =
        model.modelVersions.find((v) => v.id === record.versionId) ?? model.modelVersions[0]
      if (!version) {
        failed++
        report('versionNotOnCivitai')
        continue
      }

      const swarmPath = record.swarmPath
      const swarm = JSON.parse(await readFile(swarmPath, 'utf-8')) as Record<string, unknown>
      const nextHint = buildUsageHint(model, version).trim()
      if (nextHint) {
        swarm['modelspec.usage_hint'] = nextHint
      } else {
        delete swarm['modelspec.usage_hint']
      }

      await writeFile(swarmPath, JSON.stringify(swarm, null, 2), 'utf-8')
      repaired++
      report(nextHint ? 'usageHintUpdated' : 'strengthHintRemoved')
    } catch {
      failed++
      report('usageHintFailed')
    }
  }

  return { repaired, checked: total, failed }
}

type LibraryDiskSyncOptions = {
  loraFolder?: string
  checkpointFolder?: string
  tagRules?: TagFolderRule[]
  /** Skip walking folders for new files (fast startup check). */
  skipDiskImport?: boolean
  /** Only import new on-disk models; skip inventory existsSync / metadata pass. */
  diskImportOnly?: boolean
  /** Skip .civitai.json / swarm identity backfill (startup). */
  skipIdentityBackfill?: boolean
  /** Settings Sync Cancel; every loop stops before the next file. */
  signal?: AbortSignal
}

type LibraryDiskSyncResult = {
  removedMissing: number
  enrichedMeta: number
  checked: number
  importedFromDisk: number
  relinkedFromDisk: number
  diskScanned: number
  importedLocalFromDisk?: number
  storageError?: string
  cancelled?: boolean
}

export async function syncInventoryWithDiskAsync(
  onProgress?: (p: LibrarySyncProgress) => void,
  options?: LibraryDiskSyncOptions
): Promise<LibraryDiskSyncResult> {
  return runLibraryDiskSync(onProgress, options)
}

let diskSyncPromise: Promise<LibraryDiskSyncResult> | null = null
let lastDiskSyncAt = 0
let lastFullImportAt = 0

/** A Settings Sync job must not join a running sync (the joined run ignores its Cancel). */
export function isLibraryDiskSyncRunning(): boolean {
  return diskSyncPromise !== null
}

/** True when a disk sync finished recently (startup UI already did the walk). */
export function wasLibrarySyncedRecently(withinMs = 90_000): boolean {
  return lastDiskSyncAt > 0 && Date.now() - lastDiskSyncAt < withinMs
}

async function runLibraryDiskSync(
  onProgress?: (p: LibrarySyncProgress) => void,
  options?: LibraryDiskSyncOptions
): Promise<LibraryDiskSyncResult> {
  if (diskSyncPromise) return diskSyncPromise

  const now = Date.now()
  // Coalesce duplicate full syncs within 60s (same process).
  if (
    now - lastDiskSyncAt < 60_000 &&
    now - lastFullImportAt < 60_000 &&
    !options?.diskImportOnly &&
    !options?.skipDiskImport
  ) {
    const records = inventory.getAllVersions()
    return {
      removedMissing: 0,
      enrichedMeta: 0,
      checked: records.length,
      importedFromDisk: 0,
      relinkedFromDisk: 0,
      diskScanned: 0
    }
  }

  const previous = { lastDiskSyncAt, lastFullImportAt }
  diskSyncPromise = syncInventoryWithDiskInner(onProgress, options)
    .then((result) => {
      // A cancelled Sync did not check the whole library: the next one must run in full, not coalesce.
      if (result.cancelled) {
        lastDiskSyncAt = previous.lastDiskSyncAt
        lastFullImportAt = previous.lastFullImportAt
        return result
      }
      lastDiskSyncAt = Date.now()
      if (!options?.skipDiskImport) lastFullImportAt = lastDiskSyncAt
      return result
    }, (error: unknown) => {
      lastDiskSyncAt = Date.now()
      if (!options?.skipDiskImport) lastFullImportAt = lastDiskSyncAt
      throw error
    })
    .finally(() => {
      diskSyncPromise = null
    })
  return diskSyncPromise
}

async function syncInventoryWithDiskInner(
  onProgress?: (p: LibrarySyncProgress) => void,
  options?: LibraryDiskSyncOptions
): Promise<LibraryDiskSyncResult> {
  let importedFromDisk = 0
  let importedLocalFromDisk = 0
  let relinkedFromDisk = 0
  let diskScanned = 0
  let foundModelPaths: Set<string> | undefined
  const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

  const reach = checkConfiguredOutputFoldersReachable()
  if (!reach.ok) {
    onProgress?.({
      phase: 'checking',
      current: 0,
      total: 1,
      modelName: '…',
      ...busyAction('storage', { reason: reach.message })
    })
    return {
      removedMissing: 0,
      enrichedMeta: 0,
      checked: inventory.getAllVersions().length,
      importedFromDisk: 0,
      relinkedFromDisk: 0,
      diskScanned: 0,
      storageError: reach.message
    }
  }

  const shouldImport =
    !options?.skipDiskImport &&
    Boolean(options?.loraFolder || options?.checkpointFolder)

  if (shouldImport) {
    // Avoid repeating a full folder walk twice close together (startup light + follow-up).
    const recentlyImported = Date.now() - lastFullImportAt < 120_000
    if (!recentlyImported || options?.diskImportOnly) {
      const imported = await importModelsFromDisk(
        options?.loraFolder ?? '',
        options?.checkpointFolder ?? '',
        options?.tagRules ?? [],
        onProgress,
        options?.signal
      )
      if (imported.cancelled) {
        return { removedMissing: 0, enrichedMeta: 0, checked: inventory.getAllVersions().length,
          importedFromDisk: imported.imported, importedLocalFromDisk: imported.importedLocal,
          relinkedFromDisk: imported.updated, diskScanned: imported.scanned, cancelled: true }
      }
      importedFromDisk = imported.imported
      importedLocalFromDisk = imported.importedLocal
      relinkedFromDisk = imported.updated
      diskScanned = imported.scanned
      foundModelPaths = imported.foundModelPaths
      lastFullImportAt = Date.now()
      if (importedFromDisk > 0 || relinkedFromDisk > 0) {
        invalidateIdentityBackfillCache()
      }
    }
  }

  if (options?.diskImportOnly) {
    return {
      removedMissing: 0,
      enrichedMeta: 0,
      checked: inventory.getAllVersions().length,
      importedFromDisk,
      importedLocalFromDisk,
      relinkedFromDisk,
      diskScanned
    }
  }

  await repairBrokenInventoryPaths()
  const records = inventory.getAllVersions()
  const total = records.length
  let removedMissing = 0

  onProgress?.({
    phase: 'checking',
    current: 0,
    total: Math.max(total, 1),
    modelName: records[0]?.modelName ?? '…',
    ...(total > 0 ? busyAction('verifyingFiles', { total }) : busyAction('libraryEmpty'))
  })

  const stopped = (phase: 'checking' | 'metadata', done: number, of: number, name: string | undefined) => {
    // The exact place for the result ("stopped after N of M"); the loop reports only every 48th file.
    onProgress?.({ phase, current: done, total: of, modelName: name ?? '…' })
    return { removedMissing, enrichedMeta: 0, checked: done, importedFromDisk, importedLocalFromDisk,
      relinkedFromDisk, diskScanned, cancelled: true }
  }

  for (let i = 0; i < records.length; i++) {
    if (options?.signal?.aborted) return stopped('checking', i, total, records[i - 1]?.modelName)
    if (i > 0 && i % 16 === 0) await yieldToEventLoop()
    const record = records[i]
    if (foundModelPaths?.has(record.modelPath.toLowerCase())) {
      if (i === records.length - 1 || i % 48 === 0) {
        onProgress?.({
          phase: 'checking',
          current: i + 1,
          total,
          modelName: record.modelName,
          ...busyAction('verifiedWalkCache', { current: i + 1, total })
        })
      }
      continue
    }
    if (i === records.length - 1 || i % 48 === 0) {
      onProgress?.({
        phase: 'checking',
        current: i + 1,
        total,
        modelName: record.modelName,
        ...busyAction('checkingFileOnDisk')
      })
    }
    const exists = await safePathExistsAsync(record.modelPath)
    // Offline drive — never treat as deleted (would wipe the library).
    if (exists === 'unreachable') continue
    if (!exists) {
      inventory.removeVersion(record.versionId)
      removedMissing++
    }
  }

  const afterCheck = inventory.getAllVersions()
  // Fast startup (skipDiskImport): path verify only — metadata + ID sidecars run on full Sync.
  if (options?.skipDiskImport) {
    return {
      removedMissing,
      enrichedMeta: 0,
      checked: total,
      importedFromDisk,
      importedLocalFromDisk,
      relinkedFromDisk,
      diskScanned
    }
  }

  const needsMeta = afterCheck.filter((r) => !r.fileSizeBytes ||
    (!normalizeModelResolution(r.trainingResolution) && r.trainingResolution !== 'n/a'))
  let enrichedMeta = 0

  // Nothing to enrich — still fill missing identity fields on swarm/sidecar (unless startup skip).
  if (needsMeta.length === 0) {
    if (!options?.skipIdentityBackfill && !options?.signal?.aborted) {
      await backfillCivitaiIdentityFiles(onProgress)
    }
    return {
      ...(options?.signal?.aborted ? { cancelled: true } : {}),
      removedMissing,
      enrichedMeta: 0,
      checked: total,
      importedFromDisk,
      importedLocalFromDisk,
      relinkedFromDisk,
      diskScanned
    }
  }

  const metaTotal = needsMeta.length
  onProgress?.({
    phase: 'metadata',
    current: 0,
    total: metaTotal,
    modelName: needsMeta[0]?.modelName ?? '…',
    ...busyAction('readingMetadata', { total: metaTotal })
  })

  for (let i = 0; i < needsMeta.length; i++) {
    if (options?.signal?.aborted) return { ...stopped('metadata', i, metaTotal, needsMeta[i - 1]?.modelName), checked: total, enrichedMeta }
    if (i > 0 && i % 16 === 0) await yieldToEventLoop()
    const record = needsMeta[i]
    const patch: Parameters<typeof inventory.patchVersionFileMeta>[1] = {}
    if (!record.fileSizeBytes && await safePathExistsAsync(record.modelPath) === true) {
      patch.fileSizeBytes = (await stat(record.modelPath)).size
    }
    if (!normalizeModelResolution(record.trainingResolution) && record.trainingResolution !== 'n/a') {
      let resolution: string | undefined
      if (record.swarmPath && await safePathExistsAsync(record.swarmPath) === true) {
        try {
          const swarm = JSON.parse(await readFile(record.swarmPath, 'utf-8')) as Record<string, unknown>
          const res = swarm['modelspec.resolution']
          resolution = normalizeModelResolution(res)
        } catch {
          /* skip */
        }
      }
      // Persist a sentinel when missing so the next launch does not re-scan forever.
      patch.trainingResolution = resolution || 'n/a'
    }
    const updated = Object.keys(patch).length > 0
    if (updated) {
      inventory.patchVersionFileMeta(record.versionId, patch)
      enrichedMeta++
    }
    onProgress?.({
      phase: 'metadata',
      current: i + 1,
      total: metaTotal,
      modelName: record.modelName,
      ...busyAction(updated ? 'metadataUpdated' : 'metadataUnavailable')
    })
  }

  if (!options?.skipIdentityBackfill && !options?.signal?.aborted) {
    await backfillCivitaiIdentityFiles(onProgress)
  }
  return {
    ...(options?.signal?.aborted ? { cancelled: true } : {}),
    removedMissing,
    enrichedMeta,
    checked: total,
    importedFromDisk,
    importedLocalFromDisk,
    relinkedFromDisk,
    diskScanned
  }
}
