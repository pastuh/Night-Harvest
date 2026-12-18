// One request resolves a Civitai download. GET /api/download/models/{id} with
// redirect: 'manual', the Bearer key and a non-browser User-Agent; the answer is classified and a granted
// answer's signed Location is returned for the transfer. The key goes only to https civitai.com /
// civitai.red. The Location carries an access token: it is never put in a message, log or stored row.
import { DOWNLOAD_REASON_TEXT, downloadReason } from '../shared/download-reasons'
import { formatCivitaiHttpError } from '../shared/network-retry'

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>

const CIVITAI_SITE_HOSTS = new Set(['civitai.com', 'www.civitai.com', 'civitai.red', 'www.civitai.red'])
/** com ↔ red (or www) redirects of the same file; each one is another API request. */
const MAX_API_HOPS = 2
const RESOLVE_TIMEOUT_MS = 60_000
const ERROR_BODY_LIMIT = 4096
/** A signed link that has expired: S3-style hosts answer 403, others 401 or 410. */
const EXPIRED_LINK_STATUSES = new Set([401, 403, 410])
const LOGIN_PATH_RE = /^\/(?:login|api\/auth\/)/i

type CivitaiResolveOutcome =
  | { kind: 'granted'; status: number; location: string }
  | { kind: 'early_access'; status: number; deadline?: string }
  | { kind: 'auth'; status: number; loginPage: boolean; page?: string }
  | { kind: 'forbidden'; status: number; page?: string }
  | { kind: 'rate_limited'; status: number }
  | { kind: 'cloudflare'; status: number }
  | { kind: 'http_error'; status: number }
  | { kind: 'unexpected'; status: number; detail: string }

type CivitaiRefusal = Exclude<CivitaiResolveOutcome, { kind: 'granted' }>

interface CivitaiResolveOptions {
  fetch: FetchLike
  apiKey: string
  userAgent: string
  signal?: AbortSignal
  timeoutMs?: number
}

/**
 * Not a browser agent, so Civitai answers a refusal as JSON, not a page redirect; and not the app
 * name. It is what Node's fetch sends by itself, so the download call looks like every other Civitai API call.
 */
export function civitaiUserAgent(): string {
  return 'node'
}

function parseUrl(raw: string, base?: string): URL | null {
  try {
    return new URL(raw, base)
  } catch {
    return null
  }
}

/** https on civitai.com / civitai.red (with or without www), default port, no user info. */
function isCivitaiSite(url: URL): boolean {
  return url.protocol === 'https:' && CIVITAI_SITE_HOSTS.has(url.hostname.toLowerCase()) &&
    !url.username && !url.password && url.port === ''
}

