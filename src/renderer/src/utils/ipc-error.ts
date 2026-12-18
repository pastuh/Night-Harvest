import type { AppLocale } from '../../../shared/types'
import { ipcErrorInner, resolveIpcError, type IpcErrorCode } from '../../../shared/ipc-errors'
import { resolveDownloadReason, type DownloadReasonCode } from '../../../shared/download-reasons'
import type { MessageKey, TranslateFn } from '../i18n/context'

// Every IPC error code has a key (compile-time complete); en.ts renders the frozen English of
// src/shared/ipc-errors.ts.
const IPC_ERROR_KEY: Record<IpcErrorCode, MessageKey> = {
  outputFolderForType: 'ipcError.outputFolderForType',
  outputFoldersRequired: 'ipcError.outputFoldersRequired',
  modelForgotten: 'ipcError.modelForgotten',
  versionForgotten: 'ipcError.versionForgotten',
  idsRequired: 'ipcError.idsRequired',
  versionOtherModel: 'ipcError.versionOtherModel',
  previewArgsRequired: 'ipcError.previewArgsRequired',
  forgetSelectionRequired: 'ipcError.forgetSelectionRequired',
  forgetInProgress: 'ipcError.forgetInProgress',
  forgetDriveOffline: 'ipcError.forgetDriveOffline',
  deleteFilesFailed: 'ipcError.deleteFilesFailed',
  versionForgottenNoAdd: 'ipcError.versionForgottenNoAdd',
  previewNoModelPath: 'ipcError.previewNoModelPath',
  previewDownloadFailed: 'ipcError.previewDownloadFailed',
  networkOffline: 'ipcError.networkOffline',
  modelNoVersionsYet: 'ipcError.modelNoVersionsYet',
  hashVerifyKeyRequired: 'ipcError.hashVerifyKeyRequired'
}

/** The output folder reasons `download:start` relays by throwing (output-paths.ts). */
const RELAYED_DOWNLOAD_REASONS: ReadonlySet<DownloadReasonCode> = new Set(['outputFolderEmpty', 'outputDriveOffline'])

/**
 * A rejected IPC call's error as a page shows it. en: exactly as sent (the Electron wrapper included). lt / pl: a
 * known main text in the UI language, without the wrapper. Unknown text is shown as sent.
 */
export function ipcErrorText(t: TranslateFn, locale: AppLocale, err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  if (locale === 'en') return raw
  const resolved = resolveIpcError(raw)
  if (resolved) return t(IPC_ERROR_KEY[resolved.code], resolved.vars)
  const relayed = resolveDownloadReason({ reason: ipcErrorInner(raw) })
  if (relayed && RELAYED_DOWNLOAD_REASONS.has(relayed.code)) return t(`downloadReason.${relayed.code}`, relayed.params)
  return raw
}
