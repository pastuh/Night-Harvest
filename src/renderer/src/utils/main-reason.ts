import {
  resolveForgetFileReason,
  resolveIncompleteReason,
  type ForgetFileReasonCode,
  type IncompleteReasonCode
} from '../../../shared/main-reasons'
import type { MessageKey, TranslateFn } from '../i18n/context'

// Every reason main sends has a key (compile-time complete); en renders the frozen English of
// src/shared/main-reasons.ts. Other text is shown as sent.
const INCOMPLETE_KEY: Record<IncompleteReasonCode, MessageKey> = {
  notInList: 'incompleteReason.notInList',
  modelBanned: 'incompleteReason.modelBanned',
  urlNoVersion: 'incompleteReason.urlNoVersion',
  noVersionFromPage: 'incompleteReason.noVersionFromPage',
  versionBanned: 'incompleteReason.versionBanned',
  alreadyInLibrary: 'incompleteReason.alreadyInLibrary',
  invalidWeights: 'incompleteReason.invalidWeights',
  notQueued: 'incompleteReason.notQueued',
  invalidFileId: 'incompleteReason.invalidFileId',
  fileNotModel: 'incompleteReason.fileNotModel',
  versionOtherModel: 'incompleteReason.versionOtherModel',
  noVersions: 'incompleteReason.noVersions',
  shaMismatch: 'incompleteReason.shaMismatch',
  emptyModelFile: 'incompleteReason.emptyModelFile',
  stNoHeaderLength: 'incompleteReason.stNoHeaderLength',
  stBadHeaderLength: 'incompleteReason.stBadHeaderLength',
  stTruncatedHeader: 'incompleteReason.stTruncatedHeader',
  stHeaderNotJsonObject: 'incompleteReason.stHeaderNotJsonObject',
  stHeaderNotUtf8Json: 'incompleteReason.stHeaderNotUtf8Json',
  stHeaderNotObject: 'incompleteReason.stHeaderNotObject',
  stBadEntry: 'incompleteReason.stBadEntry',
  stMetadataNotStrings: 'incompleteReason.stMetadataNotStrings',
  stBadTensorShape: 'incompleteReason.stBadTensorShape',
  stBadTensorOffsets: 'incompleteReason.stBadTensorOffsets',
  stTensorGaps: 'incompleteReason.stTensorGaps',
  stTruncatedData: 'incompleteReason.stTruncatedData',
  stTrailingBytes: 'incompleteReason.stTrailingBytes'
}

const FORGET_KEY: Record<ForgetFileReasonCode, MessageKey> = {
  networkDrive: 'forgetFileReason.networkDrive',
  removableDrive: 'forgetFileReason.removableDrive',
  trashFailed: 'forgetFileReason.trashFailed'
}

/** An Incomplete reason (sent, or stored as last_error) in the UI language; unknown text as sent; nothing → ''. */
export function incompleteReasonText(t: TranslateFn, reason: string | null | undefined): string {
  const text = reason?.trim()
  if (!text) return ''
  const resolved = resolveIncompleteReason(text)
  return resolved ? t(INCOMPLETE_KEY[resolved.code], resolved.vars) : text
}

/** Why a file has no Recycle Bin, in the UI language; unknown text as sent; nothing → ''. */
export function forgetFileReasonText(t: TranslateFn, reason: string | null | undefined): string {
  const text = reason?.trim()
  if (!text) return ''
  const resolved = resolveForgetFileReason(text)
  return resolved ? t(FORGET_KEY[resolved.code], resolved.vars) : text
}
