import type { BrowserWindow } from 'electron'
import type { CivitaiClientPool } from '../shared/civitai-client-pool'
import type { CivitaiDomain, MissingModel } from '../shared/types'
import { getModelPageUrl } from '../shared/utils'
import { isCloudflareOrRateLimitError, sleep } from '../shared/network-retry'
import * as inventory from './inventory'
import { downloadLinkProbeDeps, isLinkVerdictFresh, probeDownloadLink } from './missing-link-check'
import { sendToRenderer } from './window-notify'

type MissingHitHint = {
  modelId: number
  versionId?: number
  modelName?: string
  modelType?: string
  author?: string
  baseModel?: string
  previewUrl?: string
  pageUrl?: string
  sourceDomain?: CivitaiDomain
  error?: string
  fromEarlyAccess?: boolean
  downloadCount?: number
  thumbsUpCount?: number
}

/**
 * Each push rebuilds the whole exclusion list (prune, every version preview path, a disk check per
 * card). The first change is sent at once; further changes within the next second are sent once at its end.
 */
const MISSING_LIST_COALESCE_MS = 1_000
let missingListTimer: ReturnType<typeof setTimeout> | null = null
let missingListDirty = false
let missingListWindow: (() => BrowserWindow | null) | null = null

function sendMissingListNow(getWindow: () => BrowserWindow | null): void {
  sendToRenderer(getWindow, 'missing:list', inventory.getAllMissingModels())
  sendToRenderer(getWindow, 'exclusions:list', inventory.getExclusionReviewItems())
}

export function emitMissingList(getWindow: () => BrowserWindow | null): void {
  missingListWindow = getWindow
  if (missingListTimer) {
    missingListDirty = true
    return
  }
  sendMissingListNow(getWindow)
  const settle = (): void => {
    if (!missingListDirty || !missingListWindow) {
      missingListTimer = null
      return
    }
    missingListDirty = false
    sendMissingListNow(missingListWindow)
    missingListTimer = setTimeout(settle, MISSING_LIST_COALESCE_MS)
  }
  missingListTimer = setTimeout(settle, MISSING_LIST_COALESCE_MS)
}

/** Soft remove one exclusion card — avoids rebuilding the whole Missing grid. */
export function emitExclusionRemoved(
  getWindow: () => BrowserWindow | null,
  payload: { modelId: number; versionId?: number; kinds?: string[] }
): void {
  sendToRenderer(getWindow, 'exclusions:removed', payload)
}

export function noteMissingModel404(
  getWindow: (() => BrowserWindow | null) | null,
  hint: MissingHitHint
): MissingModel | null {
  const pageUrl =
    hint.pageUrl ||
    (hint.modelId > 0
      ? getModelPageUrl(hint.sourceDomain ?? 'com', hint.modelId, hint.versionId)
      : '')
  const row = inventory.recordMissingModelHit({
    ...hint,
    pageUrl
  })
  if (getWindow) emitMissingList(getWindow)
  return row
}

type NotFoundDisposition = {
  trackAsMissing: boolean
  failureKind: 'not_found' | 'interrupted' | 'rate_limit'
  reason: string
  /** The existence check itself failed (429 / network), so nothing was learned. */
  transient?: boolean
}

/**
 * Download / probe 404s often hit freshly published versions while the parent model
 * is still live on Civitai. Only move to Missing when the model listing itself is gone;
 * otherwise keep a retryable deferred row (interrupted).
 */
export async function disposeNotFoundFailure(
  pool: CivitaiClientPool,
  getWindow: (() => BrowserWindow | null) | null,
  hint: MissingHitHint
): Promise<NotFoundDisposition> {
  const preferred = hint.sourceDomain ?? 'com'
  const domains: CivitaiDomain[] = [preferred, preferred === 'com' ? 'red' : 'com']
  const retry: NotFoundDisposition = {
    trackAsMissing: false,
    // rate_limit (not interrupted): avoids 12s Active-downloads strip thrash
    failureKind: 'rate_limit',
    reason: 'Version not ready for download yet — will retry shortly'
  }

  for (const domain of domains) {
    try {
      if (await modelExistsOnDomain(pool, domain, hint.modelId, hint.versionId)) {
        return retry
      }
    } catch {
      // Rate limit / transient — do not false-positive into Missing.
      return { ...retry, transient: true }
    }
  }

  const reason = hint.error?.trim() || 'Not found on Civitai'
  noteMissingModel404(getWindow, { ...hint, error: reason })
  return { trackAsMissing: true, failureKind: 'not_found', reason }
}

export function clearMissingModel(
  getWindow: (() => BrowserWindow | null) | null,
  modelId: number
): void {
  if (!inventory.getMissingModel(modelId)) return
  inventory.removeMissingModel(modelId)
  if (getWindow) emitMissingList(getWindow)
}

/** Before a user's Download of a model confirmed unavailable (see inventory.reopenMissingModel). */
export function reopenMissingModel(
  getWindow: (() => BrowserWindow | null) | null,
  modelId: number
): void {
  if (!inventory.reopenMissingModel(modelId)) return
  if (getWindow) emitMissingList(getWindow)
}

