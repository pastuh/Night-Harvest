import { closeSync, createReadStream, createWriteStream, existsSync, mkdirSync, openSync, renameSync, unlinkSync, type WriteStream } from 'fs'
import { open } from 'fs/promises'
import { createHash } from 'node:crypto'
import { dirname } from 'path'
import { Readable, Transform } from 'stream'
import { pipeline } from 'stream/promises'
import { isRetryableNetworkError, sleep, withNetworkRetry } from '../shared/network-retry'
import { isDiskFullFailure } from '../shared/download-errors'
import { validateModelFile } from './model-file-validation'
import { incompleteReason } from '../shared/main-reasons'
import {
  civitaiResolveError,
  expiredLinkStatus,
  isCivitaiApiDownloadUrl,
  resolveCivitaiDownload,
  storageRefusedError,
  type FetchLike
} from './download-resolver'
const WRITE_HIGH_WATER_MARK = 4 * 1024 * 1024
const RANGE_HIGH_WATER_MARK = 256 * 1024
const MULTIPART_MIN_BYTES = 2 * 1024 * 1024
const DEFAULT_STREAMS = 8
const MAX_STREAMS = 32
/** Cap progress callbacks so UI/IPC stays light during fast single-stream transfers. */
const PROGRESS_REPORT_MS = 250
/** Multipart probe / range requests must not hang forever (queue stall used to be the only backstop). */
const NET_GET_TIMEOUT_MS = 60_000

/**
 * Multipart-specific failures (server returned a non-matching range length, short read, or
 * rejected the range request). These are safe to retry with fewer streams — the server may
 * throttle or cap concurrent range connections, so dropping from N to 4 streams often succeeds
 * where N failed. Distinct from network errors (handled by isRetryableNetworkError).
 */
const MULTIPART_FAILURE_RE = /\b(short read|multipart incomplete|range download failed)\b/i

const DEFAULT_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: '*/*',
  Referer: 'https://civitai.com/'
}

type DownloadTransferMode = 'multipart' | 'single'

interface DownloadOptions {
  streams?: number
  expectedSha256?: string
  onMode?: (info: { mode: DownloadTransferMode; streams: number }) => void
  /** Every request of this download (tests). Default: global fetch. */
  fetch?: FetchLike
  /**
   * Resolve a Civitai API URL once and transfer from the signed link. Absent = the old path
   * (browser User-Agent, redirect follow), which is the `legacyDownloadPath` kill switch.
   * `onGranted` runs after every granted resolve, including a re-resolve.
   */
  civitai?: { apiKey: string; userAgent: string; onGranted?: () => void }
}

/** A failed HTTP answer. The message names the host of a signed link, never its path or query. */
function httpError(message: string, status: number): Error {
  return Object.assign(new Error(message), { httpStatus: status })
}

/** Civitai API URLs are shown in full (old messages, domain matching); any other link only by host. */
function urlForMessage(url: string): string {
  if (!isDirectFileUrl(url)) return url
  try {
    return new URL(url).host || 'file host'
  } catch {
    return 'file host'
  }
}

function withoutCredentials(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    if (!/^(authorization|cookie|proxy-authorization)$/i.test(key)) out[key] = value
  }
  return out
}

const globalFetch: FetchLike = (input, init) => fetch(input, init)

async function validateDownloadedFile(tmpPath: string, destPath: string, expectedSha256?: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  validateModelFile(tmpPath, destPath)
  if (expectedSha256) {
    if (!/^[a-f0-9]{64}$/i.test(expectedSha256)) throw new Error('Invalid expected SHA256 from Civitai')
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(tmpPath, { highWaterMark: 1024 * 1024, signal })) hash.update(chunk)
    if (hash.digest('hex').toLowerCase() !== expectedSha256.toLowerCase()) throw new Error(incompleteReason('shaMismatch'))
  }
  signal?.throwIfAborted()
}

interface DownloadFileResult {
  mode: DownloadTransferMode
  streams: number
}

function ensureDir(dir: string): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
}

