import { mkdir, rename, stat, unlink, writeFile } from 'fs/promises'
import { basename } from 'path'
import { fetchFirstWorkingPreview } from './preview-fetch'
import { previewCacheDirPath } from './media-cache-path'
import { previewCachePathForUrl } from './preview-cache-sync'
import { notePreviewCacheChanged } from './preview-lookup-memory'
import { appendCacheIndex, touchCacheFile } from './preview-cache-evict'

/** Keep background warming gentle; image requests have reserved capacity so they never wait behind it. */
const WORKERS = 2
const MAX_ACTIVE = 6
type CacheOptions = { force?: boolean; fetcher?: typeof fetch; interactive?: boolean }
type CacheWork = {
  interactive: boolean
  started: boolean
  /** Queued in call order but not startable until its disk check finds a miss. */
  checking: boolean
  options?: CacheOptions
  run: () => Promise<void>
}
const pending = new Map<string, { promise: Promise<string | null>; work: CacheWork }>()
const queue: CacheWork[] = []
let active = 0
let backgroundActive = 0
/** Cache folders created (or being created) in this process; a folder removed later is recreated on ENOENT. */
const createdDirs = new Map<string, Promise<string>>()

function pump(): void {
  while (active < MAX_ACTIVE && queue.length) {
    const hot = queue.findIndex(work => work.interactive)
    if (hot < 0 && backgroundActive >= WORKERS) return
    const next = hot < 0 ? 0 : hot
    if (queue[next].checking) return
    const [work] = queue.splice(next, 1)
    work.started = true
    const background = !work.interactive
    active++
    if (background) backgroundActive++
    void work.run().finally(() => {
      active--
      if (background) backgroundActive--
      pump()
    })
  }
}

function ensureDir(directory: string): Promise<string> {
  let ready = createdDirs.get(directory)
  if (!ready) {
    ready = mkdir(directory, { recursive: true }).then(() => directory)
    createdDirs.set(directory, ready)
    ready.catch(() => createdDirs.delete(directory))
  }
  return ready
}

function cacheDir(): Promise<string> {
  return ensureDir(previewCacheDirPath())
}

async function isFileAtLeast128Bytes(path: string): Promise<boolean> {
  try {
    return (await stat(path)).size >= 128
  } catch {
    return false
  }
}

export async function readCachedPreviewPath(url: string, directory?: string): Promise<string | null> {
  const path = previewCachePathForUrl(url, directory ?? await cacheDir())
  try {
    const info = await stat(path)
    if (info.size < 128) return null
    void touchCacheFile(path, info.mtimeMs)
    return path
  } catch {
    return null
  }
}

async function removeCachedPreview(url: string, directory: string): Promise<void> {
  const path = previewCachePathForUrl(url, directory)
  try {
    await unlink(path)
  } catch {
    /* missing or locked */
  }
  notePreviewCacheChanged(path)
}

/** Remove a cached preview file so the next resolve re-downloads it. */
async function invalidateCachedPreview(url: string): Promise<void> {
  const trimmed = url?.trim()
  if (!trimmed || !trimmed.startsWith('http://') && !trimmed.startsWith('https://')) return
  await removeCachedPreview(trimmed, previewCacheDirPath())
}

export async function invalidateCachedPreviews(urls: string[]): Promise<void> {
  for (const url of urls) await invalidateCachedPreview(url)
}

/** Download one remote preview to disk when missing; return local path or null. */
export function cachePreviewUrl(
  url: string,
  options?: CacheOptions
): Promise<string | null> {
  const key = url.trim()
  const inFlight = pending.get(key)
  if (inFlight) {
    if (!inFlight.work.started && (options?.interactive || options?.force)) {
      if (options?.interactive) inFlight.work.interactive = true
      inFlight.work.options = { ...inFlight.work.options, ...options }
      pump()
    }
    return inFlight.promise
  }
  const remote = /^https?:\/\//i.test(key)
  const checkDisk = remote && !options?.force
  const work: CacheWork = {
    interactive: options?.interactive === true, started: false, checking: checkDisk, options, run: async () => {}
  }
  let directory: Promise<string> | undefined
  const requestDir = (): Promise<string> => (directory ??= cacheDir())
  const task = new Promise<string | null>((resolve) => {
    work.run = async () => {
      try {
        resolve(await downloadPreviewUrl(key, work.options, remote ? await requestDir() : undefined, checkDisk))
      } catch {
        resolve(null)
      }
    }
    // Queued now to keep call order; a disk hit leaves the queue without waiting behind CDN downloads.
    queue.push(work)
    if (!checkDisk) return
    const miss = (): void => {
      work.checking = false
      pump()
    }
    // A sync throw of the folder lookup (locked settings) becomes a miss, so the work never stays checking.
    Promise.resolve().then(requestDir).then((dir) => readCachedPreviewPath(key, dir)).then((existing) => {
      // A force call may have joined while the disk was checked.
      if (!existing || work.options?.force) return miss()
      const index = queue.indexOf(work)
      if (index >= 0) queue.splice(index, 1)
      resolve(existing)
      pump()
    }, miss)
  }).finally(() => pending.delete(key))
  pending.set(key, { promise: task, work })
  pump()
  return task
}

