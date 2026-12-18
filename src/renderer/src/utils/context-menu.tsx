import type {
  FocusEvent as ReactFocusEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
  RefObject
} from 'react'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { swallowHeldActivationKeys, useLayer } from '../components/ui/layer-stack'

/**
 * Context-menu action button (`role="menuitem"`).
 * One action per gesture: a primary pointer press acts on pointerdown, and the click that follows
 * it (`detail > 0`) is ignored; Enter / Space reach the button as a click with `detail === 0` and act there.
 * Closes the menu synchronously (onClose), then runs onAction on the next task so slow IPC/state work cannot block
 * menu dismiss.
 */
export function contextMenuButtonProps(onAction: () => void, onClose?: () => void) {
  const activate = () => {
    onClose?.()
    window.setTimeout(() => {
      onAction()
    }, 0)
  }
  return {
    type: 'button' as const,
    role: 'menuitem' as const,
    onPointerDown: (e: ReactPointerEvent) => {
      if (e.button !== 0) return
      e.preventDefault()
      e.stopPropagation()
      // Chromium delivers pointer events to disabled buttons.
      if (isDisabled(e.currentTarget)) return
      activate()
    },
    onClick: (e: ReactMouseEvent) => {
      e.stopPropagation()
      if (e.detail !== 0 || isDisabled(e.currentTarget)) return
      // The auto-repeats of a held Enter must not act again (a menu that stays open) or reach the opener
      // the focus returns to.
      swallowHeldActivationKeys()
      activate()
    }
  }
}

