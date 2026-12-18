import type { TranslateFn } from '../i18n/context'

/**
 * Model IDs whose whole model was forgotten (Missing feed rows of kind 'forgotten' without a version).
 * A version Forget must not hide the model's other versions, and a Ban is not a Forget.
 */
export function wholeModelForgottenIds(
  items: ReadonlyArray<{ kind: string; modelId: number; versionId?: number }>
): Set<number> {
  const ids = new Set<number>()
  for (const item of items) {
    if (item.kind !== 'forgotten' || item.modelId <= 0) continue
    if (item.versionId == null || item.versionId <= 0) ids.add(item.modelId)
  }
  return ids
}

/** What a Missing → Forgotten card shows; main keeps these with the Forget decision (never a link). */
type ForgottenCardItem = { modelId: number; modelName?: string; versionId?: number; versionName?: string; previewUrl?: string }

/** The kept model name, or the "Model #id" fallback (a Forget from before names were kept, or nothing was known). */
export function forgottenTitle(item: ForgottenCardItem, t: TranslateFn): string {
  const name = item.modelName?.trim()
  return name && name !== `Model #${item.modelId}` ? name : t('missingTab.forgottenTitle', { id: item.modelId })
}

/** The kept version name of a version Forget, else v<id>; undefined for a whole-model Forget. */
export function forgottenVersionLabel(item: ForgottenCardItem): string | undefined {
  if (item.versionId == null || item.versionId <= 0) return undefined
  return item.versionName?.trim() || `v${item.versionId}`
}

/** The kept local preview copy; anything with a URL scheme (https, preview:, media:, data:) is never shown here. */
export function forgottenPreviewPath(item: ForgottenCardItem): string | undefined {
  const path = item.previewUrl?.trim()
  if (!path) return undefined
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) && !/^[A-Za-z]:[\\/]/.test(path)) return undefined
  return path
}
