// A Missing model (Civitai API 404) may still be served by the site download link or be
// gone for good. One GET of /api/download/models/{versionId} per host with redirect: 'manual' tells which,
// without transferring the file. Only a 404 (or 410) on every host is a "not served" verdict; a rate limit, a login
// answer or a network error gives none.
import type { CivitaiClientPool } from '../shared/civitai-client-pool'
import type { CivitaiDomain, MissingLinkStatus } from '../shared/types'
import { resolveCivitaiDownload, type FetchLike } from './download-resolver'

export interface DownloadLinkProbeDeps {
  fetch: FetchLike
  userAgent: string
  apiKey: () => string
}

export interface DownloadLinkProbe {
  status: MissingLinkStatus | null
  /** Civitai answered 429 / Cloudflare: stop asking for now. */
  throttled: boolean
}

const PROBE_TIMEOUT_MS = 20_000
const GONE_STATUSES = new Set([404, 410])
/** A verdict younger than this is reused: each served-link check is a real download request to Civitai. */
const LINK_VERDICT_FRESH_MS = 24 * 60 * 60 * 1000

export function isLinkVerdictFresh(checkedAt: string | undefined, now = Date.now()): boolean {
  const at = checkedAt ? Date.parse(checkedAt) : NaN
  return Number.isFinite(at) && now - at >= 0 && now - at < LINK_VERDICT_FRESH_MS
}

let configured: DownloadLinkProbeDeps | null = null

/** Set once at startup (ipc-handlers.ts); without it no link is checked. */
export function configureDownloadLinkProbe(deps: DownloadLinkProbeDeps | null): void {
  configured = deps
}

export function downloadLinkProbeDeps(): DownloadLinkProbeDeps | null {
  return configured
}

export async function probeDownloadLink(
  pool: CivitaiClientPool,
  versionId: number,
  preferred: CivitaiDomain,
  deps: DownloadLinkProbeDeps
): Promise<DownloadLinkProbe> {
  // Civitai answers 404 to an anonymous request for content it hides from guests: no key, no verdict.
  const apiKey = deps.apiKey().trim()
  if (!apiKey) return { status: null, throttled: false }
  const domains: CivitaiDomain[] = [preferred, preferred === 'red' ? 'com' : 'red']
  let gone = 0
  for (const domain of domains) {
    let outcome: Awaited<ReturnType<typeof resolveCivitaiDownload>>
    try {
      outcome = await resolveCivitaiDownload(pool.forDomain(domain).getDownloadUrl(versionId), {
        fetch: deps.fetch,
        apiKey,
        userAgent: deps.userAgent,
        timeoutMs: PROBE_TIMEOUT_MS
      })
    } catch {
      continue
    }
    if (outcome.kind === 'granted' || outcome.kind === 'early_access') return { status: 'available', throttled: false }
    if (outcome.kind === 'rate_limited' || outcome.kind === 'cloudflare') return { status: null, throttled: true }
    if (outcome.kind === 'http_error' && GONE_STATUSES.has(outcome.status)) gone++
  }
  return { status: gone === domains.length ? 'not_found' : null, throttled: false }
}
