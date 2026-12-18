import type { DeferredFailureKind } from './types'
import { isRetryableNetworkError, isRetryableDownloadError, isRetryableFileError, formatNetworkError } from './network-retry'
import { DOWNLOAD_REASON_TEXT, downloadReason, downloadReasonFields, type DownloadReasonCode, type DownloadReasonParams } from './download-reasons'

export type { DeferredFailureKind }
export { isRetryableDownloadError }

export const MISSING_UNAVAILABLE_DOWNLOAD_REASON = DOWNLOAD_REASON_TEXT.missingUnavailable

/** Start of every "disk is full" reason (free-space pre-check and ENOSPC during write). */
export const NOT_ENOUGH_SPACE_PREFIX = 'Not enough free space'

const DISK_FULL_RE = /^Not enough free space\b|\bENOSPC\b|no space left on device|not enough space on the disk|disk is full/i

/** A full disk pauses the queue instead of failing (or retrying) every queued row. */
export function isDiskFullFailure(reason: string): boolean {
  return DISK_FULL_RE.test(reason.trim())
}

/** Invalid payloads require an explicit Incomplete review, never automatic retries.
 * HTML/login failures deliberately keep their existing access-gate classification.
 */
export function isInvalidModelFileFailure(reason: string): boolean {
  return /\bInvalid (?:safetensors|model) file\b|Downloaded file SHA256 does not match Civitai/i.test(reason)
}

/** Early access / Buzz / login gate — keep across restarts; do not re-queue as fresh downloads. */
export function isAwaitingAccessFailureKind(
  kind: DeferredFailureKind | string | null | undefined
): boolean {
  return kind === 'early_access' || kind === 'auth' || kind === 'forbidden'
}

/** Stop automatic re-queue after this many failed attempts (manual retry still allowed). */
export const MAX_AUTO_DEFERRED_ATTEMPTS = 10

const NOT_FOUND_COOLDOWN_MS = 60 * 60 * 1000
const RATE_LIMIT_COOLDOWN_MS = 15 * 60 * 1000

export interface ClassifiedDownloadFailure {
  defer: boolean
  kind?: DeferredFailureKind
  reason: string
  reasonCode?: DownloadReasonCode
  reasonParams?: DownloadReasonParams
}

function parseHttpStatus(message: string): number | null {
  const m = message.match(/(?:Download failed|Civitai API)\s+(\d+)/i)
  return m ? Number(m[1]) : null
}

/** Map HTTP / API errors to user-facing messages; some are retryable later. */
export function classifyDownloadFailure(rawMessage: string): ClassifiedDownloadFailure {
  const status = parseHttpStatus(rawMessage)

  if (status === 401) return { defer: true, kind: 'auth', ...downloadReason('unauthorized') }
  if (status === 403) return { defer: true, kind: 'forbidden', ...downloadReason('forbidden') }
  if (status === 404) return { defer: true, kind: 'not_found', ...downloadReason('notFound') }
  if (status === 429) return { defer: true, kind: 'rate_limit', ...downloadReason('rateLimited') }

  // Fresh publish / empty files[] while parent model listing is live — retry, do not Missing.
  // Must NOT use `interrupted` (that triggers a 12s strip thrash via scheduleQuickRetry).
  if (/not ready for download/i.test(rawMessage)) {
    return { defer: true, kind: 'rate_limit', ...downloadReason('notReady') }
  }

  // Domain probe miss (no HTTP status in message) — track under Missing, not as strip-stuck failed.
  if (/not found on Civitai/i.test(rawMessage)) {
    return { defer: true, kind: 'not_found', ...downloadReason('notFoundOnCivitai') }
  }

  // HTML login / missing-key paths — may really be early access (refineDeferredFailure upgrades).
  if (
    /Civitai login required/i.test(rawMessage) ||
    /Civitai auth failed/i.test(rawMessage) ||
    /Civitai API key required/i.test(rawMessage)
  ) {
    return {
      defer: true,
      kind: 'auth',
      ...downloadReason(/API key required/i.test(rawMessage) ? 'apiKeyRequired' : 'loginGate')
    }
  }

  if (isRetryableDownloadError(rawMessage)) {
    return { defer: true, kind: 'interrupted', ...describeDownloadError(rawMessage) }
  }

  return { defer: false, reason: rawMessage, ...codeOnly(rawMessage) }
}

const RATE_LIMIT_CODES = new Set<DownloadReasonCode>(['rateLimited', 'cloudflareRateLimited'])

/**
 * A run that was answered 429 (API, download link, storage host or a Cloudflare 429). Civitai limits
 * the account, so the whole queue waits. `notReady` shares `failureKind: 'rate_limit'` but is not a 429.
 */
export function isRateLimitedDownload(result: {
  status?: string
  reason?: string
  reasonCode?: DownloadReasonCode
  accessOutcome?: { kind: string }
}): boolean {
  if (result.status === 'downloaded' || result.status === 'skipped') return false
  if (result.accessOutcome?.kind === 'rate_limited') return true
  const code = result.reasonCode ?? (result.reason ? classifyDownloadFailure(result.reason).reasonCode : undefined)
  return code !== undefined && RATE_LIMIT_CODES.has(code)
}