function isDisabled(el: EventTarget): boolean {
  return el instanceof HTMLElement && (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true')
}

const EDGE = 8
const ITEM = '[role="menuitem"]'

function clampMenuPosition(
  x: number,
  y: number,
  width: number,
  height: number
): { left: number; top: number } {
  const vw = window.innerWidth
  const vh = window.innerHeight
  let left = x
  let top = y
  if (left + width > vw - EDGE) left = Math.max(EDGE, vw - width - EDGE)
  if (top + height > vh - EDGE) top = Math.max(EDGE, vh - height - EDGE)
  if (left < EDGE) left = EDGE
  if (top < EDGE) top = EDGE
  return { left, top }
}

/** Items the keyboard can reach, in DOM order (disabled and hidden ones skipped). */
function menuItems(menu: HTMLElement): HTMLElement[] {
  return Array.from(menu.querySelectorAll<HTMLElement>(ITEM)).filter(
    (el) => !el.hasAttribute('disabled') && el.getAttribute('aria-disabled') !== 'true' && el.getClientRects().length > 0
  )
}

/** Roving tabindex: the current item 0, every other item -1 (the attribute is not a React prop, so renders keep it). */
function setRoving(menu: HTMLElement, current: HTMLElement | null): void {
  for (const el of menu.querySelectorAll<HTMLElement>(ITEM)) {
    const value = el === current ? '0' : '-1'
    if (el.getAttribute('tabindex') !== value) el.setAttribute('tabindex', value)
  }
}

/**
 * Portal context menu — opening contextmenu follows pointerdown/mousedown, so dismiss can arm immediately.
 * Keyboard: `role="menu"`, focus on the first item when it opens, roving tabindex, arrows /
 * Home / End move between items (with wrap), Escape (layer stack) and Tab close it; closing gives the focus back to
 * the element that had it when the menu opened, when the focus was in the menu or fell to <body>.
 */
export function ContextMenuPortal({
  open,
  x,
  y,
  menuRef,
  onClose,
  children
}: {
  open: boolean
  x: number
  y: number
  menuRef: RefObject<HTMLDivElement>
  onClose: () => void
  children: ReactNode
}) {
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const [pos, setPos] = useState({ left: x, top: y })
  const currentRef = useRef<HTMLElement | null>(null)
  // Escape goes through the one layer stack: a menu opened inside a dialog closes first.
  useLayer({ kind: 'menu', enabled: open, elementRef: menuRef, onEscape: () => onCloseRef.current() })

  useLayoutEffect(() => {
    if (!open) return
    const el = menuRef.current
    if (!el) {
      setPos({ left: x, top: y })
      return
    }
    const reposition = () => {
      const rect = el.getBoundingClientRect()
      const next = clampMenuPosition(x, y, rect.width || 220, rect.height || 120)
      setPos(previous => previous.left === next.left && previous.top === next.top ? previous : next)
    }
    reposition()
    // Scope choices resolve asynchronously; keep a growing menu inside the viewport.
    const observer = new ResizeObserver(reposition)
    observer.observe(el)
    return () => observer.disconnect()
    // Do not depend on `children` — parent harvest re-renders would re-measure and make hover feel sticky.
  }, [open, x, y, menuRef])

  // After useLayer (registered first, so a menu inside a dialog may take the focus).
  useLayoutEffect(() => {
    if (!open) return
    const menu = menuRef.current
    if (!menu) return
    const active = document.activeElement
    const opener = active instanceof HTMLElement && active !== document.body && !menu.contains(active) ? active : null
    const first = menuItems(menu)[0] ?? null
    currentRef.current = first
    setRoving(menu, first)
    first?.focus({ preventScroll: true })
    // Items rendered later (resolved ban scope, a sub-form) join the roving set.
    const observer = new MutationObserver(() => {
      const current = currentRef.current
      currentRef.current = current && menu.contains(current) ? current : (menuItems(menu)[0] ?? null)
      setRoving(menu, currentRef.current)
    })
    observer.observe(menu, { childList: true, subtree: true })
    return () => {
      observer.disconnect()
      currentRef.current = null
      // After the commit: an outside press may already have moved the focus somewhere else.
      queueMicrotask(() => {
        const now = document.activeElement
        if (now && now !== document.body && now.isConnected && !menu.contains(now)) return
        if (opener && opener.isConnected) opener.focus({ preventScroll: true })
      })
    }
  }, [open, menuRef])

  useLayoutEffect(() => {
    if (!open) return
    const close = () => onCloseRef.current()
    const onOutside = (e: Event) => {
      if (menuRef.current?.contains(e.target as Node)) return
      close()
    }
    // Mouse/click fallback also handles native context-menu gestures that suppress pointer events.
    // Capture before gallery handlers; no timer that can lag behind harvest work.
    window.addEventListener('pointerdown', onOutside, true)
    window.addEventListener('mousedown', onOutside, true)
    window.addEventListener('click', onOutside, true)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('pointerdown', onOutside, true)
      window.removeEventListener('mousedown', onOutside, true)
      window.removeEventListener('click', onOutside, true)
      window.removeEventListener('blur', close)
    }
  }, [open, menuRef])

  if (!open) return null

  const onFocus = (e: ReactFocusEvent<HTMLDivElement>) => {
    const menu = menuRef.current
    const target = e.target as HTMLElement
    if (!menu || !target.matches?.(ITEM)) return
    currentRef.current = target
    setRoving(menu, target)
  }

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // Keys inside the menu belong to it: they must not reach the card or tab that rendered it (React tree).
    e.stopPropagation()
    const menu = menuRef.current
    const target = e.target as HTMLElement
    // A field inside the menu (assign-folder input) keeps its own keys.
    if (!menu || !target.matches?.(ITEM) || e.altKey || e.ctrlKey || e.metaKey) return
    if (e.key === 'Tab') {
      e.preventDefault()
      onCloseRef.current()
      return
    }
    const items = menuItems(menu)
    if (items.length === 0) return
    const index = items.indexOf(target)
    let next: HTMLElement | undefined
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = items[index < 0 ? 0 : (index + 1) % items.length]
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = items[index <= 0 ? items.length - 1 : index - 1]
    else if (e.key === 'Home') next = items[0]
    else if (e.key === 'End') next = items[items.length - 1]
    else return
    e.preventDefault()
    currentRef.current = next
    setRoving(menu, next)
    next.focus({ preventScroll: true })
  }

  return createPortal(
    <div
      ref={menuRef}
      className="context-menu"
      role="menu"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
    >
      {children}
    </div>,
    document.body
  )
}