async function closeOutput(output: WriteStream): Promise<void> {
  output.destroy()
  if (!output.closed) await new Promise<void>((resolve) => output.once('close', resolve))
}

/**
 * Direct CDN/storage URL from Civitai API — safe for parallel byte ranges. Anything but an exact parsed https
 * Civitai API download URL (isCivitaiApiDownloadUrl) is direct, so a look-alike host or path never gets the key.
 */
function isDirectFileUrl(url: string): boolean {
  return !isCivitaiApiDownloadUrl(url)
}

function headersForDownloadUrl(url: string, headers: Record<string, string>): Record<string, string> {
  const h = { ...DEFAULT_HEADERS, ...headers }
  return isDirectFileUrl(url) ? withoutCredentials(h) : h
}

function looksLikeHtmlPayload(chunk: Uint8Array): boolean {
  const head = Buffer.from(chunk.subarray(0, Math.min(128, chunk.length)))
    .toString('utf8')
    .trimStart()
    .toLowerCase()
  return head.startsWith('<!doctype') || head.startsWith('<html') || head.includes('<html')
}

/** First `length` bytes of a file, without reading a multi-GB partial model into memory. */
async function readFileHead(filePath: string, length: number): Promise<Buffer> {
  const handle = await open(filePath, 'r')
  try {
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

async function withDownloadResponse<T>(
  net: FetchLike,
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal | undefined,
  consume: (response: Response, keepAlive: () => void, signal: AbortSignal) => Promise<T>
): Promise<T> {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  let timer: ReturnType<typeof setTimeout>
  const keepAlive = () => {
    clearTimeout(timer)
    timer = setTimeout(() => controller.abort(), NET_GET_TIMEOUT_MS)
  }
  keepAlive()
  try {
    const response = await net(url, { method: 'GET', headers, redirect: 'follow', signal: controller.signal })
    return await consume(response, keepAlive, controller.signal)
  } catch (err) {
    if (controller.signal.aborted && !signal?.aborted) throw new Error('Download request timed out waiting for data')
    throw err
  } finally {
    clearTimeout(timer!)
    signal?.removeEventListener('abort', onAbort)
    controller.abort()
  }
}

async function probeRemoteFile(
  net: FetchLike,
  url: string,
  headers: Record<string, string>,
  signal?: AbortSignal
): Promise<{ total: number; ranged: boolean }> {
  return withDownloadResponse(net, url, { ...headers, Range: 'bytes=0-0' }, signal, async (res) => {
    // A server may ignore Range and send a multi-GB body. Inspect headers only,
    // then cancel it immediately rather than downloading/buffering the whole file.
    try {
      if (res.status === 206) {
        const range = res.headers.get('content-range')?.match(/^bytes 0-0\/(\d+)$/i)
        const total = range ? Number(range[1]) : 0
        return { total, ranged: total > 0 }
      }
      if (res.ok) return { total: Number(res.headers.get('content-length')) || 0, ranged: false }
      throw httpError(`Download failed ${res.status}: ${urlForMessage(url)}`, res.status)
    } finally {
      await res.body?.cancel()
    }
  })
}

async function downloadRange(
  net: FetchLike,
  url: string,
  headers: Record<string, string>,
  start: number,
  end: number,
  total: number,
  tmpPath: string,
  onBytes: (bytes: number) => void,
  signal?: AbortSignal
): Promise<void> {
  return withDownloadResponse(net, url, { ...headers, Range: `bytes=${start}-${end}` }, signal, async (res, keepAlive, requestSignal) => {
    if (res.status !== 206 || res.headers.get('content-range') !== `bytes ${start}-${end}/${total}`) {
      const message = `Range download failed ${res.status}: invalid Content-Range`
      throw res.status >= 400 ? httpError(message, res.status) : new Error(message)
    }
    if (!res.body) throw new Error('Range download failed: empty body')
    let received = 0
    const progress = new Transform({ highWaterMark: RANGE_HIGH_WATER_MARK,
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length
        if (received > end - start + 1) {
          callback(new Error('Range download failed: response exceeds requested range'))
          return
        }
        keepAlive()
        onBytes(received)
        callback(null, chunk)
      }
    })
    // Offset writes and stream backpressure bound RAM independently of file size.
    const output = createWriteStream(tmpPath, { flags: 'r+', start, highWaterMark: RANGE_HIGH_WATER_MARK })
    try {
      await pipeline(Readable.fromWeb(res.body as import('stream/web').ReadableStream), progress, output, {signal: requestSignal})
    } finally {
      await closeOutput(output)
    }
    if (received !== end - start + 1) throw new Error(`Range ${start}-${end} short read: got ${received} bytes`)
  })
}

async function downloadMultipart(
  net: FetchLike,
  url: string,
  destPath: string,
  headers: Record<string, string>,
  total: number,
  streams: number,
  onProgress?: (received: number, total: number) => void,
  signal?: AbortSignal,
  expectedSha256?: string
): Promise<void> {
  const tmpPath = `${destPath}.tmp`
  if (existsSync(tmpPath)) unlinkSync(tmpPath)

  closeSync(openSync(tmpPath, 'w'))
  const partSize = Math.ceil(total / streams)
  const partDone = new Array<number>(streams).fill(0)
  let lastReportAt = 0

  const report = () => {
    const received = partDone.reduce((sum, n) => sum + n, 0)
    const now = Date.now()
    if (received >= total || now - lastReportAt >= PROGRESS_REPORT_MS) {
      lastReportAt = now
      onProgress?.(Math.min(received, total), total)
    }
  }

  let succeeded = false
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  if (signal?.aborted) controller.abort()
  const tasks: Promise<void>[] = []
  try {
    for (let i = 0; i < streams; i++) {
      const start = i * partSize
      if (start >= total) break
      const end = Math.min(total - 1, start + partSize - 1)
      const partIndex = i
      tasks.push(
        downloadRange(net, url, headers, start, end, total, tmpPath, (bytes) => {
          partDone[partIndex] = bytes
          report()
        }, controller.signal)
      )
    }
    await Promise.all(tasks)
    const received = partDone.reduce((sum, n) => sum + n, 0)
    if (received !== total) {
      throw new Error(`Multipart incomplete: ${received} of ${total} bytes`)
    }
    onProgress?.(total, total)
    await validateDownloadedFile(tmpPath, destPath, expectedSha256, signal)
    succeeded = true
  } finally {
    controller.abort()
    // Every range must close its stream before the partial file can be deleted.
    await Promise.allSettled(tasks)
    signal?.removeEventListener('abort', onAbort)
    if (!succeeded) {
      // Abort/error path: drop the partial .tmp file so it cannot be mistaken for a finished download
      // or silently renamed later — caller (cleanupPartialDownload) only knows the final paths.
      try {
        unlinkSync(tmpPath)
      } catch {
        /* ignore */
      }
    }
  }

  if (existsSync(destPath)) unlinkSync(destPath)
  renameSync(tmpPath, destPath)
}

async function downloadSingle(
  net: FetchLike,
  url: string,
  destPath: string,
  headers: Record<string, string>,
  onProgress?: (received: number, total: number) => void,
  signal?: AbortSignal,
  expectedSha256?: string
): Promise<void> {
  const tmpPath = `${destPath}.tmp`
  if (existsSync(tmpPath)) unlinkSync(tmpPath)

  const fetchHeaders = headersForDownloadUrl(url, headers)
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  if (signal?.aborted) controller.abort()

  let firstByteTimer: ReturnType<typeof setTimeout> | undefined
  const armFirstByteTimeout = () => {
    clearTimeout(firstByteTimer)
    firstByteTimer = setTimeout(() => controller.abort(), 90_000)
  }

  try {
    armFirstByteTimeout()
    const res = await net(url, {
      method: 'GET',
      headers: fetchHeaders,
      redirect: 'follow',
      signal: controller.signal
    })

    if (res.status >= 400) {
      await res.body?.cancel().catch(() => {})
      throw httpError(`Download failed ${res.status}: ${urlForMessage(url)}`, res.status)
    }

    const contentType = res.headers.get('content-type') ?? ''
    if (/text\/html/i.test(contentType)) {
      throw new Error('Civitai login required — add your API key in Settings')
    }

    const total = Number(res.headers.get('content-length') ?? 0) || 0
    const webBody = res.body
    if (!webBody) throw new Error('Empty download response')

    const nodeBody = Readable.fromWeb(webBody as import('stream/web').ReadableStream)
    const fileStream = createWriteStream(tmpPath, { highWaterMark: WRITE_HIGH_WATER_MARK })
    let received = 0
    let checkedHtml = false
    let lastReportAt = 0

    const progressTap = new Transform({
      transform(chunk, _encoding, callback) {
        if (!checkedHtml && chunk.length > 0) {
          checkedHtml = true
          if (looksLikeHtmlPayload(chunk)) {
            callback(new Error('Civitai auth failed — check API key in Settings'))
            return
          }
        }
        clearTimeout(firstByteTimer)
        received += chunk.length
        const now = Date.now()
        if (now - lastReportAt >= PROGRESS_REPORT_MS || (total > 0 && received >= total)) {
          lastReportAt = now
          onProgress?.(received, total)
        }
        callback(null, chunk)
      }
    })

    try {
      await pipeline(nodeBody, progressTap, fileStream, {signal: controller.signal})
      onProgress?.(received, total)
    } catch (err) {
      if (!checkedHtml && existsSync(tmpPath)) {
        try {
          const head = (await readFileHead(tmpPath, 128)).toString('utf8').trimStart().toLowerCase()
          if (head.startsWith('<!doctype') || head.startsWith('<html')) {
            throw new Error('Civitai auth failed — check API key in Settings')
          }
        } catch (readErr) {
          if (readErr instanceof Error && readErr.message.includes('Civitai auth')) throw readErr
        }
      }
      throw err
    } finally {
      // Windows may reject unlink/rename while the async open/close is pending,
      // especially when HTML detection fails on the very first chunk.
      await closeOutput(fileStream)
    }

    await validateDownloadedFile(tmpPath, destPath, expectedSha256, signal)
    if (existsSync(destPath)) unlinkSync(destPath)
    renameSync(tmpPath, destPath)
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath)
    } catch {
      /* ignore */
    }
    if (controller.signal.aborted && !signal?.aborted) {
      throw new Error('Download timed out waiting for data — check API key and network')
    }
    throw err instanceof Error ? err : new Error(String(err))
  } finally {
    clearTimeout(firstByteTimer)
    signal?.removeEventListener('abort', onAbort)
  }
}

