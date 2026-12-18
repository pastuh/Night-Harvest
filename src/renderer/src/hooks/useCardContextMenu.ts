import { useCallback, useRef, useState } from 'react'

/** The part of a contextmenu event the opener reads (a React or a DOM mouse event). */
type MenuEvent = Pick<MouseEvent, 'clientX' | 'clientY' | 'preventDefault' | 'stopPropagation'>

/**
 * The card context menu of a list page. `menu` = the open menu's point and the page's
 * payload (null = closed; `setMenu(null)` closes it), `menuRef` for ContextMenuPortal, which owns Escape, outside
 * press, blur, Tab and the arrow keys. `open` = preventDefault (and stopPropagation where the page asks for it), then
 * the event's point: the pointer, or the focused card for the ContextMenu key / Shift+F10. The menu items stay in the
 * page.
 */
export function useCardContextMenu<P extends object>(options: { stopPropagation?: boolean } = {}) {
  const [menu, setMenu] = useState<({ x: number; y: number } & P) | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const stopPropagation = options.stopPropagation === true
  const open = useCallback((e: MenuEvent, payload: P) => {
    e.preventDefault()
    if (stopPropagation) e.stopPropagation()
    setMenu({ x: e.clientX, y: e.clientY, ...payload })
  }, [stopPropagation])
  return { menu, setMenu, menuRef, open }
}
