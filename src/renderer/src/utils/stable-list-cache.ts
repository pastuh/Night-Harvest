function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false
  return true
}

/**
 * `map(source)` per key, returning the previous array while the source (or the mapped) items are the same, so a
 * memo'd card that gets the list as a prop does not re-render on every parent render.
 */
export function createStableListCache<T, U>(map: (source: T[]) => U[]): (key: string, source: T[]) => U[] {
  const byKey = new Map<string, { source: T[]; out: U[] }>()
  return (key, source) => {
    const hit = byKey.get(key)
    if (hit && sameItems(hit.source, source)) return hit.out
    const next = map(source)
    const out = hit && sameItems(hit.out, next) ? hit.out : next
    byKey.set(key, { source: source.slice(), out })
    return out
  }
}
