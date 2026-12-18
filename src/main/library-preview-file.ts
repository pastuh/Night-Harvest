import { readFile, stat, unlink, writeFile } from 'fs/promises'
import { mediaProtocolFilePath } from '../shared/media-url'
import { isCivitaiVideoPreviewUrl } from '../shared/utils'
import { getPreviewCacheDir } from './media-cache-path'
import { previewCachePathForUrl } from './preview-cache-sync'
import { fetchFirstWorkingPreview, type FetchedPreview } from './preview-fetch'

export async function readPreviewFromDisk(previewPath: string): Promise<FetchedPreview | null> {
  if (!previewPath) return null
  try {
    if ((await stat(previewPath)).size < 128) return null
    const buffer = await readFile(previewPath)
    return { url: previewPath, base64: buffer.toString('base64'), mime: 'image/jpeg', buffer }
  } catch { return null }
}

/** Reuse the Browse cover before making any new CDN request for a download. */
export async function resolvePreviewFile(
  previewPath: string,
  candidateUrls: string[]
): Promise<{ preview: FetchedPreview; warning?: string } | { preview: null; warning: string }> {
  const onDisk = await readPreviewFromDisk(previewPath)
  if (onDisk) return { preview: onDisk }

  let cacheDirectory: string | undefined
  for (const candidate of candidateUrls) {
    if (isCivitaiVideoPreviewUrl(candidate)) continue
    let local: string | undefined
    try {
      local = /^https?:\/\//i.test(candidate)
        ? previewCachePathForUrl(candidate, cacheDirectory ??= getPreviewCacheDir())
        : candidate.startsWith('media://') ? mediaProtocolFilePath(candidate) : candidate
    } catch { continue /* An unavailable optional cache must not fail the model download. */ }
    const cached = local ? await readPreviewFromDisk(local) : null
    if (!cached) continue
    await writeFile(previewPath, cached.buffer)
    return { preview: cached }
  }

  const remote = candidateUrls.filter(url => /^https?:\/\//i.test(url))
  if (remote.length) {
    const fetched = await fetchFirstWorkingPreview(remote.slice(0, 6))
    if (fetched) {
      await writeFile(previewPath, fetched.buffer)
      return { preview: fetched }
    }
  }

  // An empty placeholder would prevent later Library repair from trying again.
  try { if ((await stat(previewPath)).size < 128) await unlink(previewPath) } catch { /* absent */ }
  return { preview: null, warning: 'Downloaded without preview image' }
}