/**
 * Stream downloads to disk with backpressure. With `options.civitai`, a Civitai API URL is resolved
 * once and the signed link is transferred (multipart allowed); otherwise redirect: follow, and
 * multipart ranges only on direct CDN URLs — Civitai API links use a single stream (browser speed).
 */
export async function downloadToFile(
  url: string,
  destPath: string,
  headers: Record<string, string> = {},
  onProgress?: (received: number, total: number) => void,
  signal?: AbortSignal,
  options: DownloadOptions = {}
): Promise<DownloadFileResult> {
  const net = options.fetch ?? globalFetch
  if (options.civitai && isCivitaiApiDownloadUrl(url)) {
    return downloadViaCivitaiLink(net, options.civitai, url, destPath, headers, onProgress, signal, options)
  }
  // Resolver mode sends the key only to the Civitai API (look-alike or http hosts never get it).
  const plainHeaders = options.civitai ? withoutCredentials(headers) : headers
  return withNetworkRetry('download', () => downloadToFileOnce(net, url, destPath, plainHeaders, onProgress, signal, options, false), {
    attempts: 3,
    baseDelayMs: 2000
  })
}

/**
 * One resolve for the whole transfer: network retries and the multipart step-down reuse the signed
 * link. A link the file host refuses (expired) is resolved once more; a second refusal fails.
 */