async function writeIntoCacheDir(file: string, data: Buffer, directory: string): Promise<void> {
  try {
    await writeFile(file, data)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    createdDirs.delete(directory)
    await ensureDir(directory)
    await writeFile(file, data)
  }
}

async function downloadPreviewUrl(
  url: string,
  options?: { force?: boolean; fetcher?: typeof fetch },
  directory?: string,
  diskChecked = false
): Promise<string | null> {
  const trimmed = url?.trim()
  if (!trimmed || trimmed.startsWith('media://')) return null
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
    return (await isFileAtLeast128Bytes(trimmed)) ? trimmed : null
  }
  const dir = directory ?? await cacheDir()

  if (options?.force) await removeCachedPreview(trimmed, dir)

  // A second disk check right after the queue's own miss would only reorder the downloads.
  if (options?.force || !diskChecked) {
    const existing = await readCachedPreviewPath(trimmed, dir)
    if (existing) return existing
  }

  const fetched = await fetchFirstWorkingPreview([trimmed], options)
  if (!fetched) return null

  const path = previewCachePathForUrl(trimmed, dir)
  const temporary = `${path}.${process.pid}.tmp`
  try {
    await writeIntoCacheDir(temporary, fetched.buffer, dir)
    await rename(temporary, path)
    notePreviewCacheChanged(path)
    appendCacheIndex(dir, basename(path), trimmed).catch(() => {})
    return path
  } catch {
    try {
      await unlink(temporary)
    } catch {
      /* ignore */
    }
    return null
  }
}

/** Prefer cached local paths; keep original HTTPS as fallback when media:// fails in UI. */
export async function resolveCachedPreviewUrls(
  urls: string[],
  options?: { force?: boolean; /** Skip network download — use disk hit or keep HTTPS. */ deferDownload?: boolean }
): Promise<string[]> {
  const unique = urls.filter(Boolean)
  if (!unique.length) return []

  const out: string[] = []
  const seen = new Set<string>()
  const deferDownload = options?.deferDownload === true

  if (deferDownload) {
    let directory: Promise<string> | undefined
    for (const url of unique) {
      const remote = url.startsWith('http://') || url.startsWith('https://')
      if (options?.force && remote) await invalidateCachedPreview(url)
      const existing = remote
        ? options?.force ? null : await readCachedPreviewPath(url, await (directory ??= cacheDir()))
        : (await isFileAtLeast128Bytes(url)) ? url : null
      if (existing && !seen.has(existing)) {
        seen.add(existing)
        out.push(existing)
      }
      if (url && !seen.has(url)) {
        seen.add(url)
        out.push(url)
      }
      // Visible <img> requests populate the cache through preview://. Merely
      // listing a page must not queue downloads for every offscreen gallery.
    }
    return out
  }

  let index = 0
  const workerCount = Math.min(WORKERS, unique.length)
  const results = new Array<string | null>(unique.length).fill(null)

  async function worker(): Promise<void> {
    while (index < unique.length) {
      const i = index++
      const url = unique[i]
      results[i] = (await cachePreviewUrl(url, options)) ?? url
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()))

  for (let i = 0; i < results.length; i++) {
    const entry = results[i]
    const original = unique[i]
    if (entry && !seen.has(entry)) {
      seen.add(entry)
      out.push(entry)
    }
    // Local cache path first, CDN second — Early access cards used to store only the
    // disk path; if media:// failed to load, the card stuck on "No image".
    if (
      entry &&
      original &&
      entry !== original &&
      /^https?:\/\//i.test(original) &&
      !seen.has(original)
    ) {
      seen.add(original)
      out.push(original)
    }
  }
  return out
}
