// Download outcomes leave the main process as reason codes; the renderer shows
// Localized text from i18n `downloadReason.*`. DOWNLOAD_REASON_TEXT is the frozen English text that main
// stores (queue JSON, deferred_downloads.reason), logs and matches in code (isDiskFullFailure, the
// quiet-skip regex in download-queue, MISSING_UNAVAILABLE_DOWNLOAD_REASON). Do not edit a sentence
// here: add a new code instead, and change the wording users see in en.ts / lt.ts.
// `{name}` placeholders are filled from reasonParams.

export const DOWNLOAD_REASON_TEXT = {
  invalidModelId: 'Invalid model id',
  forgotten: 'Permanently forgotten',
  banned: 'Banned',
  missingUnavailable: 'Unavailable on Civitai (Missing) — use Retry in Missing tab',
  alreadyInInventory: 'Version already in inventory',
  alreadyDownloaded: 'Already downloaded',
  unsupportedType: 'Only LoRA and Checkpoint models are supported',
  blockedByBannedTag: 'Blocked by banned tag "{tag}"',
  blockedByPausedTag: 'Blocked by paused tag "{tag}"',
  excludedModel: 'Model is excluded from downloads',
  earlyAccessCanWait: '— Sub/Buzz/Wait',
  earlyAccessPaid: '— Sub/Buzz',
  readyForPipeline: 'Ready — waiting for download pipeline slot',
  unlockedNeedsRetry: 'Unlocked — press Download to get this Checkpoint',
  unlockedManualMode: 'Unlocked — Manual mode: press Download to get it',
  awaitingAccess: 'Awaiting access',
  dismissedFromAwaiting: 'Dismissed from awaiting list',
  noModelsRoot: 'Set models root folder in Settings first',
  outputFolderEmpty: 'Output folder is empty — set it in Settings',
  outputDriveOffline: 'Output drive {drive}: is not available — plug in the disk or update folders in Settings (path: {path})',
  fileNotInVersion: 'Civitai file #{fileId} is not available in this version',
  noDownloadableFile: 'No downloadable file found',
  fileTypeNotAllowed: 'File type ".{ext}" is not allowed (executable, script or invalid file name) — not downloaded',
  linkedExisting: 'Linked existing file on disk',
  apiKeyRequired: 'Civitai API key required in Settings to download models',
  noSpace:
    'Not enough free space on {root} to download this model: needs {needed} (including a {reserve} reserve), {free} free. ' +
    'Free up space or choose another folder in Settings, then resume the queue.',
  noSpaceParallel:
    'Not enough free space on {root} to download this model next to the downloads in progress: needs {needed} ' +
    '(including a {reserve} reserve), {free} free. Free up space or choose another folder in Settings, then resume the queue.',
  diskFullDuringWrite: 'Not enough free space on the disk — the download stopped. Free up space, then resume the queue.',
  unauthorized:
    'Unauthorized (401) — set your Civitai API key in Settings, or this model needs early access / a Civitai subscription',
  forbidden: 'Access denied (403) — you may not have permission to download this model yet',
  notFound: 'Not found (404) — model or version may not be public yet; will retry when you scan again',
  rateLimited: 'Rate limited (429) — too many requests; will retry later',
  notReady: 'Version not ready for download yet — will retry shortly',
  notFoundOnCivitai: 'Not found on Civitai — version may be deleted or not public yet; tracked under Missing',
  notFoundShort: 'Not found on Civitai',
  loginGate: 'Civitai login / access gate — check API key, or this may be early access',
  cloudflareRateLimited: 'Rate limited by Cloudflare — wait a few minutes, then retry',
  cloudflareChallenge: 'Blocked by Cloudflare challenge — wait a few minutes, then retry',
  cancelled: 'Download cancelled',
  driveUnavailable: 'Output drive {drive} is not available — plug in the disk or update LoRA/Checkpoint folders in Settings',
  cannotCreateFolder: 'Cannot create download folder — output drive may be disconnected. Check folders in Settings.',
  noInternet: 'No internet connection — check network, then retry',
  connectionReset: 'Connection reset — download interrupted, will retry',
  http2Error: 'HTTP/2 connection error — will retry',
  timedOut: 'Connection timed out — will retry',
  networkError: 'Network error — will retry',
  networkInterrupted: 'Network error — download interrupted, will retry',
  fileWriteBlocked: 'File write blocked — close apps using the folder or check antivirus; will retry',
  interrupted: 'Download interrupted — connection or redirect failed (retry when ready)',
  otherVersionInFolder:
    'Folder already has version {versionId} of this model on disk. Remove/move those files or keep the old version — ' +
    'cannot download a different version into the same path.',
  pathOwnedByOtherVersion:
    'Same file path already belongs to another library version. Remove or move that file before downloading here.',
  storageRefused: 'The file host refused the download link ({status}) — try again later'
} as const

