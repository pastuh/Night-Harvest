import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  type CSSProperties,
  type HTMLAttributes,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent
} from 'react'
import { createPortal } from 'react-dom'

import { useLayer, wasTopAtPointerDown } from './layer-stack'

/** Overlay dismiss is ignored this long after opening, so a long opening press cannot close the dialog. */
const OVERLAY_GUARD_MS = 280

const DialogTitleIdContext = createContext<string | undefined>(undefined)

/** True inside a `Dialog` (through portals too: React context follows the component tree). */
export function useInsideDialog(): boolean {
  return useContext(DialogTitleIdContext) !== undefined
}

/** The dialog's title; its id is unique per dialog and named by the dialog's `aria-labelledby`. */
export function DialogTitle({
  children,
  as: Heading = 'h3',
  ...rest
}: HTMLAttributes<HTMLHeadingElement> & { as?: 'h2' | 'h3' }) {
  const id = useContext(DialogTitleIdContext)
  return (
    <Heading {...rest} id={id}>
      {children}
    </Heading>
  )
}

type DialogProps = {
  /** Escape (top layer only) and a press + click on the overlay itself; it may decline (e.g. while busy). */
  onClose: () => void
  /** Extra classes on the card element. */
  className?: string
  /** The card's base class (default `modal-card`); a page overlay uses its own page classes. */
  cardClassName?: string
  overlayClassName?: string
  overlayStyle?: CSSProperties
  /** Default true. False: a press on the overlay never closes (a page overlay whose card fills it). */
  dismissOnOverlay?: boolean
  /**
   * Hidden under another page overlay that is not a layer (the model detail page): off the layer stack (no Escape,
   * no focus trap), `aria-hidden`, not `aria-modal`.
   */
  inactive?: boolean
  /**
   * Default true. False: a page overlay that leaves the rest of the window usable (navigation outside it) — it still
   * takes the initial focus and gives it back on close, but Tab and focus are not kept inside it.
   */
  containFocus?: boolean
  /** Element focused on open (e.g. the safe button of a confirm, the input of a form dialog). */
  initialFocusRef?: RefObject<HTMLElement | null>
  children: ReactNode
}

/** React events stop at the portal root, so a card that rendered the dialog never sees them. */
const stop = (event: SyntheticEvent) => event.stopPropagation()

/**
 * Modal dialog primitive: portal to `<body>`, `role="dialog"`, `aria-modal`, a `useId()` title, a
 * layer on the one stack (Escape, focus trap, initial focus and restore), and overlay dismiss only for a press that
 * started on the overlay while this dialog was the top layer and after the 280 ms guard.
 */
export function Dialog({
  onClose,
  className,
  cardClassName = 'modal-card',
  overlayClassName = 'modal-overlay',
  overlayStyle,
  dismissOnOverlay = true,
  inactive = false,
  containFocus = true,
  initialFocusRef,
  children
}: DialogProps) {
  const titleId = useId()
  const cardRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const readyRef = useRef(false)
  const pressedOverlayRef = useRef(false)

  const layerId = useLayer({
    kind: 'dialog',
    modal: true,
    contain: containFocus,
    suspended: inactive,
    elementRef: cardRef,
    initialFocusRef,
    onEscape: () => onCloseRef.current()
  })

  useEffect(() => {
    readyRef.current = false
    const timer = window.setTimeout(() => {
      readyRef.current = true
    }, OVERLAY_GUARD_MS)
    return () => window.clearTimeout(timer)
  }, [])

  const onOverlayPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.stopPropagation()
    pressedOverlayRef.current = event.target === event.currentTarget && wasTopAtPointerDown(layerId)
  }

  // A press that started on the overlay but was released on the card gets its click on the overlay (the common
  // ancestor); it must be released on the overlay too.
  const onOverlayPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.stopPropagation()
    if (event.target !== event.currentTarget) pressedOverlayRef.current = false
  }

  const onOverlayClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.stopPropagation()
    const pressed = pressedOverlayRef.current
    pressedOverlayRef.current = false
    if (dismissOnOverlay && pressed && event.target === event.currentTarget && readyRef.current) onCloseRef.current()
  }

  return createPortal(
    <div
      className={overlayClassName}
      style={overlayStyle}
      aria-hidden={inactive || undefined}
      onPointerDown={onOverlayPointerDown}
      onClick={onOverlayClick}
      onPointerUp={onOverlayPointerUp}
      onMouseDown={stop}
      onMouseUp={stop}
      onDoubleClick={stop}
      onContextMenu={stop}
      onKeyDown={stop}
      onKeyUp={stop}
      onFocus={stop}
      onBlur={stop}
    >
      <div
        ref={cardRef}
        className={className ? `${cardClassName} ${className}` : cardClassName}
        role="dialog"
        aria-modal={inactive || !containFocus ? undefined : 'true'}
        aria-labelledby={titleId}
      >
        <DialogTitleIdContext.Provider value={titleId}>{children}</DialogTitleIdContext.Provider>
      </div>
    </div>,
    document.body
  )
}
