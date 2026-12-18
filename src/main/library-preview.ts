import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import type { InventoryRecord } from '../shared/types'
import * as inventory from './inventory'
import type { FetchedPreview } from './preview-fetch'
import { mediaProtocolFilePath } from '../shared/media-url'
import { isAllowedMediaPath } from './media-allowlist'
import { getMediaAllowedRoots } from './media-cache-path'
import { ipcError } from '../shared/ipc-errors'
import { fetchCivitaiMedia, readLimitedBody, type MediaFetch } from './civitai-media-fetch'
import { isCivitaiMediaUrl } from '../shared/civitai-media-url'

function previewMimeFromPath(filePath: string): string {
  const lower = filePath.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.webp')) return 'image/webp'
  return 'image/jpeg'
}

function bufferToPreview(url: string, buffer: Buffer, mime?: string): FetchedPreview | null {
  if (buffer.length < 128) return null
  const resolvedMime = mime ?? previewMimeFromPath(url)
  return {
    url,
    base64: buffer.toString('base64'),
    mime: resolvedMime,
    buffer
  }
}

function previewFromLocalFilePath(filePath: string): FetchedPreview | null {
  const trimmed = filePath.trim()
  if (!trimmed || trimmed.startsWith('http://') || trimmed.startsWith('https://')) return null
  try {
    if (!existsSync(trimmed)) return null
    return bufferToPreview(trimmed, readFileSync(trimmed))
  } catch {
    return null
  }
}

function resolveLocalPreview(url: string): FetchedPreview | null {
  // Copying a local file into the library would make it readable through media://.
  const local = /^media:\/\//i.test(url) ? mediaProtocolFilePath(url) : url.trim()
  if (!isAllowedMediaPath(local, getMediaAllowedRoots())) return null
  return previewFromLocalFilePath(local)
}

/** A safety ceiling only (keep what Civitai sends); stops an endless or broken answer. */
export const LIBRARY_PREVIEW_MAX_BYTES = 200 * 1024 ** 2

interface PreviewDownloadOptions {
  /** Tests. Default: global fetch. */
  fetch?: MediaFetch
  maxBytes?: number
}

async function downloadPreviewUrl(url: string, options: PreviewDownloadOptions, timeoutMs = 45_000): Promise<FetchedPreview | null> {
  const trimmed = url.trim()
  if (!isCivitaiMediaUrl(trimmed)) return null
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchCivitaiMedia(trimmed, { signal: controller.signal }, options.fetch)
    if (!res) return null
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      return null
    }
    const mime = (res.headers.get('content-type') ?? 'image/jpeg').split(';')[0].trim()
    if (mime && !mime.startsWith('image/')) {
      await res.body?.cancel().catch(() => {})
      return null
    }
    const buffer = await readLimitedBody(res, options.maxBytes ?? LIBRARY_PREVIEW_MAX_BYTES)
    if (!buffer) return null
    return bufferToPreview(trimmed, buffer, mime || 'image/jpeg')
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Download `imageUrl` and write it as this library version’s `.preview.jpg`
 * (and refresh swarm thumbnail when present).
 */
export async function setLibraryPreviewFromUrl(
  versionId: number,
  imageUrl: string,
  options: PreviewDownloadOptions = {}
): Promise<InventoryRecord> {
  const record = inventory.getVersion(versionId)
  if (!record) {
    throw new Error(`Version ${versionId} is not in the library`)
  }
  if (!record.modelPath?.trim()) {
    throw new Error(ipcError('previewNoModelPath'))
  }

  const url = imageUrl.trim()
  if (!url) throw new Error('No preview URL selected')

  const preview = resolveLocalPreview(url) ?? (await downloadPreviewUrl(url, options))
  if (!preview) {
    throw new Error(ipcError('previewDownloadFailed'))
  }

  const folder = dirname(record.modelPath)
  if (!existsSync(folder)) mkdirSync(folder, { recursive: true })

  const previewPath =
    record.previewPath?.trim() || join(folder, `${record.slug}.preview.jpg`)
  writeFileSync(previewPath, preview.buffer)

  const swarmPath = record.swarmPath?.trim()
  if (swarmPath && existsSync(swarmPath)) {
    try {
      const raw = JSON.parse(readFileSync(swarmPath, 'utf-8')) as Record<string, unknown>
      raw['modelspec.thumbnail'] = `data:${preview.mime};base64,${preview.base64}`
      writeFileSync(swarmPath, JSON.stringify(raw, null, 2), 'utf-8')
    } catch {
      /* keep preview file even if swarm update fails */
    }
  }

  const updated: InventoryRecord = { ...record, previewPath }
  inventory.addVersion(updated)
  inventory.setVersionPreferredPreview(versionId, record.modelId, url)
  return updated
}
