// The busy overlay step line (`LibrarySyncProgress.action`) leaves main as a
// code. `action` keeps the frozen English (fallback for an unknown code); `actionMsg` carries the code and its values,
// and the renderer shows the text in the UI language (`src/renderer/src/utils/busy-action.ts`, keys `busyAction.*`).
// Do not edit a sentence here: en.ts must render the same text. `{name}` placeholders
// are filled from `vars`. Nothing is stored: the line is transient IPC (`library:syncProgress`).

export const BUSY_ACTION_TEXT = {
  previewStart: 'Starting preview scan',
  modelFileMissing: 'Model file missing on disk',
  skippedLocal: 'Skipped (custom / local — no Civitai lookup)',
  fetchingRating: 'Fetching rating from Civitai',
  ratingUpdated: 'Rating updated',
  previewOk: 'Preview OK',
  ratingUpdatedLimit: 'Rating updated (preview skipped — limit)',
  repairSkippedLimit: 'Repair skipped (session limit)',
  downloadingPreview: 'Downloading preview from Civitai',
  ratingUpdatedNoUrls: 'Rating updated (no preview URLs)',
  noPreviewUrls: 'No preview URLs found',
  ratingUpdatedDownloadFailed: 'Rating updated (preview download failed)',
  previewDownloadFailed: 'Preview download failed',
  ratingUpdatedNoVersion: 'Rating updated (version not found)',
  versionNotFound: 'Model version not found',
  previewRestored: 'Preview restored',
  ratingUpdatedRepairFailed: 'Rating updated (preview repair failed)',
  previewRepairFailed: 'Preview repair failed',
  checkingSwarm: 'Checking Swarm metadata',
  swarmResolutionRepaired: 'Swarm resolution fields repaired',
  swarmChecked: 'Swarm metadata checked',
  fixingUsageHints: 'Fixing hardcoded usage_hint on {total} swarm.json file(s)',
  fetchingForUsageHint: 'Fetching model from Civitai for usage_hint',
  versionNotOnCivitai: 'Version not found on Civitai',
  usageHintUpdated: 'usage_hint updated from Civitai',
  strengthHintRemoved: 'Removed invented strength hint',
  usageHintFailed: 'Failed to update usage_hint',
  /** An unreachable output folder: `reason` is the download reason text of `output-paths.ts` (data). */
  storage: '{reason}',
  verifyingFiles: 'Verifying {total} library file(s)',
  libraryEmpty: 'Library empty',
  verifiedWalkCache: 'Verified {current}/{total} (walk cache)',
  checkingFileOnDisk: 'Checking model file on disk',
  readingMetadata: 'Reading metadata for {total} model(s)',
  metadataUpdated: 'Updated file metadata',
  metadataUnavailable: 'Metadata unavailable',
  checkingStructure: 'Checking model file structure',
  scanningRoots: 'Scanning {count} folder root(s)…',
  walkingFolders: 'Walking folders ({current}/{total})…',
  foundFiles: 'Found {count} model file(s)…',
  knownOnDisk: 'Known on disk ({current}/{total})',
  importedLocalNoSwarm: 'Imported local / unrecognized (no .swarm.json)',
  importedLocalNoVersion: 'Imported local (swarm missing Civitai version id)',
  importingFromDisk: 'Importing from disk',
  writingIdentity: 'Writing identity for {total} model(s)',
  updatingIdentity: 'Updating model identity files…',
  identityDone: 'Done',
  renamingFiles: 'Renaming files'
} as const

export type BusyActionCode = keyof typeof BUSY_ACTION_TEXT

export interface BusyActionMessage {
  code: BusyActionCode
  vars?: Record<string, string | number>
}

/** Either both (a step line) or neither: `action` never leaves main without its code. */
export type BusyActionFields =
  | { action: string; actionMsg: BusyActionMessage }
  | { action?: undefined; actionMsg?: undefined }

function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole))
}

/** The step line for a code: frozen English in `action`, the code for the renderer in `actionMsg`. */
export function busyAction(
  code: BusyActionCode,
  vars: Record<string, string | number> = {}
): { action: string; actionMsg: BusyActionMessage } {
  const actionMsg: BusyActionMessage = { code }
  if (Object.keys(vars).length) actionMsg.vars = { ...vars }
  return { action: fill(BUSY_ACTION_TEXT[code], vars), actionMsg }
}
