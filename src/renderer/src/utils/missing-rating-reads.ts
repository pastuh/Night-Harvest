/**
 * Which Missing version ids to read from the browse-card cache (nsfw ratings). `read`
 * holds the ids read or being read since the page opened, so a list push asks only for new rows.
 * - An empty list resets the memory (the page drops its ratings then), so rows that come back are read again.
 * - Only ids that got a card in the answer stay remembered; a missing card or a failed read is asked again later.
 */
export function planRatingRead(ids: readonly number[], read: Set<number>): { reset: boolean; wanted: number[] } {
  if (!ids.length) {
    read.clear()
    return { reset: true, wanted: [] }
  }
  const wanted = ids.filter((id) => !read.has(id))
  for (const id of wanted) read.add(id)
  return { reset: false, wanted }
}

/** The read of `asked` ended: `answered` = the ids with a card, or null when the read failed or was cut short. */
export function settleRatingRead(asked: readonly number[], answered: Iterable<number> | null, read: Set<number>): void {
  const got = new Set(answered ?? [])
  for (const id of asked) if (!got.has(id)) read.delete(id)
}
