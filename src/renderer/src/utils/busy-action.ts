import type { BusyActionCode } from '../../../shared/busy-action'
import type { AppLocale } from '../../../shared/locale'
import type { LibrarySyncProgress } from '../../../shared/types'
import type { MessageKey, TranslateFn } from '../i18n/context'
import { downloadReasonText } from './download-reason'

// Every code main sends has a key (compile-time complete); en renders the frozen English of
// src/shared/busy-action.ts. `storage` carries a download reason text.
const CODE_KEY: Record<Exclude<BusyActionCode, 'storage'>, MessageKey> = {
  previewStart: 'appBusy.startingPreviewScan',
  modelFileMissing: 'busyAction.modelFileMissing',
  skippedLocal: 'busyAction.skippedLocal',
  fetchingRating: 'busyAction.fetchingRating',
  ratingUpdated: 'busyAction.ratingUpdated',
  previewOk: 'busyAction.previewOk',
  ratingUpdatedLimit: 'busyAction.ratingUpdatedLimit',
  repairSkippedLimit: 'busyAction.repairSkippedLimit',
  downloadingPreview: 'busyAction.downloadingPreview',
  ratingUpdatedNoUrls: 'busyAction.ratingUpdatedNoUrls',
  noPreviewUrls: 'busyAction.noPreviewUrls',
  ratingUpdatedDownloadFailed: 'busyAction.ratingUpdatedDownloadFailed',
  previewDownloadFailed: 'busyAction.previewDownloadFailed',
  ratingUpdatedNoVersion: 'busyAction.ratingUpdatedNoVersion',
  versionNotFound: 'busyAction.versionNotFound',
  previewRestored: 'busyAction.previewRestored',
  ratingUpdatedRepairFailed: 'busyAction.ratingUpdatedRepairFailed',
  previewRepairFailed: 'busyAction.previewRepairFailed',
  checkingSwarm: 'busyAction.checkingSwarm',
  swarmResolutionRepaired: 'busyAction.swarmResolutionRepaired',
  swarmChecked: 'busyAction.swarmChecked',
  fixingUsageHints: 'busyAction.fixingUsageHints',
  fetchingForUsageHint: 'busyAction.fetchingForUsageHint',
  versionNotOnCivitai: 'busyAction.versionNotOnCivitai',
  usageHintUpdated: 'busyAction.usageHintUpdated',
  strengthHintRemoved: 'busyAction.strengthHintRemoved',
  usageHintFailed: 'busyAction.usageHintFailed',
  verifyingFiles: 'busyAction.verifyingFiles',
  libraryEmpty: 'busyAction.libraryEmpty',
  verifiedWalkCache: 'busyAction.verifiedWalkCache',
  checkingFileOnDisk: 'busyAction.checkingFileOnDisk',
  readingMetadata: 'busyAction.readingMetadata',
  metadataUpdated: 'busyAction.metadataUpdated',
  metadataUnavailable: 'busyAction.metadataUnavailable',
  checkingStructure: 'busyAction.checkingStructure',
  scanningRoots: 'busyAction.scanningRoots',
  walkingFolders: 'busyAction.walkingFolders',
  foundFiles: 'busyAction.foundFiles',
  knownOnDisk: 'busyAction.knownOnDisk',
  importedLocalNoSwarm: 'busyAction.importedLocalNoSwarm',
  importedLocalNoVersion: 'busyAction.importedLocalNoVersion',
  importingFromDisk: 'busyAction.importingFromDisk',
  writingIdentity: 'busyAction.writingIdentity',
  updatingIdentity: 'busyAction.updatingIdentity',
  identityDone: 'busyAction.identityDone',
  renamingFiles: 'busyAction.renamingFiles'
}

/**
 * The busy overlay step line for a main progress in the UI language. A known code reads its key; no code or an
 * unknown one shows the sent English text; nothing sent → null. An unreachable output folder (`storage`) shows the
 * download reason in the UI language; en keeps the sent text (its downloadReason wording differs).
 */
export function busyActionText(
  t: TranslateFn,
  progress: LibrarySyncProgress | null | undefined,
  locale: AppLocale = 'en'
): string | null {
  const sent = progress?.action?.trim()
  if (!sent) return null
  const msg = progress?.actionMsg
  if (msg?.code === 'storage') return locale === 'en' ? sent : downloadReasonText(t, { reason: sent }, sent)
  const key = msg && Object.prototype.hasOwnProperty.call(CODE_KEY, msg.code) ? CODE_KEY[msg.code as keyof typeof CODE_KEY] : undefined
  if (!msg || !key) return sent
  return t(key, msg.vars)
}
