/**
 * When the Early access page asks main to enrich its rows (each run can make about a hundred Civitai
 * calls). A row is tried once; the same row is not tried again before the cooldown ends, however often the
 * `deferred` list is pushed again. Runs when a fresh row is new or lacks its base model, or when at least
 * `MISSING_PREVIEW_MIN` fresh rows lack a stored preview (the card hook fills a few on its own).
 */
export const DEFERRED_ENRICH_COOLDOWN_MS = 5 * 60_000
const MISSING_PREVIEW_MIN = 8

export interface DeferredEnrichRow {
  versionId: number
  /** Not in the previous list the page saw. */
  isNew: boolean
  needsBaseModel: boolean
  missingPreview: boolean
}

/**
 * The version ids to enrich now ([] = do not run). The returned ids are recorded in `attempted` (versionId → time
 * of the attempt); entries older than the cooldown are dropped.
 */
export function planDeferredEnrich(
  rows: readonly DeferredEnrichRow[],
  attempted: Map<number, number>,
  now: number,
  cooldownMs = DEFERRED_ENRICH_COOLDOWN_MS
): number[] {
  for (const [id, at] of attempted) if (now - at >= cooldownMs) attempted.delete(id)
  const fresh = rows.filter((row) => row.versionId > 0 && !attempted.has(row.versionId) &&
    (row.isNew || row.needsBaseModel || row.missingPreview))
  if (!fresh.length) return []
  const missingPreviews = fresh.filter((row) => row.missingPreview).length
  if (!fresh.some((row) => row.isNew || row.needsBaseModel) && missingPreviews < MISSING_PREVIEW_MIN) return []
  const ids = [...new Set(fresh.map((row) => row.versionId))]
  for (const id of ids) attempted.set(id, now)
  return ids
}

/** The enrich call of `at` failed, so its ids were not tried (a newer attempt of an id stays recorded). */
export function forgetDeferredEnrichAttempt(ids: readonly number[], attempted: Map<number, number>, at: number): void {
  for (const id of ids) if (attempted.get(id) === at) attempted.delete(id)
}

/** Milliseconds until the earliest recorded attempt ends its cooldown (the page checks its rows again), or null. */
export function nextDeferredEnrichCheck(
  attempted: Map<number, number>,
  now: number,
  cooldownMs = DEFERRED_ENRICH_COOLDOWN_MS
): number | null {
  let earliest: number | null = null
  for (const at of attempted.values()) if (earliest === null || at < earliest) earliest = at
  return earliest === null ? null : Math.max(0, earliest + cooldownMs - now)
}
