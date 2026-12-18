import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { AppSettingsSave } from '../../../shared/types'
import { EA_FAVORITES_STORAGE_KEY, planEaFavoritesImport, toggleEaFavoriteId } from '../ea-favorites'

const NO_IDS: number[] = []

function readLocal(): string | null {
  try {
    return localStorage.getItem(EA_FAVORITES_STORAGE_KEY)
  } catch {
    return null
  }
}

/** The old copy goes once the store holds a list; it is never written. */
function removeLocal(): void {
  try {
    localStorage.removeItem(EA_FAVORITES_STORAGE_KEY)
  } catch {
    /* storage unavailable: nothing to remove */
  }
}

/**
 * Favorites from the settings store (`storeIds` = `settings.eaFavoriteModelIds`). The one-time
 * localStorage import waits for `ready` (settings loaded and the boot handshake done: an early save started the
 * scheduler) and runs once per mount, only when the store has no list. localStorage is never written;
 * the old key is removed when the store has a list, or after the import save succeeded (a failed save keeps it).
 */
export function useEaFavorites(options: {
  storeIds: number[] | undefined
  ready: boolean
  save: (partial: AppSettingsSave) => Promise<unknown>
}): { ids: number[]; toggle: (modelId: number) => void } {
  const { storeIds, ready, save } = options
  const ids = storeIds ?? NO_IDS
  const saveRef = useRef(save)
  saveRef.current = save
  const storeIdsRef = useRef(storeIds)
  storeIdsRef.current = storeIds
  /** The list the next toggle starts from: the store's, or the last one sent while saves are in flight. */
  const latestRef = useRef(ids)
  const inFlightRef = useRef(0)
  const importedRef = useRef(false)

  useEffect(() => {
    // An echo moves the base only when no own save is pending (fast clicks build on the last list sent).
    if (inFlightRef.current === 0) latestRef.current = storeIds ?? NO_IDS
  }, [storeIds])

  const send = useCallback((next: number[]) => {
    latestRef.current = next
    inFlightRef.current++
    return saveRef.current({ eaFavoriteModelIds: next }).finally(() => {
      inFlightRef.current--
      if (inFlightRef.current === 0) latestRef.current = storeIdsRef.current ?? NO_IDS
    })
  }, [])

  useEffect(() => {
    if (!ready || importedRef.current) return
    importedRef.current = true
    const plan = planEaFavoritesImport(storeIdsRef.current, readLocal())
    if (plan.importIds) {
      // On a failure the old copy stays for the next start.
      void send(plan.importIds).then(removeLocal, () => {})
      return
    }
    if (plan.removeLocal) removeLocal()
  }, [ready, send])

  const toggle = useCallback(
    (modelId: number) => {
      const next = toggleEaFavoriteId(latestRef.current, modelId)
      if (next === latestRef.current) return
      void send(next).catch(() => {})
    },
    [send]
  )

  return useMemo(() => ({ ids, toggle }), [ids, toggle])
}
