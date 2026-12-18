import type { TagFoldersCode, TagFoldersReconcileProgress } from '../../../shared/tag-folders-message'
import type { MessageKey, TranslateFn } from '../i18n/context'
import { modelNameText } from './civitai-labels'

// Every code main sends has a key (compile-time complete); en renders the frozen English of
// src/shared/tag-folders-message.ts. `name` is data ("Model #id" via modelNameText).
const CODE_KEY: Record<TagFoldersCode, MessageKey> = {
  moving: 'tagFoldersProgress.moving',
  movingCount: 'tagFoldersProgress.movingCount',
  movingModel: 'tagFoldersProgress.movingModel',
  doneMoved: 'tagFoldersProgress.doneMoved',
  doneMovedSkipped: 'tagFoldersProgress.doneMovedSkipped'
}

/**
 * The Tag folders progress line in the UI language. A known code reads its key; no code or an unknown one shows the
 * sent English text; nothing sent → null.
 */
export function tagFoldersText(
  t: TranslateFn,
  progress: Partial<TagFoldersReconcileProgress> | null | undefined
): string | null {
  const sent = progress?.message?.trim()
  if (!sent) return null
  const msg = progress?.messageMsg
  const key = msg && Object.prototype.hasOwnProperty.call(CODE_KEY, msg.code) ? CODE_KEY[msg.code] : undefined
  if (!msg || !key) return sent
  const vars = msg.vars && typeof msg.vars.name === 'string' ? { ...msg.vars, name: modelNameText(msg.vars.name, t) } : msg.vars
  return t(key, vars)
}
