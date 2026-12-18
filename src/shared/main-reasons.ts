// Incomplete resolve reasons (`IncompleteDownloadResult.reason`, stored as
// `incomplete_models.last_error`) and Forget file reasons (`NoRecycleBinFile.reason`) leave main as this frozen
// English, with no code (no schema change). The renderer recognises a sentence (exact or template, like
// resolveDownloadReason) and shows it in the UI language (`src/renderer/src/utils/main-reason.ts`); other text (JS or
// Civitai errors) is shown as sent. Do not edit a sentence here: en.ts must render the same text.
// `{error}` is JS error text (data).

export const INCOMPLETE_REASON_TEXT = {
  notInList: 'Not in Incomplete list',
  modelBanned: 'Model is banned',
  urlNoVersion: 'The URL does not contain a Civitai version id.',
  noVersionFromPage: 'Could not resolve version from the model page. Paste the download URL from Civitai.',
  versionBanned: 'Version is banned',
  alreadyInLibrary: 'Already in library',
  invalidWeights: 'The downloaded weights failed validation. Confirm a Civitai download URL to retry.',
  notQueued: 'Download was not queued; the model remains in Incomplete.',
  invalidFileId: 'The URL contains an invalid Civitai file id',
  fileNotModel: 'Civitai file #{fileId} is not a model file in version #{versionId}',
  versionOtherModel: 'Version {versionId} belongs to model {otherModelId}, not {modelId}',
  noVersions: 'API returned no versions — use Download and paste the Civitai download URL if needed',
  // Invalid model file errors (download-file / model-file-validation). A download that fails with one moves to
  // Incomplete (failureKind invalid_file). download-errors isInvalidModelFileFailure matches their English.
  shaMismatch: 'Downloaded file SHA256 does not match Civitai — file rejected',
  emptyModelFile: 'Invalid model file: empty response',
  stNoHeaderLength: 'Invalid safetensors file: missing header length',
  stBadHeaderLength: 'Invalid safetensors file: invalid or truncated header length',
  stTruncatedHeader: 'Invalid safetensors file: truncated header',
  stHeaderNotJsonObject: 'Invalid safetensors file: header must begin with a JSON object',
  stHeaderNotUtf8Json: 'Invalid safetensors file: header is not valid UTF-8 JSON',
  stHeaderNotObject: 'Invalid safetensors file: header must be an object',
  stBadEntry: 'Invalid safetensors file: invalid tensor or metadata entry',
  stMetadataNotStrings: 'Invalid safetensors file: metadata values must be strings',
  stBadTensorShape: 'Invalid safetensors file: invalid tensor dtype or shape',
  stBadTensorOffsets: 'Invalid safetensors file: invalid tensor offsets',
  stTensorGaps: 'Invalid safetensors file: tensor ranges overlap or contain gaps',
  stTruncatedData: 'Invalid safetensors file: tensor data is truncated (expected {expected} bytes, got {size}; {missing} bytes missing)',
  stTrailingBytes: 'Invalid safetensors file: unexpected trailing bytes (expected {expected} bytes, got {size}; {extra} extra bytes)'
} as const

export const FORGET_FILE_REASON_TEXT = {
  networkDrive: 'Network drive: no Recycle Bin',
  removableDrive: 'Removable drive: no Recycle Bin',
  trashFailed: 'Could not move to the Recycle Bin: {error}'
} as const

export type IncompleteReasonCode = keyof typeof INCOMPLETE_REASON_TEXT
export type ForgetFileReasonCode = keyof typeof FORGET_FILE_REASON_TEXT
type Vars = Record<string, string | number>

const PLACEHOLDER_RE = /\{(\w+)\}/g

export function fill(template: string, vars: Vars): string {
  return template.replace(PLACEHOLDER_RE, (whole, name: string) => (name in vars ? String(vars[name]) : whole))
}

/** Main-process producer: the frozen English Incomplete reason. */
export function incompleteReason(code: IncompleteReasonCode, vars: Vars = {}): string {
  return fill(INCOMPLETE_REASON_TEXT[code], vars)
}

/** Main-process producer: the frozen English reason a file has no Recycle Bin. */
export function forgetFileReason(code: ForgetFileReasonCode, vars: Vars = {}): string {
  return fill(FORGET_FILE_REASON_TEXT[code], vars)
}

/** Matches a sent text to its code: exact for fixed sentences, `{name}` placeholders captured as vars. */
export function resolver<C extends string>(table: Record<C, string>): (text: string) => { code: C; vars: Vars } | null {
  const exact = new Map<string, C>()
  const templates: Array<{ code: C; re: RegExp; names: string[] }> = []
  for (const code of Object.keys(table) as C[]) {
    const template = table[code]
    const names = [...template.matchAll(PLACEHOLDER_RE)].map((m) => m[1])
    if (!names.length) {
      exact.set(template, code)
      continue
    }
    const pattern = template
      .split(PLACEHOLDER_RE)
      .map((part, index) => (index % 2 === 1 ? '([\\s\\S]+?)' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      .join('')
    templates.push({ code, re: new RegExp(`^${pattern}$`), names })
  }
  return (text) => {
    const code = exact.get(text)
    if (code) return { code, vars: {} }
    for (const { code, re, names } of templates) {
      const match = re.exec(text)
      if (!match) continue
      const vars: Vars = {}
      names.forEach((name, index) => { vars[name] = match[index + 1] })
      return { code, vars }
    }
    return null
  }
}

/** The code of a sent or stored Incomplete reason (trimmed English), or null for other text. */
export const resolveIncompleteReason = resolver<IncompleteReasonCode>(INCOMPLETE_REASON_TEXT)
/** The code of a sent Forget file reason (trimmed English), or null for other text. */
export const resolveForgetFileReason = resolver<ForgetFileReasonCode>(FORGET_FILE_REASON_TEXT)
