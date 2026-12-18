import type { BrowserWindow } from 'electron'
import type { CivitaiClientPool } from '../shared/civitai-client-pool'
import type {
  CivitaiDomain,
  CivitaiModel,
  IncompleteDownloadResult,
  IncompleteModel,
  WatchRuleTestModel
} from '../shared/types'
import { getSiteBase, pickPreviewImage } from '../shared/utils'
import { isCloudflareOrRateLimitError } from '../shared/network-retry'
import { incompleteReason } from '../shared/main-reasons'
import * as inventory from './inventory'
import type { DownloadQueue } from './download-queue'
import { sendToRenderer } from './window-notify'

const PAGE_FETCH_TIMEOUT_MS = 45_000
/** Shorter HTML scrape during Recheck — empty-version models must not stall the whole run. */
const RECHECK_SCRAPE_TIMEOUT_MS = 12_000

export function emitIncompleteList(getWindow: () => BrowserWindow | null): void {
  sendToRenderer(getWindow, 'incomplete:list', inventory.getAllIncompleteModels())
}

function emitIncompleteRecheckProgress(
  getWindow: () => BrowserWindow | null,
  progress: {
    current: number
    total: number
    resolved: number
    modelId?: number
    done?: boolean
  }
): void {
  sendToRenderer(getWindow, 'incomplete:recheckProgress', progress)
}

export function registerIncompleteFromModel(
  model: CivitaiModel,
  domain: CivitaiDomain,
  getWindow?: () => BrowserWindow | null
): void {
  if (!model?.id || (model.modelVersions?.length ?? 0) > 0) return
  if (inventory.getIncompleteModel(model.id)?.failureKind === 'invalid_file') return
  if (inventory.isModelDownloadBlocked(model.id)) return
  if (inventory.getVersionsForModel(model.id).length > 0) return

  const pageUrl = `${getSiteBase(domain)}/models/${model.id}`
  inventory.upsertIncompleteModel({
    modelId: model.id,
    modelName: model.name || `Model #${model.id}`,
    modelType: model.type || 'LORA',
    author: model.creator?.username || '',
    baseModel: model.baseModels?.[0] || '',
    tags: model.tags ?? [],
    pageUrl,
    sourceDomain: domain === 'red' ? 'red' : 'com',
    previewUrl: pickPreviewImage(model.modelVersions?.[0]?.images),
    nsfw: model.nsfw,
    nsfwLevel: model.nsfwLevel,
    lastError: undefined
  })
  if (getWindow) emitIncompleteList(getWindow)
}

/** Parse version id from download or model URLs users paste from the site. */
function parseVersionIdFromUserUrl(raw: string): number | null {
  const text = raw.trim()
  if (!text) return null
  const patterns = [
    /\/api\/download\/models\/(\d+)/i,
    /[?&]modelVersionId=(\d+)/i,
    /modelVersionId[=:](\d+)/i,
    /civitai:(\d+)@(\d+)/i,
    /urn:air:[^:]+:[^:]+:civitai:(\d+)@(\d+)/i
  ]
  for (const re of patterns) {
    const m = text.match(re)
    if (!m) continue
    const versionId = Number(m[2] ?? m[1])
    if (Number.isFinite(versionId) && versionId > 0) return versionId
  }
  const asNum = Number(text)
  if (Number.isFinite(asNum) && asNum > 0 && Number.isInteger(asNum)) return asNum
  return null
}

export async function scrapeVersionIdFromModelPage(
  domain: CivitaiDomain,
  modelId: number,
  opts?: { timeoutMs?: number }
): Promise<number | null> {
  const host = domain === 'red' ? 'civitai.red' : 'civitai.com'
  const timeoutMs = opts?.timeoutMs ?? PAGE_FETCH_TIMEOUT_MS
  const urls = [
    `https://${host}/models/${modelId}`,
    // Slugless URL often 308-redirects; follow redirects via fetch
  ]
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        headers: {
          Accept: 'text/html,application/xhtml+xml',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs)
      })
      if (!res.ok) continue
      const html = await res.text()
      const id = extractVersionIdFromHtml(html, modelId)
      if (id) return id
    } catch {
      /* try next */
    }
  }
  return null
}