async function downloadViaCivitaiLink(
  net: FetchLike,
  civitai: NonNullable<DownloadOptions['civitai']>,
  apiUrl: string,
  destPath: string,
  headers: Record<string, string>,
  onProgress: ((received: number, total: number) => void) | undefined,
  signal: AbortSignal | undefined,
  options: DownloadOptions
): Promise<DownloadFileResult> {
  const storageHeaders = withoutCredentials(headers)
  const resolveLink = async (): Promise<string> => {
    // Retried once only when no answer arrived (connection error); an answer is never asked again.
    const outcome = await withNetworkRetry(
      'download link',
      () => resolveCivitaiDownload(apiUrl, { fetch: net, apiKey: civitai.apiKey, userAgent: civitai.userAgent, signal }),
      { attempts: 2, baseDelayMs: 1000 }
    )
    if (outcome.kind !== 'granted') throw civitaiResolveError(apiUrl, outcome)
    civitai.onGranted?.()
    return outcome.location
  }
  let link = await resolveLink()
  let resolvedAgain = false
  for (;;) {
    try {
      const signedLink = link
      return await withNetworkRetry(
        'download',
        () => downloadToFileOnce(net, signedLink, destPath, storageHeaders, onProgress, signal, options, true),
        { attempts: 3, baseDelayMs: 2000 }
      )
    } catch (err) {
      const status = expiredLinkStatus(err)
      if (status == null || signal?.aborted) throw err
      if (resolvedAgain) throw storageRefusedError(status)
      resolvedAgain = true
      link = await resolveLink()
    }
  }
}

