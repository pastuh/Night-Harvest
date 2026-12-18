import { useEffect, useMemo, useState } from 'react'
import {
  getPageView,
  patchPageViewPrefs,
  replacePageViewPrefs,
  resetPageView,
  setPageViewPage,
  subscribePageView,
  type PageViewId,
  type PageViewPrefs
} from '../utils/page-view-store'

interface PageView<Id extends PageViewId> {
  prefs: PageViewPrefs<Id>
  /** Changed keys only (compared by value). */
  set: (patch: Partial<PageViewPrefs<Id>>) => void
  /** The page's whole prefs; return `prev` for no change. */
  replace: (update: (prev: PageViewPrefs<Id>) => PageViewPrefs<Id>) => void
  reset: () => void
  /** Pager page, session only. */
  page: number
  setPage: (page: number) => void
}

/**
 * One page's view state from the page view store: a state copy plus a subscription, not useSyncExternalStore. The
 * pages report their prefs from a passive effect; a store update read through useSyncExternalStore re-renders App
 * synchronously before the next paint, while a useState update renders at default priority. The copy keeps that
 * timing.
 * `live: false` = the entry at mount, not followed (a page that keeps its view in local state reads it once and
 * reports into the store with `set`, so its own reports do not render it twice); App follows the list pages only while
 * Preserve filters is on. The pages report the deferred copy of their search (and the typed value at unmount), so a
 * keystroke does not render App.
 */
export function usePageView<Id extends PageViewId>(id: Id, options?: { live?: boolean }): PageView<Id> {
  const live = options?.live !== false
  const [entry, setEntry] = useState(() => getPageView(id))
  useEffect(() => {
    if (!live) return
    const sync = () => setEntry(getPageView(id))
    sync()
    return subscribePageView(id, sync)
  }, [id, live])
  return useMemo(
    () => ({
      prefs: entry.prefs,
      set: (patch: Partial<PageViewPrefs<Id>>) => patchPageViewPrefs(id, patch),
      replace: (update: (prev: PageViewPrefs<Id>) => PageViewPrefs<Id>) => replacePageViewPrefs(id, update),
      reset: () => resetPageView(id),
      page: entry.page,
      setPage: (page: number) => setPageViewPage(id, page)
    }),
    [id, entry]
  )
}