function extractVersionIdFromHtml(html: string, modelId: number): number | null {
  const patterns = [
    /\/api\/download\/models\/(\d+)/g,
    /"modelVersionId"\s*:\s*(\d+)/g,
    /modelVersionId[=:](\d+)/g,
    new RegExp(`civitai:${modelId}@(\\d+)`, 'g')
  ]
  const found = new Set<number>()
  for (const re of patterns) {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(html))) {
      const id = Number(m[1])
      if (Number.isFinite(id) && id > 0) found.add(id)
    }
  }
  // Prefer ids that appear near this modelId in AIR / next data
  const air = html.match(new RegExp(`civitai:${modelId}@(\\d+)`))
  if (air) {
    const id = Number(air[1])
    if (id > 0) return id
  }
  if (found.size === 1) return [...found][0]
  // Multiple candidates: pick the first download URL hit (usually the main version)
  const dl = html.match(/\/api\/download\/models\/(\d+)/)
  if (dl) {
    const id = Number(dl[1])
    if (id > 0) return id
  }
  return found.size ? [...found][0] : null
}

async function enrichFromVersionId(
  pool: CivitaiClientPool,
  row: IncompleteModel,
  versionId: number,
  fileId?: number
): Promise<{ versionName: string; previewUrl?: string; baseModel: string }> {
  const client = pool.forDomain(row.sourceDomain === 'red' ? 'red' : 'com')
  const version = await client.getModelVersion(versionId)
  if (fileId && !version.files?.some(file => file.id === fileId && file.type === 'Model')) {
    throw new Error(incompleteReason('fileNotModel', { fileId, versionId }))
  }
  if (version.modelId && version.modelId !== row.modelId) {
    throw new Error(incompleteReason('versionOtherModel', { versionId, otherModelId: version.modelId, modelId: row.modelId }))
  }
  const previewUrl = pickPreviewImage(version.images)
  const baseModel = version.baseModel || row.baseModel
  inventory.updateIncompleteModelResolved(row.modelId, {
    resolvedVersionId: versionId,
    resolvedVersionName: version.name || `v${versionId}`,
    previewUrl,
    baseModel,
    lastError: row.failureKind === 'invalid_file' ? row.lastError : null
  })
  return {
    versionName: version.name || `v${versionId}`,
    previewUrl,
    baseModel
  }
}

/**
 * Resolve version (HTML → API, or pasted URL), then enqueue a normal download.
 * Preview/metadata come from GET /model-versions/{id} once versionId is known.
 */
