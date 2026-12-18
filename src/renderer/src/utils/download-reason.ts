import { resolveDownloadReason, type DownloadReasonCode, type DownloadReasonSource } from '../../../shared/download-reasons'
import type { DeferredFailureKind } from '../../../shared/types'
import type { MessageKey, TranslateFn } from '../i18n/context'

// Every code has an i18n key (checked at compile time by this mapping).
const reasonKey = (code: DownloadReasonCode): MessageKey => `downloadReason.${code}`
const kindKey = (kind: DeferredFailureKind): MessageKey => `deferredKind.${kind}`

/** Text for a main-process download outcome in the UI language; unknown or raw text is shown as stored. */
export function downloadReasonText(
  t: TranslateFn,
  source: DownloadReasonSource | null | undefined,
  fallback = ''
): string {
  const text = source?.reason?.trim()
  if (!text) return fallback
  const resolved = resolveDownloadReason(source)
  return resolved ? t(reasonKey(resolved.code), resolved.params) : text
}

export function deferredKindText(t: TranslateFn, kind: DeferredFailureKind): string {
  return t(kindKey(kind))
}
