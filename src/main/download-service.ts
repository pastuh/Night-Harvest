import { access, readdir, stat, unlink, writeFile } from 'fs/promises'
import { dirname, join } from 'path'
import type { CivitaiClient } from '../shared/civitai-client'
import type { CivitaiClientPool } from '../shared/civitai-client-pool'
import type {
  CivitaiDomain,
  CivitaiFile,
  CivitaiModel,
  CivitaiModelVersion,
  DownloadProgress,
  DownloadRequest,
  DownloadResult,
  TagFolderRule
} from '../shared/types'
import { extractModelFileMeta, buildModelSlug, pickPrimaryFile, resolveUniqueSlug, resolveUniqueSlugForVersion, collectPreviewCandidates, normalizePreviewDisplayUrl, getModelPageUrl, resolveModelPreviewUrl } from '../shared/utils'
import { isCacheablePreviewUrl } from '../shared/preview-cache-url'
import {
  resolveModelOutputFolder,
  UNSORTED_FOLDER_NAME,
  firstPolicyMatch
} from '../shared/tag-routing'
import {
  resolveDownloadDomainForVersion,
  isDownloadDomainFailure,
  headersForDownloadDomain,
  VersionNotFoundOnApiError
} from '../shared/download-domain'
import { modelStatsFromSearch, checkpointTypeLabel, pickVersionStats } from '../shared/civitai-meta'
import type { ClassifiedDownloadFailure } from '../shared/download-errors'
import {
  classifyDownloadFailure,
  describeDownloadError,
  isInterruptedDownload
} from '../shared/download-errors'
import { downloadReason, downloadReasonFields } from '../shared/download-reasons'
import {
  checkVersionEarlyAccess,
  earlyAccessReason,
  modelVersionAccess,
  refineDeferredFailure
} from '../shared/early-access'
import { checkFreeSpace, DOWNLOAD_FREE_SPACE_RESERVE_BYTES, SpaceReservations, type StatfsFn } from './disk-space'
import * as inventory from './inventory'
import { buildSwarmJson } from './swarm-json'
import { readPreviewFromDisk, resolvePreviewFile } from './library-preview-file'
import { cachePreviewForDisplay } from './preview-protocol'
import { resolvePreviewsForModelWithFallback } from './preview-enrich'
import { getPlaceholderPreview } from './placeholder-preview'
import { downloadToFile } from './download-file'
import { civitaiDownloadErrorOf, civitaiUserAgent, isCivitaiApiDownloadUrl, isDomainRefusal, type FetchLike } from './download-resolver'
import { getSettings, getTagRules } from './settings-store'
import { tryAdoptExistingModelOnDisk } from './adopt-on-disk'
import { writeCivitaiSidecar } from './model-sidecar'
import { describeUnreachableOutputPath } from './output-paths'
import { buildModalityText } from '../shared/video-modality'
import { savedModelExtension } from './model-file-extension'

type ProgressCallback = (progress: DownloadProgress) => void