/** The only URLs that may receive the API key. */
export function isCivitaiApiDownloadUrl(raw: string): boolean {
  const url = parseUrl(raw)
  return Boolean(url && isCivitaiSite(url) && /^\/api\/download\//i.test(url.pathname))
}

/** The API URL for messages: it names only the version and file, but a `token` query is dropped. */
function apiUrlForMessage(raw: string): string {
  const url = parseUrl(raw)
  if (!url) return 'Civitai download link'
  url.searchParams.delete('token')
  return url.href
}

/** The 401/403/410 status of a transfer error that may mean the signed link expired. */
export function expiredLinkStatus(err: unknown): number | null {
  const status = (err as { httpStatus?: unknown } | null)?.httpStatus
  return typeof status === 'number' && EXPIRED_LINK_STATUSES.has(status) ? status : null
}

/** Message, in the formats classifyDownloadFailure already knows, for a refused resolve. */
function refusalMessage(apiUrl: string, outcome: CivitaiRefusal): string {
  const shown = apiUrlForMessage(apiUrl)
  switch (outcome.kind) {
    case 'auth':
      return outcome.loginPage ? 'Civitai login required — add your API key in Settings' : `Download failed ${outcome.status}: ${shown}`
    case 'cloudflare':
      return outcome.status === 429 ? DOWNLOAD_REASON_TEXT.cloudflareRateLimited : DOWNLOAD_REASON_TEXT.cloudflareChallenge
    case 'unexpected':
      return `Civitai answered the download link request with ${outcome.status} (${outcome.detail}): ${shown}`
    default:
      return `Download failed ${outcome.status}: ${shown}`
  }
}

type CivitaiDownloadErrorKind = 'resolve' | 'storage'

/** Thrown for a refused resolve or a refused signed link. `civitaiDownload` is checked, not the class. */
class CivitaiDownloadError extends Error {
  readonly civitaiDownload: CivitaiDownloadErrorKind
  readonly outcome?: CivitaiRefusal
  readonly status: number

  constructor(kind: CivitaiDownloadErrorKind, message: string, status: number, outcome?: CivitaiRefusal) {
    super(message)
    this.name = 'CivitaiDownloadError'
    this.civitaiDownload = kind
    this.status = status
    this.outcome = outcome
  }
}

export function civitaiResolveError(apiUrl: string, outcome: CivitaiRefusal): CivitaiDownloadError {
  return new CivitaiDownloadError('resolve', refusalMessage(apiUrl, outcome), outcome.status, outcome)
}

/** The signed link was refused again after a fresh resolve. */
export function storageRefusedError(status: number): CivitaiDownloadError {
  return new CivitaiDownloadError('storage', downloadReason('storageRefused', { status }).reason, status)
}

export function civitaiDownloadErrorOf(err: unknown): CivitaiDownloadError | null {
  const kind = (err as { civitaiDownload?: unknown } | null)?.civitaiDownload
  return kind === 'resolve' || kind === 'storage' ? (err as CivitaiDownloadError) : null
}

/** A resolve refused for a reason that may differ on the other Civitai host (mature content on .com). */
export function isDomainRefusal(err: unknown): boolean {
  const known = civitaiDownloadErrorOf(err)
  return known?.civitaiDownload === 'resolve' && (known.outcome?.kind === 'auth' || known.outcome?.kind === 'forbidden')
}

async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  } catch {
    /* already closed */
  }
}

/** At most ERROR_BODY_LIMIT bytes of an error answer; a body that fails to read counts as empty. */
async function readErrorBody(response: Response): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (size < ERROR_BODY_LIMIT) {
      const { done, value } = await reader.read()
      if (done || !value) break
      chunks.push(value)
      size += value.length
    }
  } catch {
    /* keep what arrived */
  } finally {
    await reader.cancel().catch(() => {})
  }
  return Buffer.concat(chunks).subarray(0, ERROR_BODY_LIMIT).toString('utf8')
}

function earlyAccessDeadline(body: string): { earlyAccess: boolean; deadline?: string } {
  try {
    const parsed = JSON.parse(body) as { error?: unknown; deadline?: unknown }
    if (typeof parsed.error !== 'string' || parsed.error.trim().toLowerCase() !== 'early access') return { earlyAccess: false }
    const raw = parsed.deadline
    const time = typeof raw === 'string' || typeof raw === 'number' ? Date.parse(String(raw)) : NaN
    return Number.isFinite(time) ? { earlyAccess: true, deadline: new Date(time).toISOString() } : { earlyAccess: true }
  } catch {
    return { earlyAccess: false }
  }
}

function isCloudflarePage(status: number, body: string): boolean {
  const text = formatCivitaiHttpError(status, body)
  return text === DOWNLOAD_REASON_TEXT.cloudflareChallenge || text === DOWNLOAD_REASON_TEXT.cloudflareRateLimited
}

type Step = { outcome: CivitaiResolveOutcome } | { hop: URL }