async function downloadToFileOnce(
  net: FetchLike,
  url: string,
  destPath: string,
  headers: Record<string, string>,
  onProgress: ((received: number, total: number) => void) | undefined,
  signal: AbortSignal | undefined,
  options: DownloadOptions,
  signedLink: boolean
): Promise<DownloadFileResult> {
  ensureDir(dirname(destPath))
  const fetchHeaders = headersForDownloadUrl(url, headers)
  const requestedStreams = Math.max(1, Math.min(MAX_STREAMS, options.streams ?? DEFAULT_STREAMS))
  const canMultipart = isDirectFileUrl(url)

  if (canMultipart && requestedStreams > 1) {
    const streamAttempts = [...new Set([requestedStreams, Math.min(4, requestedStreams), 1])]
    for (const streams of streamAttempts) {
      try {
        const probe = await probeRemoteFile(net, url, fetchHeaders, signal)
        const total = probe.total

        if (probe.ranged && total >= MULTIPART_MIN_BYTES && streams > 1) {
          options.onMode?.({ mode: 'multipart', streams })
          await downloadMultipart(net, url, destPath, fetchHeaders, total, streams, onProgress, signal, options.expectedSha256)
          return { mode: 'multipart', streams }
        }
        break
      } catch (err) {
        if (signal?.aborted) throw err
        // A refused signed link is the same for fewer streams: resolve again instead (downloadViaCivitaiLink).
        if (signedLink && expiredLinkStatus(err) != null) throw err
        const msg = err instanceof Error ? err.message : String(err)
        // A full disk fails the same way single-stream; do not download the whole file again.
        if (isDiskFullFailure(msg)) throw err
        if (streams === 1) break
        // Network errors AND multipart-specific failures (short read, rejected range) both warrant
        // a retry with fewer streams — the server may cap concurrent range connections. Without
        // this, a single bad range response would skip the 4-stream attempt and fall straight to
        // single-stream (much slower for large files).
        if (!isRetryableNetworkError(msg) && !MULTIPART_FAILURE_RE.test(msg)) break
        await sleep(1500)
      }
    }
  }

  options.onMode?.({ mode: 'single', streams: 1 })
  await downloadSingle(net, url, destPath, fetchHeaders, onProgress, signal, options.expectedSha256)
  return { mode: 'single', streams: 1 }
}
