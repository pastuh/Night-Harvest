import type { SettingsForcedNotice, SettingsForcedReason } from './types'

/**
 * The reason to show next to "Downloads paused": only while downloads are paused and only when
 * main itself switched them off (a drive-offline notice that turned off only Harvest does not explain a pause the
 * user made by hand).
 */
export function forcedPauseReason(
  notice: SettingsForcedNotice | null | undefined,
  crawlAutoDownload: boolean | undefined
): SettingsForcedReason | null {
  if (crawlAutoDownload !== false || !notice) return null
  return notice.keys.includes('crawlAutoDownload') ? notice.reason : null
}
