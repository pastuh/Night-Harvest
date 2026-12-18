/**
 * The list pages' local search (Library, Updates, Missing, Incomplete): the query as typed, trimmed and lower case; a
 * card matches when its lower-case haystack holds the query as one phrase or, for several words, every word somewhere
 * ("red fox" matches "Red Arctic Fox v2"); a model / version id matches when it contains the query.
 */
export function normalizeListSearch(query: string): string {
  return query.trim().toLowerCase()
}

/** `haystack` is lower case; `q` is normalized (normalizeListSearch). An empty query matches. */
export function textMatchesListSearch(haystack: string, q: string): boolean {
  if (!q) return true
  if (haystack.includes(q)) return true
  const tokens = q.split(/\s+/).filter(Boolean)
  return tokens.length > 1 && tokens.every((token) => haystack.includes(token))
}

/** A model / version id that contains the normalized query (an empty query is no id hit). */
export function idMatchesListSearch(q: string, ...ids: (number | null | undefined)[]): boolean {
  if (!q) return false
  return ids.some((id) => id != null && String(id).includes(q))
}
