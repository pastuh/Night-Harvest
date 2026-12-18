// Main switches settings itself in two places (drive offline, a Checkpoint
// Browse rule turned on). The last such switch is kept for the session and sent as `settings:forced` so the
// renderer can say why downloads are paused. No settings-store import: the scheduler bundles this in tests.
import type { AppSettings, SettingsForcedNotice, SettingsForcedReason } from '../shared/types'

let last: SettingsForcedNotice | null = null
let send: ((notice: SettingsForcedNotice) => void) | null = null

export function installSettingsForcedSender(sender: ((notice: SettingsForcedNotice) => void) | null): void {
  send = sender
}

/** Call after the forced save; `keys` are the keys that changed (none: nothing is reported). */
export function reportSettingsForced(keys: (keyof AppSettings)[], reason: SettingsForcedReason): SettingsForcedNotice | null {
  if (keys.length === 0) return null
  last = { keys: [...keys], reason, at: Date.now() }
  send?.({ ...last, keys: [...last.keys] })
  return last
}

export function getSettingsForced(): SettingsForcedNotice | null {
  return last ? { ...last, keys: [...last.keys] } : null
}

/** A user save that changes the pause decides it again, so the old reason no longer applies. */
export function noteUserSettingsKeys(changedKeys: readonly string[]): void {
  if (last && changedKeys.includes('crawlAutoDownload')) last = null
}
