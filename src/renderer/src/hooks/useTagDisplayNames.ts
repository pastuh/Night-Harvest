import { useCallback, useEffect, useRef, useState } from 'react'
import { normalizeTagDisplayNames, type TagDisplayNames } from '../../../shared/persisted-ui'
import { storageNotSavedCode } from '../../../shared/settings-save-result'
import { planTagDisplayNamesImport, TAG_DISPLAY_NAMES_STORAGE_KEY } from '../tag-display-names'

function readLocal(): string | null {
  try {
    return localStorage.getItem(TAG_DISPLAY_NAMES_STORAGE_KEY)
  } catch {
    return null
  }
}

/** The old copy goes once main holds a map; it is never written. */
function removeLocal(): void {
  try {
    localStorage.removeItem(TAG_DISPLAY_NAMES_STORAGE_KEY)
  } catch {
    /* storage unavailable: nothing to remove */
  }
}

/**
 * Tag Folders row labels stored in main (`tagDisplayNames`). On mount the map is read from main;
 * when main has none, the old localStorage map is imported once (not after an edit made meanwhile). An edit is shown
 * at once and replaced by what main stored. localStorage is never written; the old key is removed when
 * main has a map, or after the import save succeeded (a refused or failed save keeps it for the next start).
 */
export function useTagDisplayNames(): { names: TagDisplayNames; setNames: (next: TagDisplayNames) => void } {
  const [names, setNamesState] = useState<TagDisplayNames>({})
  const mountedRef = useRef(true)
  const editedRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    let cancelled = false
    void (async () => {
      if (typeof window.api.getTagDisplayNames !== 'function') return
      let stored: TagDisplayNames | null
      try {
        stored = (await window.api.getTagDisplayNames()) ?? null
      } catch {
        return
      }
      if (cancelled || editedRef.current) return
      if (stored !== null) setNamesState(normalizeTagDisplayNames(stored))
      const plan = planTagDisplayNamesImport(stored, readLocal())
      if (!plan.importNames) {
        if (plan.removeLocal) removeLocal()
        return
      }
      setNamesState(plan.importNames)
      try {
        const result = await window.api.saveTagDisplayNames(plan.importNames)
        if (!storageNotSavedCode(result?.warnings) && result?.names) removeLocal()
      } catch {
        /* the old copy stays for the next start */
      }
    })()
    return () => {
      cancelled = true
      mountedRef.current = false
    }
  }, [])

  const setNames = useCallback((next: TagDisplayNames) => {
    editedRef.current = true
    setNamesState(next)
    if (typeof window.api.saveTagDisplayNames !== 'function') return
    void window.api.saveTagDisplayNames(next).then(
      (result) => {
        if (!result?.names) return
        if (mountedRef.current) setNamesState(normalizeTagDisplayNames(result.names))
      },
      () => {
        /* the shown map stays; the next mount reads what main has */
      }
    )
  }, [])

  return { names, setNames }
}