export async function downloadIncompleteModel(options: {
  pool: CivitaiClientPool
  downloadQueue: DownloadQueue
  getWindow: () => BrowserWindow | null
  modelId: number
  downloadUrl?: string
}): Promise<IncompleteDownloadResult> {
  const { pool, downloadQueue, getWindow, modelId, downloadUrl } = options
  const row = inventory.getIncompleteModel(modelId)
  if (!row) {
    return { status: 'failed', modelId, reason: incompleteReason('notInList') }
  }
  if (inventory.isModelDownloadBlocked(modelId)) {
    emitIncompleteList(getWindow)
    return { status: 'skipped', modelId, reason: incompleteReason('modelBanned') }
  }

  if (downloadUrl?.trim() && !parseVersionIdFromUserUrl(downloadUrl)) {
    return { status: 'need_url', modelId, reason: incompleteReason('urlNoVersion') }
  }

  let versionId =
    (downloadUrl ? parseVersionIdFromUserUrl(downloadUrl) : null) ??
    row.resolvedVersionId ??
    null

  if (!versionId) {
    versionId = await scrapeVersionIdFromModelPage(row.sourceDomain, modelId)
  }

  if (!versionId) {
    inventory.updateIncompleteModelResolved(modelId, {
      lastError: null
    })
    emitIncompleteList(getWindow)
    return {
      status: 'need_url',
      modelId,
      reason: incompleteReason('noVersionFromPage')
    }
  }

  if (inventory.isVersionAutoDownloadBlocked(versionId)) {
    return { status: 'skipped', modelId, reason: incompleteReason('versionBanned') }
  }

  if (inventory.hasVersion(versionId)) {
    inventory.removeIncompleteModel(modelId)
    emitIncompleteList(getWindow)
    return { status: 'skipped', modelId, reason: incompleteReason('alreadyInLibrary') }
  }

  if (row.failureKind === 'invalid_file' && !downloadUrl?.trim()) {
    return { status: 'need_url', modelId, reason: incompleteReason('invalidWeights') }
  }

  try {
    let fileId: number | undefined
    if (downloadUrl?.trim()) {
      let fileIdValue: string | null = null
      try { fileIdValue = new URL(downloadUrl).searchParams.get('fileId') } catch { /* numeric version / AIR */ }
      if (fileIdValue != null) {
        fileId = Number(fileIdValue)
        if (!Number.isSafeInteger(fileId) || fileId <= 0) throw new Error(incompleteReason('invalidFileId'))
      }
    }
    const enriched = await enrichFromVersionId(pool, row, versionId, fileId)
    const client = pool.forDomain(row.sourceDomain === 'red' ? 'red' : 'com')
    const browseModel: WatchRuleTestModel = {
      id: modelId,
      versionId,
      name: row.modelName,
      type: row.modelType,
      baseModel: enriched.baseModel || row.baseModel,
      previewUrl: enriched.previewUrl,
      previewUrls: enriched.previewUrl ? [enriched.previewUrl] : [],
      pageUrl: client.getModelPageUrl(modelId, versionId),
      tags: row.tags ?? [],
      creator: row.author || undefined,
      inInventory: false,
      isBanned: false,
      sourceDomain: row.sourceDomain
    }
    const queueId = downloadQueue.enqueue(
      {
        modelId,
        versionId,
        fileId,
        modelName: row.modelName,
        modelType: row.modelType,
        author: row.author,
        sourceDomain: row.sourceDomain,
        previewUrl: enriched.previewUrl
      },
      {
        modelName: row.modelName,
        previewUrl: enriched.previewUrl,
        modelType: row.modelType,
        versionName: enriched.versionName,
        baseModel: enriched.baseModel,
        civitaiTags: row.tags,
        author: row.author,
        manual: true
      }
    )
    if (!queueId) {
      return { status: 'failed', modelId, reason: incompleteReason('notQueued') }
    }
    inventory.removeIncompleteModel(modelId)
    emitIncompleteList(getWindow)
    return { status: 'queued', modelId, versionId, browseModel }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    inventory.updateIncompleteModelResolved(modelId, {
      resolvedVersionId: versionId,
      lastError: reason
    })
    emitIncompleteList(getWindow)
    return { status: 'failed', modelId, reason }
  }
}

