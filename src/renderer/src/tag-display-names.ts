import { normalizeTagDisplayNames, type TagDisplayNames } from '../../shared/persisted-ui'

// Tag Folders row labels live in main (`tagDisplayNames`). Older builds kept them only under this localStorage key;
// it is read once and imported only when main has no map. The key is never written; it is removed once main holds
// a map.
export const TAG_DISPLAY_NAMES_STORAGE_KEY = 'civitai-tag-display-names'

function parseLocal(raw: string): TagDisplayNames | null {
  try {
    const names = normalizeTagDisplayNames(JSON.parse(raw))
    return Object.keys(names).length > 0 ? names : null
  } catch {
    return null
  }
}

/**
 * What the one-time import does (as `planEaFavoritesImport`): `importNames` = save this map once (main has none);
 * `removeLocal` = remove the key now (only when main has a map). An import removes the key only after its save
 * succeeded, so a failed save keeps it for the next start; a copy with nothing usable is left as it is while main has
 * no map.
 */
export function planTagDisplayNamesImport(
  stored: TagDisplayNames | null,
  localRaw: string | null
): { importNames: TagDisplayNames | null; removeLocal: boolean } {
  if (localRaw === null) return { importNames: null, removeLocal: false }
  if (stored !== null) return { importNames: null, removeLocal: true }
  return { importNames: parseLocal(localRaw), removeLocal: false }
}
