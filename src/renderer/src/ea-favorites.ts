// Early access favorites live in the settings store only (`eaFavoriteModelIds`).
// The old localStorage copy is read once and imported only when the store has no list. A union is rejected: it
// would bring back ids that Forget removed in main. The key is never written; it is removed once the store holds a
// list (an older build, which reads only this key, then starts from an empty list).
export const EA_FAVORITES_STORAGE_KEY = 'civitai-ea-favorites'

/** Positive model ids, deduplicated in order; `null` when the text holds no usable list. */
function parseEaFavoriteIds(raw: string | null): number[] | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return null
    const ids = [
      ...new Set(
        parsed
          .map((x) => (typeof x === 'number' ? x : Number(x)))
          .filter((n) => Number.isInteger(n) && n > 0)
      )
    ]
    return ids.length > 0 ? ids : null
  } catch {
    return null
  }
}

/**
 * What the one-time import does: `importIds` = save this list once (the store has none); `removeLocal` = remove the
 * key now (only when the store has a list). An import removes the key only after its save succeeded, so a failed save
 * keeps it for the next start; a copy with nothing usable is left as it is while the store has no list.
 */
export function planEaFavoritesImport(
  storeIds: number[] | undefined,
  localRaw: string | null
): { importIds: number[] | null; removeLocal: boolean } {
  if (localRaw === null) return { importIds: null, removeLocal: false }
  if (storeIds !== undefined) return { importIds: null, removeLocal: true }
  return { importIds: parseEaFavoriteIds(localRaw), removeLocal: false }
}

/** Pure: the caller saves the result to the store. */
export function toggleEaFavoriteId(ids: number[], modelId: number): number[] {
  if (modelId <= 0) return ids
  return ids.includes(modelId) ? ids.filter((id) => id !== modelId) : [...ids, modelId]
}
