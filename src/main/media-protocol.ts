import { createReadStream } from 'fs'
import { realpath, stat } from 'fs/promises'
import { extname } from 'path'
import { Readable } from 'stream'
import { mediaProtocolFilePath } from '../shared/media-url'
import { isAllowedMediaPath } from './media-allowlist'

export interface MediaRequestDeps {
  /** Folders media:// may serve from (library output folders, preview and video caches). */
  roots: () => string[]
  /** Must not touch the disk: Chromium opening a file on a missing drive freezes the app. */
  isReachable: (path: string) => boolean
  /** Called with the served file and its mtime (a cache hit refreshes the LRU clock). */
  onServed?: (path: string, mtimeMs: number) => void
}

const MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  avif: 'image/avif', bmp: 'image/bmp', mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime'
}

/** Async (the request path never blocks the main thread on a slow or sleeping drive). */
async function realpathOrNull(path: string): Promise<string | null> {
  try {
    return await realpath(path)
  } catch {
    return null
  }
}

/**
 * The real paths of the roots, kept briefly for the same roots list (every thumbnail is one request). A
 * list where a root failed to resolve (drive not mounted yet, folder created later) is not kept: the next request
 * resolves the roots again.
 */
const ROOTS_MEMORY_MS = 30_000
let rootsMemory: { key: string; at: number; real: Promise<string[]> } | null = null
function realRootsOf(roots: string[], isReachable: (path: string) => boolean): Promise<string[]> {
  const reachable = roots.filter(isReachable)
  const key = reachable.join('\n')
  const now = Date.now()
  if (rootsMemory && rootsMemory.key === key && now - rootsMemory.at < ROOTS_MEMORY_MS) return rootsMemory.real
  const resolved = Promise.all(reachable.map(realpathOrNull))
  const real = resolved.then((list) => list.filter((r): r is string => r !== null))
  const entry = { key, at: now, real }
  rootsMemory = entry
  void resolved.then((list) => {
    if (list.includes(null) && rootsMemory === entry) rootsMemory = null
  })
  return real
}

/** One `bytes=` range; null = serve the whole file, 'invalid' = 416. Multiple ranges are ignored. */
export function parseByteRange(header: string | null, size: number): { start: number; end: number } | null | 'invalid' {
  const match = header?.trim().match(/^bytes=(\d*)-(\d*)$/i)
  if (!match || (!match[1] && !match[2])) return null
  if (!match[1]) {
    const suffix = Number(match[2])
    if (suffix === 0 || size === 0) return 'invalid'
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = Number(match[1])
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  if (start >= size || end < start) return 'invalid'
  return { start, end }
}

async function serveFile(filePath: string, request: Request, onServed?: MediaRequestDeps['onServed']): Promise<Response> {
  const info = await stat(filePath)
  if (!info.isFile()) return new Response(null, { status: 404 })
  try {
    onServed?.(filePath, info.mtimeMs)
  } catch {
    /* best effort */
  }
  const size = info.size
  const headers = new Headers({
    'Content-Type': MIME[extname(filePath).slice(1).toLowerCase()] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes'
  })
  const range = parseByteRange(request.headers.get('range'), size)
  if (range === 'invalid') {
    headers.set('Content-Range', `bytes */${size}`)
    return new Response(null, { status: 416, headers })
  }
  const { start, end } = range ?? { start: 0, end: size - 1 }
  headers.set('Content-Length', String(size === 0 ? 0 : end - start + 1))
  if (range) headers.set('Content-Range', `bytes ${start}-${end}/${size}`)
  const status = range ? 206 : 200
  if (request.method === 'HEAD' || size === 0) return new Response(null, { status, headers })
  const body = Readable.toWeb(createReadStream(filePath, { start, end })) as unknown as ReadableStream
  return new Response(body, { status, headers })
}

/** Serve a media:// request only for an image or video inside the allowed roots. */
export function createMediaRequestHandler(deps: MediaRequestDeps): (request: Request) => Promise<Response> {
  return async (request) => {
    const filePath = mediaProtocolFilePath(request.url)
    if (!filePath || !deps.isReachable(filePath)) return new Response(null, { status: 404 })
    const roots = deps.roots()
    if (!isAllowedMediaPath(filePath, roots)) return new Response(null, { status: 403 })
    // A junction or symlink inside a root must not lead outside the roots.
    const [real, realRoots] = await Promise.all([realpathOrNull(filePath), realRootsOf(roots, deps.isReachable)])
    if (!real) return new Response(null, { status: 404 })
    if (!isAllowedMediaPath(real, [...roots, ...realRoots])) return new Response(null, { status: 403 })
    return serveFile(real, request, deps.onServed)
  }
}
