import { lstat, readdir, rmdir, unlink } from 'fs/promises'
import { isAbsolute, join, resolve } from 'path'

// Hover videos play from the remote Civitai URL and are never stored on disk. The old disk cache
// <cache root>/video-previews (configured and default cache root) is removed after startup: only its cache files
// (cache entries, the index and download temporaries), then the folder when that leaves it empty. Anything else in it,
// a link in its place and every other folder stay. Runs on every start (idempotent), never throws.

const VIDEO_PREVIEW_CACHE_FOLDER = 'video-previews'
/** The cleanup starts this long after startup, off the startup path. */
export const VIDEO_PREVIEW_CLEANUP_DELAY_MS = 20_000

const CACHE_FILE = /^[0-9a-f]{64}\.(mp4|webm|mov|m4v)$/
const TEMPORARY_FILE = /^[0-9a-f]{64}\.(mp4|webm|mov|m4v)\.\d+(\.\d+)?\.tmp$/
const INDEX_FILE = /^cache-index\.jsonl(\.\d+\.tmp)?$/

interface VideoPreviewCleanupResult {
  removedFiles: number
  removedFolders: string[]
  keptFolders: string[]
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const isCacheName = (name: string): boolean => CACHE_FILE.test(name) || TEMPORARY_FILE.test(name) || INDEX_FILE.test(name)

/** Removes `<root>/video-previews` of every (absolute) root once; logs what it removed or had to keep. */
export async function removeVideoPreviewCache(
  cacheRoots: string[],
  log: (message: string) => void = () => {}
): Promise<VideoPreviewCleanupResult> {
  const result: VideoPreviewCleanupResult = { removedFiles: 0, removedFolders: [], keptFolders: [] }
  const seen = new Set<string>()
  for (const root of cacheRoots) {
    const trimmed = typeof root === 'string' ? root.trim() : ''
    if (!trimmed || !isAbsolute(trimmed)) continue
    const folder = join(resolve(trimmed), VIDEO_PREVIEW_CACHE_FOLDER)
    const key = process.platform === 'win32' ? folder.toLowerCase() : folder
    if (seen.has(key)) continue
    seen.add(key)
    try {
      await removeFolder(folder, result, log)
    } catch (error) {
      result.keptFolders.push(folder)
      log(`[preview-cache] Old hover video cache ${folder} could not be removed: ${errorText(error)}`)
    }
  }
  return result
}

async function removeFolder(folder: string, result: VideoPreviewCleanupResult, log: (message: string) => void): Promise<void> {
  let info
  try {
    info = await lstat(folder)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return
    throw error
  }
  if (info.isSymbolicLink() || !info.isDirectory()) {
    result.keptFolders.push(folder)
    log(`[preview-cache] Old hover video cache ${folder} is not a plain folder; left as it is`)
    return
  }
  let removed = 0
  for (const name of await readdir(folder)) {
    if (!isCacheName(name)) continue
    const file = join(folder, name)
    try {
      if (!(await lstat(file)).isFile()) continue
      await unlink(file)
      removed++
    } catch {
      /* in use or gone: it stays and the folder with it */
    }
  }
  result.removedFiles += removed
  try {
    await rmdir(folder)
    result.removedFolders.push(folder)
    log(`[preview-cache] Old hover video cache removed: ${folder} (${removed} file(s))`)
  } catch {
    result.keptFolders.push(folder)
    log(`[preview-cache] Old hover video cache ${folder}: ${removed} file(s) removed; the folder still holds other entries and stays`)
  }
}