/** One request; the timeout also covers reading or cancelling the answer's body. */
async function requestOnce(url: URL, hop: number, options: CivitaiResolveOptions): Promise<Step> {
  if (options.signal?.aborted) throw new DOMException('This operation was aborted', 'AbortError')
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  options.signal?.addEventListener('abort', onAbort, { once: true })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, options.timeoutMs ?? RESOLVE_TIMEOUT_MS)
  const headers: Record<string, string> = { 'User-Agent': options.userAgent, Accept: '*/*' }
  if (options.apiKey.trim()) headers.Authorization = `Bearer ${options.apiKey.trim()}`
  try {
    const response = await options.fetch(url.href, { method: 'GET', headers, redirect: 'manual', signal: controller.signal })
    return await classify(response, url, hop)
  } catch (err) {
    // Same text as the old single-stream timeout, so the queue treats it the same way.
    if (timedOut && !options.signal?.aborted) throw new Error('Download timed out waiting for data — check API key and network')
    throw err
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onAbort)
  }
}

async function classify(response: Response, current: URL, hop: number): Promise<Step> {
  const status = response.status
  if (status >= 300 && status < 400) {
    await cancelBody(response)
    const raw = response.headers.get('location')
    if (!raw) return { outcome: { kind: 'unexpected', status, detail: 'redirect without a Location' } }
    const target = parseUrl(raw, current.href)
    if (!target) return { outcome: { kind: 'unexpected', status, detail: 'unreadable Location' } }
    if (target.protocol !== 'https:') return { outcome: { kind: 'unexpected', status, detail: `insecure link (${target.protocol})` } }
    if (target.username || target.password) return { outcome: { kind: 'unexpected', status, detail: 'link with user info' } }
    if (CIVITAI_SITE_HOSTS.has(target.hostname.toLowerCase())) {
      const sameFile = isCivitaiApiDownloadUrl(target.href) && target.pathname === current.pathname &&
        target.search === current.search
      if (sameFile) {
        if (hop >= MAX_API_HOPS) return { outcome: { kind: 'unexpected', status, detail: 'too many hops between Civitai hosts' } }
        return { hop: target }
      }
      // A Civitai page carries no token; its path (never the query) helps the live test.
      const page = target.pathname.slice(0, 120)
      if (LOGIN_PATH_RE.test(target.pathname)) return { outcome: { kind: 'auth', status, loginPage: true, page } }
      return { outcome: { kind: 'forbidden', status, page } }
    }
    return { outcome: { kind: 'granted', status, location: target.href } }
  }
  if (status >= 200 && status < 300) {
    const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().slice(0, 60)
    await cancelBody(response)
    if (/text\/html/i.test(type)) return { outcome: { kind: 'auth', status, loginPage: true } }
    return { outcome: { kind: 'unexpected', status, detail: `content type ${type || 'unknown'} instead of a link` } }
  }
  const body = status >= 400 ? await readErrorBody(response) : (await cancelBody(response), '')
  if (status === 401) return { outcome: { kind: 'auth', status, loginPage: false } }
  if (status === 429) return { outcome: { kind: 'rate_limited', status } }
  if (isCloudflarePage(status, body)) return { outcome: { kind: 'cloudflare', status } }
  if (status === 403) {
    const early = earlyAccessDeadline(body)
    if (early.earlyAccess) {
      return { outcome: early.deadline ? { kind: 'early_access', status, deadline: early.deadline } : { kind: 'early_access', status } }
    }
    return { outcome: { kind: 'forbidden', status } }
  }
  return { outcome: { kind: 'http_error', status } }
}

/**
 * One GET of a Civitai API download URL (plus at most MAX_API_HOPS same-file hops between Civitai
 * hosts). Network errors and aborts are thrown; every answer is returned as an outcome.
 */
export async function resolveCivitaiDownload(apiUrl: string, options: CivitaiResolveOptions): Promise<CivitaiResolveOutcome> {
  let current = parseUrl(apiUrl)
  if (!current || !isCivitaiApiDownloadUrl(apiUrl)) throw new Error('Not a Civitai download link')
  for (let hop = 0; ; hop++) {
    const step = await requestOnce(current, hop, options)
    if ('outcome' in step) return step.outcome
    current = step.hop
  }
}
