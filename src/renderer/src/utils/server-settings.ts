// When settings from main replace the ones the renderer holds. Pure.
import type { AppSettingsPublic } from '../../../shared/types'

/**
 * True when `next` should replace `current`: nothing loaded yet, a different epoch (main restarted or the renderer
 * reloaded), or a higher revision. A lower or equal revision of the same epoch is a stale broadcast or the second
 * echo of one save. Settings without a numeric revision or an epoch (an older main) are always applied.
 */
export function isNewerServerSettings(
  current: AppSettingsPublic | null | undefined,
  next: AppSettingsPublic
): boolean {
  if (!current) return true
  const curRevision = current.settingsRevision
  const nextRevision = next.settingsRevision
  if (typeof curRevision !== 'number' || typeof nextRevision !== 'number') return true
  if (typeof current.settingsEpoch !== 'string' || typeof next.settingsEpoch !== 'string') return true
  if (current.settingsEpoch !== next.settingsEpoch) return true
  return nextRevision > curRevision
}

/**
 * True when `next` is older than `current` (same epoch, lower revision): a stale broadcast. The second echo of a
 * save (same revision) is not stale.
 */
export function isStaleServerSettings(
  current: AppSettingsPublic | null | undefined,
  next: AppSettingsPublic
): boolean {
  if (!current || isNewerServerSettings(current, next)) return false
  return next.settingsRevision < current.settingsRevision
}

/** `next` when it is newer, else the same `current` object (so a React state setter re-renders nothing). */
export function reduceServerSettings(
  current: AppSettingsPublic | null | undefined,
  next: AppSettingsPublic
): AppSettingsPublic {
  if (!current || isNewerServerSettings(current, next)) return next
  return current
}
