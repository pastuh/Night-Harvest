import { useEffect, useReducer } from 'react'
import type { RecomputeThrottle } from '../utils/recompute-throttle'

/**
 * The inputs through `gate` (utils/recompute-throttle.ts) — the same values while a background change waits, and
 * one render when it is due or when a user action (`gate.urgent`) lets it through.
 */
export function useRecomputeThrottle<T extends readonly unknown[]>(inputs: T, gate: RecomputeThrottle): T {
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  const { values, waitMs } = gate.offer(inputs)
  useEffect(() => {
    if (waitMs <= 0) return
    const timer = window.setTimeout(rerender, waitMs)
    return () => window.clearTimeout(timer)
  })
  useEffect(() => gate.onUrgent(rerender), [gate])
  return values
}
