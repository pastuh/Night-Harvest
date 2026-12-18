import { checkpointTypeLabel, isModelArchived, isModelTakenDown } from '../../../shared/civitai-meta'
import type { MessageKey, TranslateFn } from '../i18n/context'

// Civitai values the app shows in its own words, in the UI language. Values the app does not
// know stay as Civitai sent them (data).

/** Model detail mode line for a taken-down or archived model; null for any other mode. */
export function civitaiModeTitle(mode: string | null | undefined, t: TranslateFn): string | null {
  if (isModelTakenDown(mode)) return t('browse.badgeTakenDownTitle')
  if (isModelArchived(mode)) return t('browse.badgeArchivedTitle')
  return null
}

/**
 * A placeholder name the app made itself, in the UI language: "Model #<id>" (main and Model detail, model name
 * unknown) and "Local #<id>" (a Library row without name or slug). Shown only; the stored name stays as it is
 * (main matches `Model #%` to repair it). Real names are returned unchanged.
 */
export function modelNameText(name: string, t: TranslateFn): string {
  // Local rows have synthetic negative version ids (src/shared/local-inventory.ts).
  const placeholder = /^(Model|Local) #(-?\d+)$/.exec(name)
  if (!placeholder) return name
  const id = placeholder[2]
  return placeholder[1] === 'Model' ? t('downloadsStrip.titleModelId', { id }) : t('browse.localUnnamedName', { id })
}

/**
 * Incomplete type group of a row: the trimmed type; a missing, blank or "unknown" type is the "Unknown" group (the
 * filter value; its label is `incompleteTab.modelTypeUnknown`).
 */
export function modelTypeGroup(type: string | null | undefined): string {
  const trimmed = (type ?? '').trim()
  return !trimmed || trimmed.toLowerCase() === 'unknown' ? 'Unknown' : trimmed
}

/** The checkpoint types the app names itself (the Browse rule filter options). */
const CHECKPOINT_TYPE_KEYS: Record<string, MessageKey> = {
  Trained: 'browseRules.checkpointTrained',
  Merge: 'browseRules.checkpointMerge'
}

/** Checkpoint type badge (Civitai's `baseModelType`); null when hidden (the default checkpoint type, or empty). */
export function checkpointTypeText(baseModelType: string | undefined, t: TranslateFn): string | null {
  const label = checkpointTypeLabel(baseModelType)
  if (label == null) return null
  return Object.prototype.hasOwnProperty.call(CHECKPOINT_TYPE_KEYS, label) ? t(CHECKPOINT_TYPE_KEYS[label]) : label
}

/**
 * Civitai's commercial-use values, plus the three texts `licenseFromModel` (src/shared/civitai-meta.ts) writes for a
 * true / false / missing `allowCommercialUse`; main sends them as they are (swarm-json writes them to disk).
 */
const COMMERCIAL_USE_KEYS: Record<string, MessageKey> = {
  None: 'modelDetail.commercialUseValue.None',
  Image: 'modelDetail.commercialUseValue.Image',
  Rent: 'modelDetail.commercialUseValue.Rent',
  RentCivit: 'modelDetail.commercialUseValue.RentCivit',
  Sell: 'modelDetail.commercialUseValue.Sell',
  Allowed: 'modelDetail.allowed',
  'Not allowed': 'modelDetail.notAllowed',
  'See Civitai page': 'modelDetail.commercialUseSeePage'
}

/** Civitai's commercial-use values (one or a comma list) in the app language; unknown values stay as sent. */
export function commercialUseText(value: string, t: TranslateFn): string {
  return value
    .split(/(\s*,\s*)/)
    .map((part) => (Object.prototype.hasOwnProperty.call(COMMERCIAL_USE_KEYS, part) ? t(COMMERCIAL_USE_KEYS[part]) : part))
    .join('')
}