function codeOnly(reason: string): Pick<ClassifiedDownloadFailure, 'reasonCode' | 'reasonParams'> {
  const { reasonCode, reasonParams } = downloadReasonFields(reason)
  return reasonCode ? (reasonParams ? { reasonCode, reasonParams } : { reasonCode }) : {}
}

/** humanizeDownloadError with the code of its text. */
export function describeDownloadError(rawMessage: string, aborted = false): Required<Pick<ClassifiedDownloadFailure, 'reason'>> &
  Pick<ClassifiedDownloadFailure, 'reasonCode' | 'reasonParams'> {
  const reason = humanizeDownloadError(rawMessage, aborted)
  return { reason, ...codeOnly(reason) }
}

const INTERRUPTED_RE =
  /\b(terminated|aborted|econnreset|connection_reset|err_connection_reset|socket hang up|network|redirect was canceled|err_http2|http2_protocol|net::err_|fetch failed|eperm|eacces|ebusy|operation not permitted|permission denied)/i

/** Turn low-level fetch/stream errors into readable text. */
export function humanizeDownloadError(rawMessage: string, aborted = false): string {
  if (aborted) return DOWNLOAD_REASON_TEXT.cancelled
  if (isDiskFullFailure(rawMessage) && !rawMessage.trim().startsWith(NOT_ENOUGH_SPACE_PREFIX)) {
    return DOWNLOAD_REASON_TEXT.diskFullDuringWrite
  }
  if (/ENOENT:.*no such file or directory.*mkdir/i.test(rawMessage)) {
    const m = rawMessage.match(/mkdir\s+'([^']+)'|mkdir\s+"([^"]+)"/i)
    const pathHint = m?.[1] ?? m?.[2] ?? ''
    const drive = pathHint.match(/^([A-Za-z]:)/)?.[1]
    if (drive) return downloadReason('driveUnavailable', { drive }).reason
    return DOWNLOAD_REASON_TEXT.cannotCreateFolder
  }
  if (isRetryableNetworkError(rawMessage)) {
    return formatNetworkError(rawMessage)
  }
  if (isRetryableFileError(rawMessage)) {
    return DOWNLOAD_REASON_TEXT.fileWriteBlocked
  }
  if (INTERRUPTED_RE.test(rawMessage)) {
    return DOWNLOAD_REASON_TEXT.interrupted
  }
  if (/On-disk file SHA256 does not match/i.test(rawMessage)) {
    return rawMessage
  }
  if (/On-disk swarm points to version\s+(\d+)/i.test(rawMessage)) {
    const m = rawMessage.match(/On-disk swarm points to version\s+(\d+)/i)
    const vid = m?.[1] ?? '?'
    return downloadReason('otherVersionInFolder', { versionId: vid }).reason
  }
  if (/Folder already has version\s+(\d+)/i.test(rawMessage)) {
    return rawMessage
  }
  if (/On-disk file belongs to another library version/i.test(rawMessage)) {
    return DOWNLOAD_REASON_TEXT.pathOwnedByOtherVersion
  }
  return rawMessage
}

/** Interrupted downloads can be retried later like other deferred items. */
export function isInterruptedDownload(rawMessage: string, aborted = false): boolean {
  if (aborted) return false
  return INTERRUPTED_RE.test(rawMessage)
}

interface DeferredRetryContext {
  failureKind: DeferredFailureKind
  attemptCount: number
  lastAttemptAt: string
  earlyAccessEndsAt?: string
  accessConfirmedAt?: string
  additionalResourceCharge?: boolean
  freeTrialLimit?: number | null
}

/** Whether scheduler / night mode may re-queue this deferred item without user action. */
export function shouldAutoRetryDeferred(
  entry: DeferredRetryContext,
  _hasApiKey: boolean
): boolean {
  if (entry.earlyAccessEndsAt && Date.parse(entry.earlyAccessEndsAt) > Date.now()) return false
  // A deadline only schedules API verification. It never proves a download is accessible.
  if (isAwaitingAccessFailureKind(entry.failureKind)) {
    const confirmedAt = Date.parse(entry.accessConfirmedAt ?? '')
    return Number.isFinite(confirmedAt) && confirmedAt <= Date.now()
  }

  if (entry.attemptCount >= MAX_AUTO_DEFERRED_ATTEMPTS) return false

  const elapsed = Date.now() - new Date(entry.lastAttemptAt).getTime()

  if (entry.failureKind === 'not_found' && elapsed < NOT_FOUND_COOLDOWN_MS) return false
  if (entry.failureKind === 'rate_limit' && elapsed < RATE_LIMIT_COOLDOWN_MS) return false

  if (entry.failureKind === 'interrupted') {
    return elapsed >= 10_000
  }

  return true
}
