import { useCallback, useMemo, useRef, useState } from 'react'

const NONE: ReadonlySet<number> = new Set()

/**
 * The cards of a page that run an action, as a set of model ids. Each
 * action takes its own id (`begin`) and gives back only that id (`end`), so two models run and show busy
 * independently. `begin` refuses an id that is already busy (the re-entry guard per model: a second card or press of
 * the same model starts nothing while the first runs); it reads a ref, so two presses in one frame are guarded too.
 */
export function useBusyIds(): {
  isBusy: (modelId: number) => boolean
  begin: (modelId: number) => boolean
  end: (modelId: number) => void
} {
  const [busy, setBusy] = useState<ReadonlySet<number>>(NONE)
  const busyRef = useRef(busy)

  const begin = useCallback((modelId: number) => {
    if (busyRef.current.has(modelId)) return false
    busyRef.current = new Set(busyRef.current).add(modelId)
    setBusy(busyRef.current)
    return true
  }, [])

  const end = useCallback((modelId: number) => {
    if (!busyRef.current.has(modelId)) return
    const next = new Set(busyRef.current)
    next.delete(modelId)
    busyRef.current = next
    setBusy(next)
  }, [])

  const isBusy = useCallback((modelId: number) => busy.has(modelId), [busy])

  return useMemo(() => ({ isBusy, begin, end }), [isBusy, begin, end])
}
