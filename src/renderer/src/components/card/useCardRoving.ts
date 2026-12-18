import { useLayoutEffect, useRef, type RefObject } from 'react'

const CARD_SELECTOR = ':scope > [role="article"]'

type Attached = { grid: HTMLElement; detach: () => void }

function attach(grid: HTMLElement): () => void {
  const doc = grid.ownerDocument
  let current: HTMLElement | null = null
  let currentIndex = 0
  /** The stop held the focus when it was last seen (focus inside it, not moved elsewhere since). */
  let focusedInside = false
  const cards = (): HTMLElement[] => Array.from(grid.querySelectorAll<HTMLElement>(CARD_SELECTOR))
  const sync = () => {
    const list = cards()
    // The focus fell to <body> because the focused card (marked seen and hidden, unbanned, filtered, paged)
    // or the focused control inside it (the Mark seen button) left: it goes to the card now at that place.
    const lost = focusedInside && (!doc.activeElement || doc.activeElement === doc.body)
    if (!current || !list.includes(current)) {
      current = (lost ? list[Math.min(currentIndex, list.length - 1)] : list[0]) ?? null
    }
    const refocus = lost && current != null
    currentIndex = current ? Math.max(0, list.indexOf(current)) : 0
    for (const card of list) {
      const want = card === current ? '0' : '-1'
      if (card.getAttribute('tabindex') !== want) card.setAttribute('tabindex', want)
    }
    // No scroll - a card removed in the background (Browse: downloaded and hidden by Hide owned) must not
    // pull a list the user scrolled away from back to its place.
    if (refocus) current?.focus({ preventScroll: true })
  }
  const cardOf = (target: EventTarget | null): HTMLElement | null => {
    const el = target as Element | null
    const card = el && typeof el.closest === 'function' ? el.closest<HTMLElement>('[role="article"]') : null
    return card && card.parentElement === grid ? card : null
  }
  const onFocusIn = (e: FocusEvent) => {
    const card = cardOf(e.target)
    if (!card) return
    focusedInside = true
    if (card === current) return
    current = card
    sync()
  }
  const onFocusOut = (e: FocusEvent) => {
    // Focus moved on (to another element, or away by the user) - not a removed card losing it.
    const target = e.target as Node | null
    if (e.relatedTarget != null || (target != null && target.isConnected)) focusedInside = false
  }
  /** The card in the next row (down) or the previous row (up) whose centre is nearest in x. */
  const verticalNeighbour = (list: HTMLElement[], from: HTMLElement, down: boolean): HTMLElement | null => {
    const r = from.getBoundingClientRect()
    const cx = r.left + r.width / 2
    let best: HTMLElement | null = null
    let bestRow = Infinity
    let bestX = Infinity
    for (const card of list) {
      const c = card.getBoundingClientRect()
      const dy = down ? c.top - r.top : r.top - c.top
      if (dy <= 1) continue
      const dx = Math.abs(c.left + c.width / 2 - cx)
      if (dy < bestRow - 1 || (Math.abs(dy - bestRow) <= 1 && dx < bestX)) {
        best = card
        bestRow = dy
        bestX = dx
      }
    }
    return best
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return
    const target = e.target as HTMLElement | null
    if (!target || target.parentElement !== grid || target.getAttribute('role') !== 'article') return
    const list = cards()
    const i = list.indexOf(target)
    if (i < 0) return
    let next: HTMLElement | null | undefined
    switch (e.key) {
      case 'ArrowRight':
        next = list[Math.min(i + 1, list.length - 1)]
        break
      case 'ArrowLeft':
        next = list[Math.max(i - 1, 0)]
        break
      case 'Home':
        next = list[0]
        break
      case 'End':
        next = list[list.length - 1]
        break
      case 'ArrowDown':
      case 'ArrowUp':
        next = verticalNeighbour(list, target, e.key === 'ArrowDown') ?? target
        break
      default:
        return
    }
    e.preventDefault()
    if (next && next !== target) next.focus()
  }
  sync()
  const Observer = grid.ownerDocument.defaultView?.MutationObserver ?? MutationObserver
  const observer = new Observer(sync)
  // subtree: a removed control inside the focused card also drops the focus.
  observer.observe(grid, { childList: true, subtree: true })
  grid.addEventListener('focusin', onFocusIn)
  grid.addEventListener('focusout', onFocusOut)
  grid.addEventListener('keydown', onKeyDown)
  return () => {
    observer.disconnect()
    grid.removeEventListener('focusin', onFocusIn)
    grid.removeEventListener('focusout', onFocusOut)
    grid.removeEventListener('keydown', onKeyDown)
  }
}

/**
 * Roving focus for a card grid whose cards are CardShell `focus="roving"` (role="article", direct
 * children of the grid). One card is in the Tab order (the last focused, else the first); ArrowLeft / ArrowRight =
 * previous / next, ArrowUp / ArrowDown = the nearest card in the row above / below, Home / End; only on the card
 * itself (controls inside keep their own keys and Tab stops). DOM based, so windowing and filtering (cards added or
 * removed) keep exactly one stop (MutationObserver), as the context menu does; when the focused card (or a control
 * in it) leaves, the focus moves to the card at its place, not to <body>. The stop is the first card in the DOM when
 * none was focused yet (not "first visible"). Follows the grid element when it is replaced (empty state and
 * back).
 */
export function useCardRoving(gridRef: RefObject<HTMLElement | null>): void {
  const attached = useRef<Attached | null>(null)
  useLayoutEffect(() => {
    const grid = gridRef.current
    if (attached.current?.grid === grid) return
    attached.current?.detach()
    attached.current = grid ? { grid, detach: attach(grid) } : null
  })
  useLayoutEffect(
    () => () => {
      attached.current?.detach()
      attached.current = null
    },
    []
  )
}
