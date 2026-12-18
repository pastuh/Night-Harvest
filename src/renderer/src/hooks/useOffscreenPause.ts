import { useCallback, useRef } from 'react'
import { offscreenPause } from '../utils/offscreen-pause'

/** A ref callback that marks the element `data-offscreen` while it is out of view (utils/offscreen-pause.ts). */
export function useOffscreenPause(): (el: Element | null) => void {
  const stop = useRef<(() => void) | null>(null)
  return useCallback((el: Element | null) => {
    stop.current?.()
    stop.current = el ? offscreenPause.observe(el) : null
  }, [])
}
