import { useCallback, useState } from 'react'

/**
 * A list page's selection of ids. `toggle` adds or removes one id (a new Set, insertion
 * order kept), `clear` empties it, `range(ids, from, to)` adds every id of the ordered list between `from` and `to`
 * (both included, either direction; `from` not in the list = `to` only; `to` not in the list = nothing), `prune(visible)`
 * keeps the visible ids only and keeps the same Set when nothing drops. Library uses toggle and clear.
 */
export function useSelection() {
  const [selected, setSelected] = useState<Set<number>>(() => new Set())
  const toggle = useCallback((id: number) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])
  const clear = useCallback(() => {
    setSelected(new Set())
  }, [])
  const range = useCallback((ids: readonly number[], from: number, to: number) => {
    const end = ids.indexOf(to)
    if (end < 0) return
    const start = ids.indexOf(from)
    const [lo, hi] = start < 0 ? [end, end] : [Math.min(start, end), Math.max(start, end)]
    setSelected((prev) => {
      const next = new Set(prev)
      for (let i = lo; i <= hi; i += 1) next.add(ids[i])
      return next
    })
  }, [])
  const prune = useCallback((visible: Iterable<number>) => {
    const keep = visible instanceof Set ? visible : new Set(visible)
    setSelected((prev) => {
      if ([...prev].every((id) => keep.has(id))) return prev
      return new Set([...prev].filter((id) => keep.has(id)))
    })
  }, [])
  return { selected, toggle, clear, range, prune }
}
