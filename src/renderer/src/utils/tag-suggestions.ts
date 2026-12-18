import { fuzzyTagMatch } from '../../../shared/tag-fuzzy'

/**
 * TagAutocompleteInput's suggestion filter: up to `limit` items, those that start with the query first, then the
 * others that contain it (`substring`) or match it fuzzily (`fuzzy`, Civitai tags). `queryToken` is trimmed lower case.
 * The scan stops once `limit` prefix matches are found, and no more contains / fuzzy checks run once `limit` of
 * them are kept (a large tag pool is not walked with the fuzzy matcher on every keystroke).
 */
export function filterTagSuggestions(
  items: readonly string[],
  queryToken: string,
  matchMode: 'fuzzy' | 'substring',
  limit: number
): string[] {
  if (!queryToken) return items.slice(0, limit)
  const starts: string[] = []
  const contains: string[] = []
  for (let i = 0; i < items.length && starts.length < limit; i++) {
    const s = items[i]
    const lower = s.toLowerCase()
    // Prefix match even for 1–2 chars (fuzzyTagMatch requires length ≥ 3 for includes).
    if (lower.startsWith(queryToken)) {
      starts.push(s)
      continue
    }
    if (contains.length >= limit) continue
    if (matchMode === 'substring' ? lower.includes(queryToken) : fuzzyTagMatch(queryToken, s)) contains.push(s)
  }
  return [...starts, ...contains].slice(0, limit)
}
