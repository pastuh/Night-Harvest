import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ResultsDisplayMode } from '../../../shared/results-display'

interface ResultsWindowState<T> {
  visible: T[]
  mode: ResultsDisplayMode
  pageSize: number
  /** 1-based page index (pages mode). */
  page: number
  totalPages: number
  totalItems: number
  hasMoreLazy: boolean
  setPage: (page: number) => void
  nextPage: () => void
  prevPage: () => void
  expandLazy: () => void
  /** Jump to the page / expand lazy so index (0-based) is in the visible window. */
  ensureIndexVisible: (index: number) => void
  resetWindow: () => void
  /** Makes the shown page / rows the chosen ones (before an API "load more"). */
  keepShown: () => void
  /**
   * True only for the next read after the user clicked pager next/prev/setPage.
   * Filter resets and totalPages clamps do not set this — avoids scroll-to-grid on tab open.
   */
  consumeUserPageNavigation: () => boolean
}

/**
 * Window into a filtered list: classic pages, lazy chunks, or lazy+auto-advance hooks.
 * Auto-advance of API pages is handled by the caller (Browse loadMore).
 */
export function useResultsWindow<T>(
  items: T[],
  mode: ResultsDisplayMode,
  pageSize: number,
  /** Reset window when filters / data identity change. */
  resetKey: string,
  /**
   * A page that keeps its pager page for the session starts at `initialPage` (pages mode: that
   * page; lazy: that many chunks) and hears every change of it (lazy: the number of chunks shown).
   */
  session?: { initialPage?: number; onPageChange?: (page: number) => void }
): ResultsWindowState<T> {
  const startPage = Math.max(1, Math.floor(session?.initialPage ?? 1))
  // The CHOSEN page / row count (set by the user or a restore) is kept and is what the session store hears; the
  // SHOWN one is it clamped to the list. A shorter list never overwrites the choice, and the chosen page shows again
  // when the list grows back (until the user navigates).
  const [chosenPage, setChosenPage] = useState(mode === 'pages' ? startPage : 1)
  const [chosenLazyCount, setChosenLazyCount] = useState(mode === 'pages' ? pageSize : pageSize * startPage)
  const resetKeyRef = useRef(resetKey)
  const userPageNavRef = useRef(false)
  const onPageChangeRef = useRef(session?.onPageChange)
  onPageChangeRef.current = session?.onPageChange
  const sessionPage = mode === 'pages' ? chosenPage : Math.max(1, Math.ceil(chosenLazyCount / pageSize))
  useEffect(() => {
    onPageChangeRef.current?.(sessionPage)
  }, [sessionPage])

  const resetWindow = useCallback(() => {
    setChosenPage(1)
    setChosenLazyCount(pageSize)
  }, [pageSize])

  useEffect(() => {
    if (resetKeyRef.current === resetKey) return
    resetKeyRef.current = resetKey
    resetWindow()
  }, [resetKey, resetWindow])

  const totalPages = Math.max(1, Math.ceil(items.length / pageSize) || 1)
  const page = Math.min(Math.max(1, chosenPage), totalPages)
  const lazyCount = Math.max(pageSize, Math.min(chosenLazyCount, Math.max(pageSize, items.length)))

  const setPage = useCallback(
    (next: number) => {
      const target = Math.min(Math.max(1, next), totalPages)
      // Only a step that changes the shown page is a user page change (else the flag would stay set and a
      // later page change the user did not make, e.g. the list growing back, would scroll to the grid).
      if (target !== page) userPageNavRef.current = true
      setChosenPage(target)
    },
    [totalPages, page]
  )

  // The shown page / rows become the chosen ones. Browse calls it before an API "load more" (the pager's
  // Next on the last shown page, Show more, auto-advance), so the new rows do not jump to a higher chosen page.
  // (stable: reads the shown values from a ref, so callers' effects do not re-run on every page change)
  const shownRef = useRef({ page, lazyCount })
  useEffect(() => {
    shownRef.current = { page, lazyCount }
  }, [page, lazyCount])
  const keepShown = useCallback(() => {
    setChosenPage(shownRef.current.page)
    setChosenLazyCount(shownRef.current.lazyCount)
  }, [])

  // From the shown page (Prev on a clamped page goes to shown - 1).
  const nextPage = useCallback(() => setPage(page + 1), [page, setPage])
  const prevPage = useCallback(() => setPage(page - 1), [page, setPage])

  // From the shown rows (an updater, so two calls before a render add two chunks).
  const expandLazy = useCallback(() => {
    setChosenLazyCount((c) => Math.min(Math.max(pageSize, Math.min(c, Math.max(pageSize, items.length))) + pageSize, items.length))
  }, [pageSize, items.length])

  const ensureIndexVisible = useCallback(
    (index: number) => {
      if (index < 0 || index >= items.length) return
      if (mode === 'pages') {
        setChosenPage(Math.floor(index / pageSize) + 1)
        return
      }
      setChosenLazyCount((c) => Math.max(c, Math.min(items.length, index + 1)))
    },
    [items.length, mode, pageSize]
  )

  const consumeUserPageNavigation = useCallback(() => {
    const flagged = userPageNavRef.current
    userPageNavRef.current = false
    return flagged
  }, [])

  const visible = useMemo(() => {
    if (mode === 'pages') {
      const start = (page - 1) * pageSize
      return items.slice(start, start + pageSize)
    }
    return items.slice(0, Math.min(lazyCount, items.length))
  }, [items, mode, page, pageSize, lazyCount])

  return {
    visible,
    mode,
    pageSize,
    page,
    totalPages,
    totalItems: items.length,
    hasMoreLazy: mode !== 'pages' && lazyCount < items.length,
    setPage,
    nextPage,
    prevPage,
    expandLazy,
    ensureIndexVisible,
    resetWindow,
    keepShown,
    consumeUserPageNavigation
  }
}