const linkChecksInFlight = new Map<number, Promise<MissingModel | null>>()

/**
 * Ask the Civitai download link for a Missing row's version (detail window) and store the verdict. A version in
 * Library, a row without a version, a verdict younger than a day or no verdict leaves the row as it is.
 */
export function checkMissingLink(
  pool: CivitaiClientPool,
  getWindow: (() => BrowserWindow | null) | null,
  modelId: number
): Promise<MissingModel | null> {
  const running = linkChecksInFlight.get(modelId)
  if (running) return running
  const run = (async () => {
    const row = inventory.getMissingModel(modelId)
    const deps = downloadLinkProbeDeps()
    if (!row?.versionId || !deps || inventory.hasVersion(row.versionId)) return row
    if (row.linkStatus && isLinkVerdictFresh(row.linkCheckedAt)) return row
    const probe = await probeDownloadLink(pool, row.versionId, row.sourceDomain, deps)
    if (probe.status && inventory.setMissingLinkStatus(modelId, row.versionId, probe.status) && getWindow) {
      emitMissingList(getWindow)
    }
    return inventory.getMissingModel(modelId)
  })().finally(() => linkChecksInFlight.delete(modelId))
  linkChecksInFlight.set(modelId, run)
  return run
}

function isNotFoundError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return /\b404\b/.test(msg) || /not found/i.test(msg)
}

async function modelExistsOnDomain(
  pool: CivitaiClientPool,
  domain: CivitaiDomain,
  modelId: number,
  versionId?: number
): Promise<boolean> {
  const client = pool.forDomain(domain)
  try {
    await client.getModel(modelId)
    return true
  } catch (err) {
    if (!isNotFoundError(err)) throw err
  }
  if (versionId && versionId > 0) {
    try {
      await client.getModelVersion(versionId)
      return true
    } catch (err) {
      if (!isNotFoundError(err)) throw err
    }
  }
  return false
}

export async function recheckMissingModels(
  pool: CivitaiClientPool,
  getWindow: () => BrowserWindow | null,
  opts?: { onlySuspect?: boolean }
): Promise<{
  checked: number
  recovered: number
  confirmed: number
  items: MissingModel[]
  throttled?: boolean
}> {
  const items = inventory.getAllMissingModels().filter((m) =>
    opts?.onlySuspect ? m.status === 'suspect' : true
  )

  let recovered = 0
  let confirmed = 0
  let checked = 0
  // Shared cancel flag — set when Civitai returns 429/Cloudflare so workers stop firing more calls
  // and we surface a partial result instead of escalating a rate-limit storm.
  let throttled = false
  let linkThrottled = false
  const CONCURRENCY = 4
  const BREATH_MS = 250

  let cursor = 0
  const processItem = async (item: MissingModel): Promise<void> => {
    if (throttled) return
    const domains: CivitaiDomain[] = [
      item.sourceDomain,
      item.sourceDomain === 'com' ? 'red' : 'com'
    ]
    let found = false
    let lastError = 'Civitai API 404'
    for (const domain of domains) {
      if (throttled) break
      try {
        found = await modelExistsOnDomain(pool, domain, item.modelId, item.versionId)
        if (found) break
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (isCloudflareOrRateLimitError(msg)) {
          throttled = true
          break
        }
        lastError = msg
      }
    }
    if (throttled) return

    checked++
    if (found) {
      inventory.removeMissingModel(item.modelId)
      recovered++
      return
    }

    const updated = inventory.recordMissingModelHit({
      modelId: item.modelId,
      versionId: item.versionId,
      modelName: item.modelName,
      modelType: item.modelType,
      author: item.author,
      baseModel: item.baseModel,
      previewUrl: item.previewUrl,
      pageUrl: item.pageUrl,
      sourceDomain: item.sourceDomain,
      error: lastError
    })
    if (updated?.status === 'unavailable') confirmed++

    // The API 404 alone does not say whether Civitai still serves the file; ask the download link too. A
    // throttled link stops only the link checks of this run; the API recheck goes on.
    const linkDeps = downloadLinkProbeDeps()
    const linkFresh = Boolean(item.linkStatus && isLinkVerdictFresh(item.linkCheckedAt))
    if (linkDeps && !linkThrottled && !linkFresh && item.versionId && !inventory.hasVersion(item.versionId)) {
      const probe = await probeDownloadLink(pool, item.versionId, item.sourceDomain, linkDeps)
      if (probe.throttled) linkThrottled = true
      else if (probe.status) inventory.setMissingLinkStatus(item.modelId, item.versionId, probe.status)
    }

    // Polite spacing between item starts — Civitai API tolerates modest steady load better than a tight burst.
    await sleep(BREATH_MS)
  }

  const workers = Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (!throttled && cursor < items.length) {
      const i = cursor++
      await processItem(items[i])
    }
  })
  await Promise.all(workers)

  emitMissingList(getWindow)
  return {
    checked,
    recovered,
    confirmed,
    items: inventory.getAllMissingModels(),
    throttled: throttled || undefined
  }
}
