import { useEffect, useRef } from 'react'
import type { PersistedViewPrefs } from '../view-prefs'

/**
 * While `enabled` (Preserve filters on and PERSIST_VIEW_PREFS), changed page prefs are sent to main
 * after `delayMs` (one write for a burst of changes; a pending write is sent on unmount). `initialStored` is what
 * boot read from main: the same value is not written back; with nothing stored the current view is stored once.
 */
export function useViewPrefsPersistence(options: {
  enabled: boolean
  /** Boot hydration done (the first value compared is the hydrated one). */
  ready: boolean
  prefs: PersistedViewPrefs
  initialStored: PersistedViewPrefs | null
  save: (prefs: PersistedViewPrefs) => unknown
  delayMs?: number
}): void {
  const { enabled, ready, prefs, initialStored, save, delayMs = 500 } = options
  const saveRef = useRef(save)
  saveRef.current = save
  const lastSentRef = useRef<string | null | undefined>(undefined)
  const pendingRef = useRef<PersistedViewPrefs | null>(null)
  const timerRef = useRef<number | null>(null)
  const json = JSON.stringify(prefs)

  if (ready && lastSentRef.current === undefined) {
    lastSentRef.current = initialStored ? JSON.stringify(initialStored) : null
  }

  useEffect(() => {
    if (!enabled) {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = null
      pendingRef.current = null
      return
    }
    if (!ready || json === lastSentRef.current) return
    pendingRef.current = JSON.parse(json) as PersistedViewPrefs
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      const next = pendingRef.current
      pendingRef.current = null
      if (!next) return
      lastSentRef.current = JSON.stringify(next)
      void Promise.resolve(saveRef.current(next)).catch(() => {})
    }, delayMs)
  }, [enabled, ready, json, delayMs])

  useEffect(() => {
    const flush = () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = null
      const next = pendingRef.current
      pendingRef.current = null
      if (!next) return
      lastSentRef.current = JSON.stringify(next)
      void Promise.resolve(saveRef.current(next)).catch(() => {})
    }
    // A pending change is sent when the window hides to the tray / quits (settings flush request), on
    // unload and on unmount, not lost inside the debounce.
    const offFlushRequest = window.api?.onSettingsFlushRequest?.(flush)
    window.addEventListener('beforeunload', flush)
    return () => {
      offFlushRequest?.()
      window.removeEventListener('beforeunload', flush)
      flush()
    }
  }, [])
}