function uniqueUrls(urls: (string | undefined)[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const u of urls) {
    const t = u?.trim()
    if (!t || seen.has(t)) continue
    seen.add(t)
    out.push(t)
  }
  return out
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

/** File names in a folder for slug collision checks; lower-case on Windows, where names are case-insensitive. */
async function folderFileNames(folder: string): Promise<Set<string>> {
  try {
    const names = await readdir(folder)
    return new Set(process.platform === 'win32' ? names.map((name) => name.toLowerCase()) : names)
  } catch {
    return new Set()
  }
}

function fileNameKey(name: string): string {
  return process.platform === 'win32' ? name.toLowerCase() : name
}

async function cleanupPartialDownload(paths: Array<string | undefined>): Promise<void> {
  for (const filePath of paths) {
    if (!filePath) continue
    try {
      await unlink(filePath)
    } catch {
      /* missing or locked */
    }
  }
}

function isDownloadableModelType(modelType: string): boolean {
  const t = modelType.toUpperCase()
  return t === 'LORA' || t === 'CHECKPOINT'
}

function stubModel(request: DownloadRequest, version: CivitaiModelVersion): CivitaiModel {
  return {
    id: request.modelId,
    name: request.modelName ?? `Model ${request.modelId}`,
    type: request.modelType ?? 'LORA',
    tags: [],
    modelVersions: [version],
    creator: request.author ? { username: request.author } : undefined
  }
}

/**
 * The API answers 404 for this version and its model on every host, yet the Civitai download link may still
 * serve the file (the site shows the model). Model and version come from the cached Browse card and the request.
 */
function apiHiddenVersion(
  request: DownloadRequest,
  versionId: number
): { model: CivitaiModel; version: CivitaiModelVersion; previewUrl?: string } | null {
  const card = inventory.getBrowseCardCache([versionId]).get(versionId)
  // Without a card the tags are unknown, so pause / ban rules cannot be checked: only a user's Download goes on.
  if (!card && !request.force && !request.allowTagSkip) return null
  const sizeBytes = card?.fileSizeBytes
  const version: CivitaiModelVersion = {
    id: versionId,
    name: card?.versionName?.trim() || `Version ${versionId}`,
    createdAt: card?.publishedAt ?? '',
    publishedAt: card?.publishedAt,
    baseModel: card?.baseModel ?? '',
    baseModelType: card?.baseModelType,
    trainedWords: card?.trainedWords,
    files: [{
      id: request.fileId ?? 0,
      name: card?.primaryFileName?.trim() || `${versionId}.safetensors`,
      type: 'Model',
      sizeKB: sizeBytes && sizeBytes > 0 ? sizeBytes / 1024 : undefined
    }],
    images: []
  }
  const stub = stubModel(request, version)
  const author = request.author || card?.creator
  return {
    version,
    previewUrl: card?.previewUrl,
    model: {
      ...stub,
      name: request.modelName || card?.name || stub.name,
      type: request.modelType || card?.type || stub.type,
      tags: card?.tags ?? [],
      nsfw: card?.nsfw,
      nsfwLevel: card?.nsfwLevel,
      creator: author ? { username: author } : undefined
    }
  }
}

function resolveModelFileUrl(
  client: CivitaiClient,
  versionId: number,
  primaryFile: CivitaiFile | null
): string {
  if (primaryFile?.downloadUrl) return primaryFile.downloadUrl
  return client.getDownloadUrl(versionId)
}

function resolveOutputFolder(
  request: DownloadRequest,
  tagRules: TagFolderRule[],
  modelType: string,
  baseModel?: string
): string {
  const settings = getSettings()
  return resolveModelOutputFolder({
    loraFolder: settings.loraOutputFolder,
    checkpointFolder: settings.checkpointOutputFolder,
    modelType,
    routingTag: request.routingTag,
    baseModel,
    tagRules
  })
}

export class DownloadService {
  private pool: CivitaiClientPool
  /** Reserve names before asynchronous adoption/transfer; inventory contains only completed files. */
  private outputReservations = new Set<string>()
  private activeDownloads = new Map<
    string,
    { modelId: number; versionId: number; abort: AbortController }
  >()
  /** Size of each download in progress, per volume, for the free-space check. */
  private spaceReservations = new SpaceReservations()
  private spaceKeySeq = 0
  private statfs?: StatfsFn
  private userAgent: string
  private fetchImpl?: FetchLike
  private runningCount = 0
  private activityListener?: (running: number) => void

  /**
   * `userAgent` is sent on the Civitai API hop; `statfs` and `fetch` replace the free-space
   * reading and the network (tests).
   */
  constructor(pool: CivitaiClientPool, options: { statfs?: StatfsFn; userAgent?: string; fetch?: FetchLike } = {}) {
    this.pool = pool
    this.statfs = options.statfs
    this.userAgent = options.userAgent ?? civitaiUserAgent()
    this.fetchImpl = options.fetch
  }

  /** Called with the number of downloadModel() calls in progress whenever it changes (keep awake). */
  setActivityListener(listener: ((running: number) => void) | undefined): void {
    this.activityListener = listener
  }

  private changeRunning(delta: number): void {
    this.runningCount = Math.max(0, this.runningCount + delta)
    try {
      this.activityListener?.(this.runningCount)
    } catch (err) {
      console.error('[downloads] Activity listener failed:', err)
    }
  }

  getClientPool(): CivitaiClientPool {
    return this.pool
  }

  refineDeferredFailure(versionId: number, classified: ClassifiedDownloadFailure) {
    return refineDeferredFailure(this.pool.primary(), versionId, classified)
  }

  cancel(versionId: number): void {
    for (const active of this.activeDownloads.values()) {
      if (active.versionId === versionId) active.abort.abort()
    }
  }

  cancelByModelId(modelId: number): void {
    for (const active of this.activeDownloads.values()) {
      if (active.modelId === modelId) active.abort.abort()
    }
  }

  private trackDownload(
    key: string,
    modelId: number,
    versionId: number,
    abort: AbortController
  ): void {
    this.activeDownloads.set(key, { modelId, versionId, abort })
  }

  private untrackDownload(key: string): void {
    this.activeDownloads.delete(key)
  }

  /** `hooks.onGranted` runs after every granted Civitai link resolve of this download. */
  async downloadModel(
    request: DownloadRequest,
    onProgress?: ProgressCallback,
    queueId = '',
    hooks: { onGranted?: () => void } = {}
  ): Promise<DownloadResult> {
    const trackKey = queueId || `model-${request.modelId}`
    const abort = new AbortController()

    const settings = getSettings()
    const tagRules = getTagRules()
    const preferredDomain = request.sourceDomain ?? this.pool.primaryDomain()
    let client = this.pool.forDomain(preferredDomain)
    let versionId = request.versionId ?? 0
    let downloadFallbackUrl: string | undefined
    let downloadFallbackDomain: CivitaiDomain | undefined
    let preferredDownloadUrl: string | undefined

    const buildHeaders = (domain: CivitaiDomain) => headersForDownloadDomain(domain, settings.apiKey)
    let headers = buildHeaders(client.getDomain())

    let lastBytes = 0
    let lastTime = Date.now()
    let speedBps = 0

    const emitProgress = (partial: Omit<DownloadProgress, 'speedBps' | 'queueId'> & { speedBps?: number }) => {
      const now = Date.now()
      const dt = (now - lastTime) / 1000
      if (dt > 0.25 && partial.bytesReceived > lastBytes) {
        speedBps = (partial.bytesReceived - lastBytes) / dt
        lastBytes = partial.bytesReceived
        lastTime = now
      }
      onProgress?.({
        ...partial,
        queueId,
        speedBps: partial.speedBps ?? speedBps
      })
    }

    let modelPath: string | undefined
    let previewPath: string | undefined
    let swarmPath: string | undefined
    let transferStarted = false
    /** Set once the hidden legacyDownloadPath request is chosen (no resolver outcome on that path). */
    let legacyRequest = false
    /** The API answered 404 for the version and its model on every host; the download link is asked directly. */
    let apiHidden = false
    let reservedPath: string | undefined
    const pathKey = (path: string) => process.platform === 'win32' ? path.toLowerCase() : path
    const reserveOutput = (path: string) => {
      if (reservedPath) this.outputReservations.delete(reservedPath)
      reservedPath = pathKey(path)
      this.outputReservations.add(reservedPath)
    }

    // Register abort early so queue stall/cancel can stop metadata resolve, not only the byte stream.
    this.trackDownload(trackKey, request.modelId, versionId, abort)
    const spaceKey = `${trackKey}#${++this.spaceKeySeq}`
    this.changeRunning(1)

    try {
      if (request.modelId <= 0 || (request.versionId != null && request.versionId <= 0)) {
        return {
          status: 'failed',
          ...downloadReason('invalidModelId'),
          modelId: request.modelId,
          versionId: request.versionId ?? 0
        }
      }

      if (inventory.isForgotten(request.modelId, request.versionId)) {
        return { status: 'skipped', ...downloadReason('forgotten'), modelId: request.modelId, versionId: request.versionId ?? 0 }
      }

      if (inventory.isModelDownloadBlocked(request.modelId) || (request.versionId && inventory.isVersionBanned(request.versionId))) {
        return {
          status: 'failed',
          ...downloadReason('banned'),
          modelId: request.modelId,
          versionId: request.versionId ?? 0
        }
      }

      if (!request.force && inventory.isMissingUnavailable(request.modelId)) {
        return {
          status: 'skipped',
          ...downloadReason('missingUnavailable'),
          failureKind: 'not_found',
          modelId: request.modelId,
          versionId: request.versionId ?? 0
        }
      }

      if (request.versionId && !request.force && inventory.hasVersion(request.versionId)) {
        return {
          status: 'skipped',
          ...downloadReason('alreadyInInventory'),
          modelId: request.modelId,
          versionId: request.versionId
        }
      }

      if (request.versionId) {
        const mt = request.modelType ?? 'LORA'
        if (!isDownloadableModelType(mt)) {
          return {
            status: 'failed',
            ...downloadReason('unsupportedType'),
            modelId: request.modelId,
            versionId: request.versionId
          }
        }
      }

      let model: CivitaiModel
      let version: CivitaiModelVersion

      if (request.versionId) {
        let resolved: Awaited<ReturnType<typeof resolveDownloadDomainForVersion>> | null = null
        let hidden: ReturnType<typeof apiHiddenVersion> = null
        try {
          resolved = await resolveDownloadDomainForVersion(this.pool, {
            versionId: request.versionId,
            modelId: request.modelId,
            preferredDomain
          })
        } catch (err) {
          if (!(err instanceof VersionNotFoundOnApiError)) throw err
          hidden = apiHiddenVersion(request, request.versionId)
          if (!hidden) throw err
        }
        if (resolved) {
          client = resolved.client
          version = resolved.version
          versionId = version.id
          model = resolved.model ?? stubModel(request, version)
          headers = buildHeaders(resolved.domain)
          preferredDownloadUrl = resolved.downloadUrl
          if (resolved.fallback) {
            downloadFallbackUrl = resolved.fallback.downloadUrl
            downloadFallbackDomain = resolved.fallback.domain
          }
        } else {
          // Ask the site download link; its 404 still ends as not_found (Missing), as before.
          const fromCard = hidden!
          apiHidden = true
          version = fromCard.version
          model = fromCard.model
          if (!request.previewUrl?.trim() && fromCard.previewUrl) request.previewUrl = fromCard.previewUrl
          versionId = version.id
          client = this.pool.forDomain(preferredDomain)
          headers = buildHeaders(preferredDomain)
          preferredDownloadUrl = client.getDownloadUrl(versionId)
          const otherDomain: CivitaiDomain = preferredDomain === 'red' ? 'com' : 'red'
          downloadFallbackUrl = this.pool.forDomain(otherDomain).getDownloadUrl(versionId)
          downloadFallbackDomain = otherDomain
        }
      } else {
        model = await client.getModel(request.modelId, { pace: 'interactive' })
        if (!client.isDownloadableType(model)) {
          return {
            status: 'failed',
            ...downloadReason('unsupportedType'),
            modelId: request.modelId,
            versionId: 0
          }
        }
        version = client.pickVersion(model, request.versionId)
        versionId = version.id
      }

      abort.signal.throwIfAborted()
      if (inventory.isForgotten(model.id, versionId)) {
        return { status: 'skipped', ...downloadReason('forgotten'), modelId: model.id, versionId }
      }
      if (inventory.isModelDownloadBlocked(model.id) || inventory.isVersionBanned(versionId)) {
        return {
          status: 'failed',
          ...downloadReason('banned'),
          modelId: model.id,
          versionId
        }
      }

      // Safety net: Browse/search often omits tags; only the model detail response is complete.
      // Brand-new models matching pause/ban → Missing (not Library). Owned updates still allowed.
      if (
        !request.force &&
        !request.allowTagSkip &&
        !inventory.isTagSkipAllowed(model.id) &&
        !inventory.isModelOwned(model.id)
      ) {
        const policyHit = firstPolicyMatch(
          model.tags ?? [],
          settings.hiddenTags,
          settings.bannedTags,
          {
            highPriorityBypass: settings.allowHighPriorityTagBypass === true,
            tagRules: getTagRules()
          }
        )
        if (policyHit) {
          const domain = client.getDomain()
          inventory.recordTagSkipReview({
            modelId: model.id,
            versionId,
            modelName: model.name,
            modelType: model.type,
            author: model.creator?.username || '',
            baseModel: version.baseModel || '',
            previewUrl:
              request.previewUrl?.trim() ||
              resolveModelPreviewUrl(model) ||
              undefined,
            pageUrl: getModelPageUrl(domain, model.id, versionId),
            sourceDomain: domain,
            tags: model.tags ?? [],
            blockedTag: policyHit.policyTag,
            matchedModelTag: policyHit.modelTag,
            policy: policyHit.kind,
            ...pickVersionStats(version)
          })
          return {
            status: 'skipped',
            ...downloadReason(policyHit.kind === 'banned' ? 'blockedByBannedTag' : 'blockedByPausedTag', { tag: policyHit.policyTag }),
            modelId: model.id,
            versionId,
            civitaiTags: model.tags ?? []
          }
        }
      }

      const preferredPreview = inventory.getPreferredPreviewUrl(versionId)
      if (preferredPreview && !request.previewUrl?.trim()) {
        request.previewUrl = preferredPreview
      }

      let previewCandidates = uniqueUrls([
        request.previewUrl,
        ...collectPreviewCandidates(version.images),
        ...collectPreviewCandidates(model.modelVersions?.find(v => v.id === versionId)?.images)
      ])
      let usedPreviewUrl = normalizePreviewDisplayUrl(previewCandidates[0] ?? '') ?? ''
      let previewWarning: string | undefined

      if (!request.force && inventory.hasVersion(versionId)) {
        return {
          status: 'skipped',
          ...downloadReason('alreadyInInventory'),
          modelId: model.id,
          versionId
        }
      }

      this.trackDownload(trackKey, model.id, versionId, abort)

      // Keep stall watchdog alive during metadata / early-access probes (0 bytes yet).
      emitProgress({
        modelId: model.id,
        versionId,
        modelName: model.name || request.modelName || '',
        slug: '',
        previewUrl: usedPreviewUrl || undefined,
        routingTag: request.routingTag ?? '',
        bytesReceived: 0,
        totalBytes: 0,
        phase: 'model'
      })

      if (inventory.isModelIgnored(model.id) && !request.force) {
        return {
          status: 'skipped',
          ...downloadReason('excludedModel'),
          modelId: model.id,
          versionId
        }
      }

      // Only a user's access attempt asks Civitai past the metadata gate (`force` does not).
      const accessOverride = request.accessOverride === true
      const noGate: { isEarlyAccess: boolean; endsAt?: string } = { isEarlyAccess: false }
      const versionAccess = accessOverride ? noGate : modelVersionAccess(model, version)
      if (versionAccess.isEarlyAccess) {
        return {
          status: 'deferred',
          failureKind: 'early_access',
          ...earlyAccessReason(versionAccess.endsAt),
          earlyAccessEndsAt: versionAccess.endsAt,
          modelId: model.id,
          versionId
        }
      }

      // An API-hidden version has no mini metadata to ask; the download link answers Early Access itself.
      const earlyAccess = accessOverride || apiHidden ? noGate : await checkVersionEarlyAccess(client, versionId)
      abort.signal.throwIfAborted()
      if (earlyAccess.isEarlyAccess) {
        return {
          status: 'deferred',
          failureKind: 'early_access',
          ...earlyAccessReason(earlyAccess.endsAt),
          earlyAccessEndsAt: earlyAccess.endsAt,
          modelId: model.id,
          versionId
        }
      }

      const routingTag = request.routingTag?.trim() || UNSORTED_FOLDER_NAME
      const outputFolder = resolveOutputFolder(
        { ...request, routingTag },
        tagRules,
        model.type,
        version.baseModel
      )
      if (!outputFolder) {
        return {
          status: 'failed',
          ...downloadReason('noModelsRoot'),
          modelId: model.id,
          versionId
        }
      }

      const unreachable = describeUnreachableOutputPath(outputFolder)
      if (unreachable) {
        return {
          status: 'failed',
          ...downloadReasonFields(unreachable),
          modelId: model.id,
          versionId
        }
      }

      const author = model.creator?.username ?? 'unknown'
      const slugFormat = getSettings().slugFormat ?? 'versionName'
      const baseSlug = buildModelSlug(slugFormat, model.name, version.name, version.baseModel, author)
      const folderSlugs = inventory.getSlugsInFolder(outputFolder)
      let slug = resolveUniqueSlug(baseSlug, folderSlugs)

      const primaryFile = request.fileId
        ? version.files.find(file => file.id === request.fileId && file.type === 'Model') ?? null
        : pickPrimaryFile(version.files) as CivitaiFile | null
      if (!primaryFile) {
        return {
          status: 'failed',
          ...(request.fileId
            ? downloadReason('fileNotInVersion', { fileId: request.fileId })
            : downloadReason('noDownloadableFile')),
          modelId: model.id,
          versionId
        }
      }

      const saved = savedModelExtension(primaryFile.name)
      if (!saved.ok) {
        return {
          status: 'failed',
          ...downloadReason('fileTypeNotAllowed', { ext: saved.ext }),
          modelId: model.id,
          versionId
        }
      }
      const ext = saved.ext
      if (this.outputReservations.has(pathKey(join(outputFolder, `${slug}.${ext}`)))) {
        const onDisk = await folderFileNames(outputFolder)
        slug = resolveUniqueSlugForVersion({
          baseSlug, versionId, existingSlugs: folderSlugs,
          pathTaken: (s) => onDisk.has(fileNameKey(`${s}.${ext}`)) ||
            this.outputReservations.has(pathKey(join(outputFolder, `${s}.${ext}`)))
        })
      }
      modelPath = join(outputFolder, `${slug}.${ext}`)
      previewPath = join(outputFolder, `${slug}.preview.jpg`)
      swarmPath = join(outputFolder, `${slug}.swarm.json`)
      reserveOutput(modelPath)

      if (!request.force && await pathExists(modelPath)) {
        const adopted = await tryAdoptExistingModelOnDisk({
          model,
          version,
          primaryFile,
          modelPath,
          previewPath,
          swarmPath,
          slug,
          outputFolder,
          routingTag: routingTag ?? '',
          civitaiDomain: client.getDomain(),
          signal: abort.signal
        })
        if (adopted.ok) {
          emitProgress({
            modelId: model.id,
            versionId,
            modelName: model.name,
            slug: adopted.slug,
            previewUrl: usedPreviewUrl,
            routingTag: routingTag ?? '',
            bytesReceived: 1,
            totalBytes: 1,
            phase: 'done'
          })
          return {
            status: 'downloaded',
            downloadedFromNetwork: false,
            slug: adopted.slug,
            paths: [modelPath, previewPath, swarmPath],
            modelId: model.id,
            versionId,
            civitaiTags: model.tags ?? [],
            ...(adopted.linked ? downloadReason('linkedExisting') : {}),
            transferMode: 'single',
            connectionsUsed: 1
          }
        }
        // Same preferred name, different SHA256 → keep old file, download new version under a unique name.
        const onDisk = await folderFileNames(outputFolder)
        slug = resolveUniqueSlugForVersion({
          baseSlug,
          versionId,
          existingSlugs: folderSlugs,
          pathTaken: (s) => onDisk.has(fileNameKey(`${s}.${ext}`)) ||
            this.outputReservations.has(pathKey(join(outputFolder, `${s}.${ext}`)))
        })
        modelPath = join(outputFolder, `${slug}.${ext}`)
        previewPath = join(outputFolder, `${slug}.preview.jpg`)
        swarmPath = join(outputFolder, `${slug}.swarm.json`)
        reserveOutput(modelPath)
      }

      // Domain probes choose a default file. Explicit URL selection must use the selected
      // API file and must never fall back to another domain's default weights.
      let downloadUrl = request.fileId
        ? resolveModelFileUrl(client, versionId, primaryFile)
        : preferredDownloadUrl ?? resolveModelFileUrl(client, versionId, primaryFile)
      if (request.fileId) {
        downloadFallbackUrl = undefined
        if (!primaryFile.downloadUrl) {
          const selectedUrl = new URL(downloadUrl)
          selectedUrl.searchParams.set('fileId', String(request.fileId))
          downloadUrl = selectedUrl.href
        }
      }
      const estimatedBytes = (primaryFile.sizeKB ?? 0) * 1024

      if (/civitai\.(com|red)\//i.test(downloadUrl) && !settings.apiKey?.trim()) {
        return {
          status: 'failed',
          ...downloadReason('apiKeyRequired'),
          modelId: model.id,
          versionId
        }
      }

      // Refuse before writing when the volume cannot hold this file plus the other downloads in progress.
      const inFlightBytes = this.spaceReservations.bytesOnVolume(outputFolder, spaceKey)
      const space = checkFreeSpace({
        dir: outputFolder,
        neededBytes: estimatedBytes + inFlightBytes,
        reserveBytes: DOWNLOAD_FREE_SPACE_RESERVE_BYTES,
        purpose: inFlightBytes > 0 ? 'to download this model next to the downloads in progress' : 'to download this model',
        advice: 'Free up space or choose another folder in Settings, then resume the queue.',
        statfs: this.statfs
      })
      if (!space.ok) {
        // The code's English text is the same sentence as space.message.
        const fields = space.parts
          ? downloadReason(inFlightBytes > 0 ? 'noSpaceParallel' : 'noSpace', space.parts)
          : downloadReasonFields(space.message)
        return { status: 'failed', ...fields, reason: space.message, modelId: model.id, versionId }
      }
      this.spaceReservations.add(spaceKey, outputFolder, estimatedBytes)

      let transferMode: 'multipart' | 'single' = 'single'
      let connectionsUsed = 1
      // The download resolver; the hidden `legacyDownloadPath` setting is the kill switch to the old request.
      const civitaiLink = settings.legacyDownloadPath === true
        ? undefined
        : { apiKey: settings.apiKey?.trim() ?? '', userAgent: this.userAgent, onGranted: hooks.onGranted }
      legacyRequest = !civitaiLink
      const isDomainFailure = (err: unknown, url: string, msg: string) => {
        if (!civitaiLink || !isCivitaiApiDownloadUrl(url)) return isDownloadDomainFailure(msg)
        // Early access, a refused signed link and every other answer are the same on the other host.
        return isDomainRefusal(err)
      }

      emitProgress({
        modelId: model.id,
        versionId,
        modelName: model.name,
        slug,
        previewUrl: usedPreviewUrl,
        routingTag: routingTag ?? '',
        bytesReceived: 0,
        totalBytes: estimatedBytes,
        downloadReady: true,
        phase: 'model'
      })

      const preparePreviewSources = usedPreviewUrl ? Promise.resolve() : resolvePreviewsForModelWithFallback(
        this.pool, model.id, versionId, client.getDomain(), model, settings.contentFilter,
        { nsfw: model.nsfw, nsfwLevel: model.nsfwLevel, model }, true
      ).then(resolved => {
        if (abort.signal.aborted) return
        previewCandidates = resolved.previewUrls
        usedPreviewUrl = previewCandidates[0] ?? ''
        if (usedPreviewUrl) emitProgress({
          modelId: model.id, versionId, modelName: model.name, slug, previewUrl: usedPreviewUrl,
          routingTag: routingTag ?? '', bytesReceived: 0, totalBytes: 0, phase: 'model'
        })
      }).catch(() => {})
      const warmPreview = preparePreviewSources.then(() =>
        !abort.signal.aborted && isCacheablePreviewUrl(usedPreviewUrl)
          ? cachePreviewForDisplay(usedPreviewUrl, false)
          : null
      ).catch(() => null)

      let dl
      transferStarted = true
      try {
        dl = await downloadToFile(
          downloadUrl,
          modelPath,
          headers,
          (received, total) => {
            if (inventory.isModelDownloadBlocked(model.id) || inventory.isForgotten(model.id, versionId)) abort.abort()
            this.spaceReservations.setReceived(spaceKey, received)
            emitProgress({
              modelId: model.id,
              versionId,
              modelName: model.name,
              slug,
              previewUrl: usedPreviewUrl,
              routingTag: routingTag ?? '',
              bytesReceived: received,
              totalBytes: total || estimatedBytes,
              phase: 'model',
              connections: connectionsUsed,
              transferMode
            })
          },
          abort.signal,
          {
            streams: settings.downloadStreams,
            expectedSha256: primaryFile.hashes?.SHA256 ?? primaryFile.hashes?.sha256,
            onMode: ({ mode, streams }) => {
              transferMode = mode
              connectionsUsed = streams
            },
            fetch: this.fetchImpl,
            civitai: civitaiLink
          }
        )
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (downloadFallbackUrl && downloadFallbackDomain && isDomainFailure(err, downloadUrl, msg)) {
          downloadUrl = downloadFallbackUrl
          headers = buildHeaders(downloadFallbackDomain)
          client = this.pool.forDomain(downloadFallbackDomain)
          this.spaceReservations.setReceived(spaceKey, 0)
          dl = await downloadToFile(
            downloadUrl,
            modelPath,
            headers,
            (received, total) => {
              if (inventory.isModelDownloadBlocked(model.id) || inventory.isForgotten(model.id, versionId)) abort.abort()
              this.spaceReservations.setReceived(spaceKey, received)
              emitProgress({
                modelId: model.id,
                versionId,
                modelName: model.name,
                slug,
                previewUrl: usedPreviewUrl,
                routingTag: routingTag ?? '',
                bytesReceived: received,
                totalBytes: total || estimatedBytes,
                phase: 'model',
                connections: connectionsUsed,
                transferMode
              })
            },
            abort.signal,
            {
              streams: settings.downloadStreams,
              expectedSha256: primaryFile.hashes?.SHA256 ?? primaryFile.hashes?.sha256,
              onMode: ({ mode, streams }) => {
                transferMode = mode
                connectionsUsed = streams
              },
              fetch: this.fetchImpl,
              civitai: civitaiLink
            }
          )
        } else {
          throw err
        }
      }
      transferMode = dl.mode
      connectionsUsed = dl.streams

      if (!(await pathExists(modelPath))) {
        throw new Error('Download incomplete — model file missing after transfer')
      }

      const modelBytes = estimatedBytes
      await preparePreviewSources
      abort.signal.throwIfAborted()
      const previewUrls = uniqueUrls([request.previewUrl, usedPreviewUrl, ...previewCandidates])
      const needsPreviewFetch = !(await readPreviewFromDisk(previewPath))

      if (needsPreviewFetch && previewUrls.length) {
        emitProgress({
          modelId: model.id,
          versionId,
          modelName: model.name,
          slug,
          previewUrl: usedPreviewUrl,
          routingTag: routingTag ?? '',
          bytesReceived: modelBytes,
          totalBytes: modelBytes,
          phase: 'preview'
        })
      }

      let thumbnailBase64 = ''
      let mime = 'image/jpeg'
      if (needsPreviewFetch) await warmPreview
      abort.signal.throwIfAborted()
      const previewResult = await resolvePreviewFile(previewPath, needsPreviewFetch ? previewUrls : [])
      abort.signal.throwIfAborted()

      if (previewResult.preview) {
        thumbnailBase64 = previewResult.preview.base64
        mime = previewResult.preview.mime
        if (previewResult.preview.url.startsWith('http')) {
          usedPreviewUrl = previewResult.preview.url
        }
      } else {
        const placeholder = getPlaceholderPreview()
        thumbnailBase64 = placeholder.base64
        mime = placeholder.mime
        previewWarning = previewResult.warning
      }

      emitProgress({
        modelId: model.id,
        versionId,
        modelName: model.name,
        slug,
        previewUrl: usedPreviewUrl,
        routingTag: routingTag ?? '',
        bytesReceived: modelBytes,
        totalBytes: modelBytes,
        phase: 'swarm'
      })

      const sourceUrl = client.getModelPageUrl(model.id, versionId)
      const fileHashSha256: string | undefined =
        primaryFile.hashes?.SHA256?.toUpperCase() ?? primaryFile.hashes?.sha256?.toUpperCase()

      const swarm = buildSwarmJson(model, version, sourceUrl, thumbnailBase64, mime, fileHashSha256)
      abort.signal.throwIfAborted()
      await writeFile(swarmPath, JSON.stringify(swarm, null, 2), 'utf-8')
      try {
        writeCivitaiSidecar(modelPath, {
          modelId: model.id,
          versionId,
          sha256: fileHashSha256
        })
      } catch {
        /* best-effort */
      }

      const fileMeta = extractModelFileMeta(primaryFile)
      const deferredEntry = inventory.getDeferredDownload(versionId)
      const actualBytes = (await stat(modelPath)).size
      const previewOnDisk = await stat(previewPath).then((info) => info.size >= 128, () => false)
      const stats = modelStatsFromSearch(model, versionId)
      const checkpointType = checkpointTypeLabel(version.baseModelType) ?? undefined

      inventory.addVersion({
        modelId: model.id,
        versionId,
        slug,
        modelName: model.name,
        versionName: version.name,
        author,
        baseModel: version.baseModel,
        routingTag: routingTag ?? '',
        outputFolder,
        modelPath,
        // Empty when preview fetch failed — library-sync / card resolve can fill later.
        previewPath: previewOnDisk ? previewPath : '',
        swarmPath,
        downloadedAt: new Date().toISOString(),
        ignored: false,
        civitaiTags: model.tags ?? [],
        fileSizeBytes: actualBytes,
        fileFp: fileMeta.fileFp,
        fileVariant: fileMeta.fileVariant,
        trainingResolution: fileMeta.trainingResolution,
        isNsfw: Boolean(model.nsfw),
        nsfwLevel: model.nsfwLevel,
        awaitingSince: deferredEntry?.deferredAt,
        civitaiDomain: client.getDomain(),
        downloadCount: stats.downloadCount,
        thumbsUpCount: stats.thumbsUpCount,
        checkpointType,
        civitaiMode: model.mode ?? undefined,
        fileHashSha256,
        modalityText: buildModalityText({
          modelName: model.name,
          versionName: version.name,
          baseModel: version.baseModel,
          modelDescription: model.description,
          versionDescription: version.description
        }),
        primaryFileName: primaryFile.name
      })
      inventory.clearLibraryVersionChecked(model.id)

      emitProgress({
        modelId: model.id,
        versionId,
        modelName: model.name,
        slug,
        previewUrl: usedPreviewUrl,
        routingTag: routingTag ?? '',
        bytesReceived: 1,
        totalBytes: 1,
        phase: 'done'
      })

      return {
        status: 'downloaded',
        downloadedFromNetwork: true,
        slug,
        paths: [modelPath, previewPath, swarmPath],
        modelId: model.id,
        versionId,
        civitaiTags: model.tags ?? [],
        reason: previewWarning,
        transferMode,
        connectionsUsed
      }
    } catch (err) {
      // Include `${modelPath}.tmp` for defense-in-depth: downloadMultipart already unlinks its
      // .tmp in a failure finally, but an orphan left by a prior interrupted attempt is also
      // cleaned here. Preview/swarm paths are written via different APIs (no .tmp shim).
      if (transferStarted) await cleanupPartialDownload([modelPath, `${modelPath}.tmp`, previewPath, swarmPath])

      const aborted =
        (err instanceof Error && err.name === 'AbortError') ||
        (err instanceof DOMException && err.name === 'AbortError')
      abort.abort()
      const rawMessage = aborted
        ? 'Banned'
        : err instanceof Error
          ? err.message
          : String(err)
      const described = describeDownloadError(rawMessage, aborted)

      const refusal = aborted ? undefined : civitaiDownloadErrorOf(err)?.outcome
      const outcome: Pick<DownloadResult, 'accessOutcome'> = refusal
        ? { accessOutcome: refusal.kind === 'early_access' && refusal.deadline ? { kind: refusal.kind, deadline: refusal.deadline } : { kind: refusal.kind } }
        : {}
      if (!aborted) {
        // Civitai said this version is not unlocked for this account — wait for its deadline.
        if (refusal?.kind === 'early_access') {
          const endsAt = refusal.deadline ?? (apiHidden ? undefined : (await checkVersionEarlyAccess(client, versionId)).endsAt)
          return {
            status: 'deferred',
            failureKind: 'early_access',
            ...earlyAccessReason(endsAt),
            earlyAccessEndsAt: endsAt,
            ...outcome,
            modelId: request.modelId,
            versionId: request.versionId ?? 0
          }
        }
        if (isInterruptedDownload(rawMessage)) {
          return {
            status: 'deferred',
            ...described,
            failureKind: 'interrupted',
            ...outcome,
            modelId: request.modelId,
            versionId: request.versionId ?? 0
          }
        }
        const classified = classifyDownloadFailure(rawMessage)
        if (classified.defer && classified.kind) {
          // An access attempt keeps a refused key as a key problem, not a metadata guess.
          // An API-hidden version: the API already answered 404, refining would only ask it again.
          const refined: ClassifiedDownloadFailure & { earlyAccessEndsAt?: string } = request.accessOverride === true || apiHidden
            ? classified
            : await refineDeferredFailure(client, versionId, classified)
          // The legacy request has no resolver outcome, but its 401/403 is still an access refusal for the
          // queue guard. Refined to early access with an end date → refused until that deadline; otherwise the
          // pre-refine kind (legacy cannot tell 403 Early Access from other 403 → `forbidden`, a key change lifts it).
          // An access run (accessOverride) gets no legacy outcome: the queue's settleAccessAttempt settles it.
          const legacyOutcome: Pick<DownloadResult, 'accessOutcome'> =
            legacyRequest && !refusal && request.accessOverride !== true &&
            (classified.kind === 'auth' || classified.kind === 'forbidden')
              ? {
                  accessOutcome: refined.kind === 'early_access' && refined.earlyAccessEndsAt
                    ? { kind: 'early_access', deadline: refined.earlyAccessEndsAt }
                    : { kind: classified.kind }
                }
              : {}
          return {
            status: 'deferred',
            ...downloadReasonFields(refined),
            failureKind: refined.kind,
            earlyAccessEndsAt: refined.earlyAccessEndsAt,
            ...outcome,
            ...legacyOutcome,
            modelId: request.modelId,
            versionId: request.versionId ?? 0
          }
        }
      }

      return {
        status: 'failed',
        ...described,
        ...outcome,
        modelId: request.modelId,
        versionId: request.versionId ?? 0
      }
    } finally {
      if (reservedPath) this.outputReservations.delete(reservedPath)
      this.spaceReservations.remove(spaceKey)
      this.untrackDownload(trackKey)
      this.changeRunning(-1)
    }
  }
}
