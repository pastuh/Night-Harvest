import { useCallback, useRef } from 'react'

/**
 * A callback with one identity for the component's life that always runs the latest `fn`, so a
 * memo'd child does not re-render because a handler was re-created. Not for use during render.
 */
export function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn)
  ref.current = fn
  return useCallback((...args: A) => ref.current(...args), [])
}
