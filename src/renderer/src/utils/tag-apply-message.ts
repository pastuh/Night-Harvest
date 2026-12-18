import type { TagApplyCode } from '../../../shared/tag-apply-message'
import type { HiddenTagApplyProgress } from '../../../shared/types'
import type { MessageKey, TranslateFn } from '../i18n/context'

// Every code main sends has a key (compile-time complete); en renders the frozen English of
// src/shared/tag-apply-message.ts.
const CODE_KEY: Record<TagApplyCode, MessageKey> = {
  purging: 'tagApply.purging',
  scanStart: 'tagApply.scanStart',
  scanning: 'tagApply.scanning',
  cleanup: 'tagApply.cleanup',
  refresh: 'tagApply.refresh',
  doneRemoved: 'tagApply.doneRemoved',
  doneRemovedQueued: 'tagApply.doneRemovedQueued',
  doneBlocked: 'tagApply.doneBlocked',
  doneBlockedStale: 'tagApply.doneBlockedStale',
  donePolicy: 'tagApply.donePolicy'
}

/**
 * The tag ban apply status for a main progress in the UI language. A known code reads its key; no code or an
 * unknown one shows the sent English text; nothing sent → null.
 */
export function tagApplyText(t: TranslateFn, progress: HiddenTagApplyProgress | null | undefined): string | null {
  const sent = progress?.message?.trim()
  if (!sent) return null
  const msg = progress?.messageMsg
  const key = msg && Object.prototype.hasOwnProperty.call(CODE_KEY, msg.code) ? CODE_KEY[msg.code] : undefined
  if (!msg || !key) return sent
  return t(key, msg.vars)
}
