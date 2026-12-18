import { copyFile, mkdir, readdir, rename, stat, unlink } from 'fs/promises'
import { basename, dirname, extname, join, resolve } from 'path'
import { civitaiVideoToStillFrameUrl, normalizePreviewDisplayUrls } from '../shared/utils'
import { isAllowedMediaPath } from './media-allowlist'

/**
 * A Forget keeps the model name, the version name (version Forget) and one LOCAL preview image for the
 * Missing → Forgotten card. The preview is a copy in userData/forgotten-previews named <modelId>-<versionId|0><ext>;
 * only that copy's own path is stored, never a Civitai link or a cache file name (a stored link would reach the network
 * through <img> or preview://, and a cache name would pin that cache file, preview-cache-evict reads tables whole).
 */
export const FORGOTTEN_PREVIEWS_FOLDER = 'forgotten-previews'

export interface ForgottenDetails {
  modelName?: string
  versionName?: string
  /** Path of the copy in the forgotten-previews folder. */
  previewPath?: string
}

interface ForgetCaptureSource {
  modelId: number
  /** Absent = whole model. */
  versionId?: number
  /** Library rows being forgotten, newest first. */
  records: Array<{ versionId: number; modelName?: string; versionName?: string; previewPath?: string }>
  /** Names and preview links found in other local tables (pending, bans, Missing, Browse cache, ...). */
  local: { modelName?: string; versionName?: string; previewUrls: string[] }
  /** The forgotten-previews folder. */
  previewDir: string
  /** Folders media:// may serve (getMediaAllowedRoots); a local path from local.previewUrls must be inside one. */
  allowedRoots?: readonly string[]
  /** The local preview cache file of a remote link, or null. A lookup only: it must never fetch. */
  cachedPreview: (url: string) => Promise<string | null>
}

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif', '.bmp'])
/** Same floor as the preview cache: smaller files are failed or empty downloads. */
const MIN_PREVIEW_BYTES = 128

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined)
const isRemote = (value: string): boolean => /^https?:\/\//i.test(value)
const isLocalPath = (value: string): boolean => /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\') || value.startsWith('/')

const pathKey = (value: string): string => {
  const full = resolve(value)
  return process.platform === 'win32' ? full.toLowerCase() : full
}

/** True for a file directly inside the forgotten-previews folder (the only paths a Forgotten row may show). */
export function isForgottenPreviewPath(value: string | null | undefined, previewDir: string): boolean {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed || isRemote(trimmed) || /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) || !isLocalPath(trimmed)) return false
  return pathKey(dirname(trimmed)) === pathKey(previewDir) && basename(trimmed) !== ''
}

/** A remote preview link and the display variants the renderer derives from it, as the cache stores them. */
export function previewCacheLookupUrls(url: string): string[] {
  const trimmed = url?.trim()
  if (!trimmed || !isRemote(trimmed)) return []
  const variants = new Set([trimmed, ...normalizePreviewDisplayUrls([trimmed])])
  const still = civitaiVideoToStillFrameUrl(trimmed)
  if (still) variants.add(still)
  return [...variants].filter(isRemote)
}

async function usableImage(path: string): Promise<boolean> {
  if (!IMAGE_EXTENSIONS.has(extname(path).toLowerCase())) return false
  try {
    const info = await stat(path)
    return info.isFile() && info.size >= MIN_PREVIEW_BYTES
  } catch {
    return false
  }
}

/** Earlier copies for this selection (a retry after a stopped Forget, or a declined one), by file name. */
async function sameSelectionFiles(previewDir: string, base: string): Promise<string[]> {
  let names: string[]
  try { names = await readdir(previewDir) } catch { return [] }
  return names.filter((name) => name.slice(0, name.length - extname(name).length) === base).map((name) => join(previewDir, name))
}

const isUncPath = (value: string): boolean => /^[\\/]{2}/.test(value)

async function previewSource(source: ForgetCaptureSource): Promise<string | null> {
  for (const row of source.records) {
    const path = text(row.previewPath)
    if (path && !isRemote(path) && isLocalPath(path) && await usableImage(path)) return path
  }
  for (const raw of source.local.previewUrls) {
    const value = text(raw)
    if (!value) continue
    if (isRemote(value)) {
      for (const url of previewCacheLookupUrls(value)) {
        const cached = await source.cachedPreview(url).catch(() => null)
        // Cache files are named <sha>.jpg whatever their bytes; the copy is shown as an image either way.
        if (cached && await usableImage(cached)) return cached
      }
      continue
    }
    // These values come from API data and renderer-supplied stubs. Only a file media:// could already serve
    // (the allowed roots) is copied, and the check runs before any stat: no UNC lookup, no private file made servable.
    if (isUncPath(value) || !isAllowedMediaPath(value, source.allowedRoots ?? [])) continue
    if (await usableImage(value)) return value
  }
  return null
}

const dropFile = (path: string): Promise<void> => unlink(path).catch(() => { /* gone or locked */ })

async function capturePreview(source: ForgetCaptureSource): Promise<string | undefined> {
  const base = `${source.modelId}-${source.versionId ?? 0}`
  const leftovers = await sameSelectionFiles(source.previewDir, base)
  const from = await previewSource(source)
  if (!from) {
    // No source left (a retry after the first attempt trashed it): reuse a usable earlier copy, drop a broken one.
    let kept: string | undefined
    for (const path of leftovers) {
      if (await usableImage(path)) kept ??= path
      else await dropFile(path)
    }
    return kept
  }
  // A fresh source always wins over a leftover (it may be from a Forget the user declined), written via a temp file.
  const ext = extname(from).toLowerCase()
  const target = join(source.previewDir, `${base}${ext === '.jpeg' ? '.jpg' : ext}`)
  await mkdir(source.previewDir, { recursive: true })
  const temp = join(source.previewDir, `.${base}-${process.pid}-${Date.now()}.tmp`)
  try {
    await copyFile(from, temp)
    await rename(temp, target)
  } catch (error) {
    await dropFile(temp)
    throw error
  }
  for (const path of leftovers) if (pathKey(path) !== pathKey(target)) await dropFile(path)
  return target
}

/**
 * Names and one local preview copy for a Forget, captured before its files are trashed. Local only: Library rows,
 * other local tables and the preview cache. Never throws; a part that cannot be captured is left out.
 */
export async function captureForgottenDetails(source: ForgetCaptureSource): Promise<ForgottenDetails> {
  const scoped = source.versionId == null ? source.records : source.records.filter((row) => row.versionId === source.versionId)
  const modelName = scoped.map((row) => text(row.modelName)).find(Boolean) ?? text(source.local.modelName)
  const versionName = source.versionId == null
    ? undefined
    : scoped.map((row) => text(row.versionName)).find(Boolean) ?? text(source.local.versionName)
  let previewPath: string | undefined
  try {
    previewPath = await capturePreview({ ...source, records: scoped })
  } catch {
    previewPath = undefined
  }
  return { modelName, versionName, previewPath }
}
