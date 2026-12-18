import { useRef } from 'react'

export function sameSet<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  if (a === b) return true
  if (a.size !== b.size) return false
  for (const value of a) if (!b.has(value)) return false
  return true
}

export function sameMap<K, V>(a: ReadonlyMap<K, V>, b: ReadonlyMap<K, V>): boolean {
  if (a === b) return true
  if (a.size !== b.size) return false
  for (const [key, value] of a) {
    if (!b.has(key) || !Object.is(b.get(key), value)) return false
  }
  return true
}

/** Same items (by identity) in the same order. */
export function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false
  return true
}

/** Flat objects: the same keys with the same values (by identity); both missing counts as the same. */
export function sameFields<T extends object>(a: T | null | undefined, b: T | null | undefined): boolean {
  if (a === b) return true
  if (a == null || b == null) return false
  const ak = Object.keys(a)
  if (ak.length !== Object.keys(b).length) return false
  const ao = a as Record<string, unknown>
  const bo = b as Record<string, unknown>
  return ak.every((key) => Object.prototype.hasOwnProperty.call(bo, key) && Object.is(ao[key], bo[key]))
}

/** Records: the same keys, each value the same by `sameValue`. */
export function sameRecord<V>(a: Readonly<Record<string, V>>, b: Readonly<Record<string, V>>, sameValue: (x: V, y: V) => boolean): boolean {
  if (a === b) return true
  const ak = Object.keys(a)
  if (ak.length !== Object.keys(b).length) return false
  return ak.every((key) => Object.prototype.hasOwnProperty.call(b, key) && sameValue(a[key], b[key]))
}

/**
 * The previous value while a newly built one has the same content, so memos and memo'd children that take it
 * (Browse, its cards) do not redo their work for a rebuilt set / map / list with nothing new in it.
 */
export function useSameContent<T>(value: T, same: (a: T, b: T) => boolean): T {
  const kept = useRef(value)
  if (kept.current !== value && !same(kept.current, value)) kept.current = value
  return kept.current
}