export type DownloadReasonCode = keyof typeof DOWNLOAD_REASON_TEXT
export type DownloadReasonParams = Record<string, string | number>

/** The reason fields of DownloadResult, DownloadQueueItem and ClassifiedDownloadFailure. */
export interface DownloadReasonSource {
  reason?: string
  reasonCode?: string
  reasonParams?: DownloadReasonParams
}

interface ResolvedDownloadReason {
  code: DownloadReasonCode
  params?: DownloadReasonParams
}

const PLACEHOLDER_RE = /\{(\w+)\}/g

export const DOWNLOAD_REASON_CODES = Object.keys(DOWNLOAD_REASON_TEXT) as DownloadReasonCode[]

function isDownloadReasonCode(value: unknown): value is DownloadReasonCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(DOWNLOAD_REASON_TEXT, value)
}

export function reasonPlaceholders(template: string): string[] {
  return [...new Set([...template.matchAll(PLACEHOLDER_RE)].map((m) => m[1]))].sort()
}

/** Same `{name}` grammar as the renderer i18n; a missing value keeps its placeholder. */
function interpolateReason(template: string, params?: DownloadReasonParams): string {
  if (!params) return template
  return template.replace(PLACEHOLDER_RE, (match, name: string) =>
    params[name] !== undefined ? String(params[name]) : match)
}

/** Stored params come from persisted JSON: accept only a plain object of strings and finite numbers. */
function cleanParams(raw: unknown, template: string): DownloadReasonParams | null {
  const names = reasonPlaceholders(template)
  if (names.length === 0) return raw == null || (typeof raw === 'object' && Object.keys(raw as object).length === 0) ? {} : null
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: DownloadReasonParams = {}
  for (const name of names) {
    const value = (raw as Record<string, unknown>)[name]
    if (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) out[name] = value
    else return null
  }
  return out
}

/** Main-process producer: the frozen English text plus its code. */
export function downloadReason(
  code: DownloadReasonCode,
  params?: DownloadReasonParams
): { reason: string; reasonCode: DownloadReasonCode; reasonParams?: DownloadReasonParams } {
  const reason = interpolateReason(DOWNLOAD_REASON_TEXT[code], params)
  return params && Object.keys(params).length > 0 ? { reason, reasonCode: code, reasonParams: params } : { reason, reasonCode: code }
}

const EXACT_TEXT = new Map<string, DownloadReasonCode>()
const TEMPLATES: Array<{ code: DownloadReasonCode; re: RegExp; names: string[] }> = []
for (const code of DOWNLOAD_REASON_CODES) {
  const template = DOWNLOAD_REASON_TEXT[code]
  const names = [...template.matchAll(PLACEHOLDER_RE)].map((m) => m[1])
  if (names.length === 0) {
    EXACT_TEXT.set(template, code)
    continue
  }
  const pattern = template
    .split(PLACEHOLDER_RE)
    .map((part, index) => (index % 2 === 1 ? '(.+?)' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('')
  TEMPLATES.push({ code, re: new RegExp(`^${pattern}$`), names })
}

/**
 * The code to show for a stored reason. A code is trusted only when its English text equals the stored
 * reason, so a stale code never shows a wrong message. Rows written before codes existed (old queue
 * JSON, deferred_downloads) resolve from their frozen English text. Unknown text returns null.
 */
export function resolveDownloadReason(source: DownloadReasonSource | null | undefined): ResolvedDownloadReason | null {
  const text = source?.reason?.trim()
  if (!text) return null
  if (isDownloadReasonCode(source?.reasonCode)) {
    const params = cleanParams(source?.reasonParams, DOWNLOAD_REASON_TEXT[source.reasonCode])
    if (params && interpolateReason(DOWNLOAD_REASON_TEXT[source.reasonCode], params) === text) {
      return Object.keys(params).length > 0 ? { code: source.reasonCode, params } : { code: source.reasonCode }
    }
  }
  const exact = EXACT_TEXT.get(text)
  if (exact) return { code: exact }
  for (const { code, re, names } of TEMPLATES) {
    const match = re.exec(text)
    if (!match) continue
    const params: DownloadReasonParams = {}
    names.forEach((name, index) => { params[name] = match[index + 1] })
    return { code, params }
  }
  return null
}

/** Reason fields with a verified code, for copying a reason (or plain text) onto a queue item. */
export function downloadReasonFields(
  source: DownloadReasonSource | string | null | undefined
): { reason?: string; reasonCode?: DownloadReasonCode; reasonParams?: DownloadReasonParams } {
  const normalized = typeof source === 'string' ? { reason: source } : source
  const reason = normalized?.reason
  const resolved = resolveDownloadReason(normalized)
  if (!resolved) return { reason, reasonCode: undefined, reasonParams: undefined }
  return { reason, reasonCode: resolved.code, reasonParams: resolved.params }
}