const INCOMPLETE_CHECK_COOLDOWN_MS = 30 * 60_000
const INCOMPLETE_CHECK_BATCH = 8
/** Soft UI yield between batches on force runs (API uses interactive pace — no 1.25s lane gap). */
const INCOMPLETE_BATCH_PAUSE_MS = 80

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Re-fetch /models/{id}; when versions appear, store version id + preview (user still confirms download). */
export async function recheckIncompleteModels(
  pool: CivitaiClientPool,
  getWindow: () => BrowserWindow | null,
  options: { force?: boolean } = {}
): Promise<{ checked: number; resolved: number; stoppedEarly?: boolean; stopReason?: string }> {
  const items = inventory.getAllIncompleteModels()
  const now = Date.now()
  let checked = 0
  let resolved = 0
  let stoppedEarly = false
  let stopReason: string | undefined

  const due = items.filter((item) => {
    // Merely finding the same version in the API cannot repair corrupt weights.
    // Keep its validation reason and pinned version until the user confirms a retry.
    if (item.failureKind === 'invalid_file') return false
    if (options.force) return true
    const last = Date.parse(item.lastCheckedAt)
    return !Number.isFinite(last) || now - last >= INCOMPLETE_CHECK_COOLDOWN_MS
  })

  // Force (Recheck API button): walk the whole list in small batches.
  // Background cooldown pass: one batch only (avoid harvest storms).
  const limit = options.force ? due.length : Math.min(due.length, INCOMPLETE_CHECK_BATCH)
  // User-initiated Recheck must not sit behind the 1.25s background API lane.
  const apiPace = options.force ? ('interactive' as const) : ('background' as const)

  if (options.force && limit > 0) {
    emitIncompleteRecheckProgress(getWindow, {
      current: 0,
      total: limit,
      resolved: 0
    })
  }

  for (let i = 0; i < limit; i++) {
    const item = due[i]!
    checked++
    if (options.force) {
      emitIncompleteRecheckProgress(getWindow, {
        current: checked,
        total: limit,
        resolved,
        modelId: item.modelId
      })
    }
    try {
      const domain = item.sourceDomain === 'red' ? 'red' : 'com'
      const client = pool.forDomain(domain)
      const model = await client.getModel(item.modelId, { pace: apiPace })
      const firstVer = model.modelVersions?.[0]
      let versionId = firstVer?.id ?? 0
      let versionName = firstVer?.name || ''
      let baseModel = firstVer?.baseModel || item.baseModel
      let previewUrl = pickPreviewImage(firstVer?.images) ?? item.previewUrl
      const nsfw = model.nsfw ?? item.nsfw
      const nsfwLevel = model.nsfwLevel ?? item.nsfwLevel

      if (!versionId) {
        // /models/{id} sometimes returns empty modelVersions[] while the site still has a
        // published version — recover via HTML scrape or leave for paste-URL download.
        const scraped = await scrapeVersionIdFromModelPage(domain, item.modelId, {
          timeoutMs: options.force ? RECHECK_SCRAPE_TIMEOUT_MS : PAGE_FETCH_TIMEOUT_MS
        })
        if (scraped) versionId = scraped
      }

      if (versionId > 0) {
        // Prefer version endpoint only when model payload lacked name/preview (same path as detail).
        const needsEnrich = !versionName || !previewUrl
        if (needsEnrich) {
          try {
            const full = await client.getModelVersion(versionId, { pace: apiPace })
            versionName = full.name || versionName || `v${versionId}`
            baseModel = full.baseModel || baseModel
            previewUrl = pickPreviewImage(full.images) ?? previewUrl
          } catch {
            if (!versionName) versionName = `v${versionId}`
          }
        } else if (!versionName) {
          versionName = `v${versionId}`
        }
        inventory.updateIncompleteModelResolved(item.modelId, {
          resolvedVersionId: versionId,
          resolvedVersionName: versionName,
          previewUrl,
          baseModel,
          nsfw,
          nsfwLevel,
          lastError: null,
          lastCheckedAt: new Date().toISOString()
        })
        resolved++
        if (options.force) {
          emitIncompleteRecheckProgress(getWindow, {
            current: checked,
            total: limit,
            resolved,
            modelId: item.modelId
          })
        }
      } else {
        inventory.updateIncompleteModelResolved(item.modelId, {
          nsfw,
          nsfwLevel,
          lastCheckedAt: new Date().toISOString(),
          lastError: incompleteReason('noVersions')
        })
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      inventory.updateIncompleteModelResolved(item.modelId, {
        lastCheckedAt: new Date().toISOString(),
        lastError: reason.slice(0, 200)
      })
      // Stop the run — further calls would only worsen a Cloudflare / 429 storm.
      if (isCloudflareOrRateLimitError(reason)) {
        stoppedEarly = true
        stopReason = reason.slice(0, 160)
        break
      }
    }

    // Progressive UI refresh + brief yield between batches on full force runs.
    if (options.force && (checked % INCOMPLETE_CHECK_BATCH === 0 || i === limit - 1)) {
      emitIncompleteList(getWindow)
      if (i < limit - 1) await sleep(INCOMPLETE_BATCH_PAUSE_MS)
    }
  }

  if (checked > 0) emitIncompleteList(getWindow)
  if (options.force) {
    emitIncompleteRecheckProgress(getWindow, {
      current: checked,
      total: Math.max(limit, checked),
      resolved,
      done: true
    })
  }
  return { checked, resolved, stoppedEarly, stopReason }
}
