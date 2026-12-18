// A ban turns Always update (auto_update_models) off. inventory.ts decides and
// deletes the row (banModel, banVersion, the one-time startup pass); this module words the Activity line and tells the
// renderer copy (src/renderer/src/hooks/useAutoUpdateModels.ts) to re-read.
import type { BrowserWindow } from 'electron'
import { activityMessage, type ActivityText } from '../shared/activity-message'
import { sendToRenderer } from './window-notify'

/** One Always update model a ban turned off. */
export interface AutoUpdateTurnedOff {
  modelId: number
  modelName: string
}

/**
 * `banned`: the whole model was banned. `allVersionsBanned`: every known version is banned, none owned.
 * `forgotten`: a Forget left no library version (inventory.forgetModelData; announced by runForget).
 */
export type AutoUpdateOffReason = 'banned' | 'allVersionsBanned' | 'forgotten'

export const AUTO_UPDATE_CHANGED_CHANNEL = 'autoUpdate:changed'

const REASON_CODES = {
  banned: 'autoUpdateOffBanned',
  allVersionsBanned: 'autoUpdateOffAllVersionsBanned',
  forgotten: 'autoUpdateOffForgotten'
} as const

export function autoUpdateOffText(off: AutoUpdateTurnedOff, reason: AutoUpdateOffReason): ActivityText {
  const name = off.modelName.trim()
  return activityMessage(REASON_CODES[reason], {
    modelId: off.modelId,
    name: name ? ` (${name})` : ''
  })
}

/** One Activity line and one renderer event for a turn-off; nothing when the ban turned nothing off. */
export function announceAutoUpdateOff(
  off: AutoUpdateTurnedOff | null | undefined,
  reason: AutoUpdateOffReason,
  log: (text: ActivityText, modelId: number) => void,
  getWindow: () => BrowserWindow | null
): void {
  if (!off) return
  log(autoUpdateOffText(off, reason), off.modelId)
  sendToRenderer(getWindow, AUTO_UPDATE_CHANGED_CHANNEL, { modelId: off.modelId })
}
