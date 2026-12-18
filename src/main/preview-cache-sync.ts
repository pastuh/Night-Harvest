import { createHash } from 'crypto'
import { existsSync, statSync } from 'fs'
import { join } from 'path'
import { getPreviewCacheDir } from './media-cache-path'
import { notePreviewCacheChanged, rememberedPreviewLookup, rememberPreviewLookup } from './preview-lookup-memory'

/**
 * Sync preview lookups for DB-bound sync code (browse card cache, deferred preview backfills).
 * The preview:// path and downloads use the async helpers in preview-cache.ts.
 */

export function previewCachePathForUrl(url: string, directory = getPreviewCacheDir()): string {
  return join(directory, `${createHash('sha256').update(url).digest('hex')}.jpg`)
}

/**
 * Every card read (Browse, Missing, Early access, each video-sync event) looks up every preview of every card on
 * disk, so a lookup is remembered for a few seconds; the app's own cache writes, removals and evictions
 * clear the memory at once (notePreviewCacheChanged), so only outside changes wait for the short expiry.
 */
export { notePreviewCacheChanged }

function readCachedPreviewPathSync(url: string, directory?: string): string | null {
  const path = previewCachePathForUrl(url, directory)
  const now = Date.now()
  const known = rememberedPreviewLookup(path, now)
  if (known) return known.path
  let found: string | null = null
  try {
    // One stat (no exists + stat pair); a missing file returns undefined instead of throwing.
    const info = statSync(path, { throwIfNoEntry: false })
    if (info && info.size >= 128) found = path
  } catch {
    found = null
  }
  rememberPreviewLookup(path, found, now)
  return found
}

/** Resolve settings/create the cache directory only once for a batch of cards. */
export function createCachedPreviewLookup(): (url: string) => string | undefined {
  let directory: string | undefined
  const paths = new Map<string, string | undefined>()
  return (url) => {
    if (!paths.has(url)) {
      directory ??= getPreviewCacheDir()
      paths.set(url, readCachedPreviewPathSync(url, directory) ?? undefined)
    }
    return paths.get(url)
  }
}

/** True when a stored preview URL can actually be shown (remote OK, or local file exists). */
export function isUsableStoredPreviewUrl(url?: string | null): boolean {
  const trimmed = url?.trim()
  if (!trimmed) return false
  if (/^https?:\/\//i.test(trimmed) || /^media:\/\//i.test(trimmed) || /^data:/i.test(trimmed)) {
    return true
  }
  // Windows / POSIX absolute path — must exist on disk (dead cache paths → No image).
  if (trimmed.includes('\\') || /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith('/')) {
    try {
      return existsSync(trimmed) && statSync(trimmed).size >= 128
    } catch {
      return false
    }
  }
  return false
}

/** Drop missing local files; keep HTTPS / media / data. */
export function filterUsablePreviewUrls(urls: string[] | undefined): string[] {
  if (!urls?.length) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of urls) {
    const u = raw?.trim()
    if (!u || seen.has(u) || !isUsableStoredPreviewUrl(u)) continue
    seen.add(u)
    out.push(u)
  }
  return out
}
