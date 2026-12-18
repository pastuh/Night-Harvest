import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent, ReactNode } from 'react'
import { memo, useEffect, useRef } from 'react'
import {
  CARD_INTERACTIVE_SELECTOR,
  cardClickHandler,
  cardHasKeys,
  cardKeyHandler,
  cardKeyModifiers,
  type CardActionHandlers,
  type CardPage
} from './card-contract'

type DataAttributes = { [key: `data-${string}`]: string | undefined }

type CardShellProps = DataAttributes & {
  /** The page whose row of CARD_ACTIONS routes the card click and keys. */
  page: CardPage
  /** Handlers the page offers; an action without one does nothing. */
  actions?: CardActionHandlers
  /**
   * Handlers for the card keys only, over `actions` (Browse: the click toggles queue / unqueue, Q only
   * queues, so Q's handler is offered only while the card can be queued).
   */
  keyActions?: CardActionHandlers
  /**
   * 'button': role="button" + tabIndex=0 while the click action has a handler (StatusModelCard). 'none': not
   * focusable (the default; the reconcile page's static Library cards). 'roving':
   * role="article" named by `labelledBy`, tabIndex -1 until the grid's useCardRoving makes it the grid's one Tab stop;
   * the interactive descendant guard is always on.
   */
  focus?: 'none' | 'button' | 'roving'
  /** Id of the card title (aria-labelledby) when `focus` is 'roving'. */
  labelledBy?: string
  /** Skip the card action when the event starts on an interactive descendant. Off = StatusModelCard. */
  guardInteractive?: boolean
  className: string
  /** The card's own inline style (Browse: the settled-card dim); preserveHeight adds its min-height. */
  style?: CSSProperties
  /** The card's tooltip (Browse: the queue / download state hint). */
  title?: string
  children?: ReactNode
  onContextMenu?: (e: MouseEvent) => void
  /** Keep a reviewed placeholder from shrinking and moving the following grid rows. */
  preserveHeight?: boolean
  onPointerEnter?: (e: PointerEvent<HTMLDivElement>) => void
  onPointerLeave?: (e: PointerEvent<HTMLDivElement>) => void
}

function fromInteractive(e: MouseEvent<HTMLDivElement> | KeyboardEvent<HTMLDivElement>): boolean {
  const target = e.target as Element | null
  // A portal child (e.g. the More-tags popover) is a React descendant outside the card's DOM; its events
  // bubble to the card through React but are never the card's own.
  if (target && !e.currentTarget.contains(target)) return true
  const hit = target && typeof target.closest === 'function' ? target.closest(CARD_INTERACTIVE_SELECTOR) : null
  return hit != null && hit !== e.currentTarget && e.currentTarget.contains(hit)
}

export const CardShell = memo(function CardShell({
  page,
  actions,
  keyActions,
  focus = 'none',
  labelledBy,
  guardInteractive: guardOption = false,
  className,
  style,
  title,
  children,
  onContextMenu,
  preserveHeight,
  onPointerEnter,
  onPointerLeave,
  ...data
}: CardShellProps) {
  const cardRef = useRef<HTMLDivElement>(null)
  const measuredHeight = useRef(0)
  const preserveHeightRef = useRef(preserveHeight)
  preserveHeightRef.current = preserveHeight
  const trackHeight = preserveHeight != null
  useEffect(() => {
    if (!trackHeight) return
    const card = cardRef.current
    if (!card) return
    const measure = () => {
      if (!preserveHeightRef.current) measuredHeight.current = card.getBoundingClientRect().height
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(card)
    return () => observer.disconnect()
  }, [trackHeight])

  const onCardClick = cardClickHandler(page, actions)
  const keyHandlers = keyActions ? { ...actions, ...keyActions } : actions
  const asButton = focus === 'button' && onCardClick != null
  const roving = focus === 'roving'
  const guardInteractive = guardOption || roving

  return (
    <div
      ref={cardRef}
      style={preserveHeight && measuredHeight.current > 0 ? { ...style, minHeight: measuredHeight.current } : style}
      className={className}
      {...data}
      title={title}
      onClick={
        onCardClick
          ? (e) => {
              if (guardInteractive && fromInteractive(e)) return
              onCardClick()
            }
          : undefined
      }
      onContextMenu={onContextMenu}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onKeyDown={
        cardHasKeys(page, keyHandlers)
          ? (e) => {
              // A held key (repeat) runs nothing (a held Q would queue, unqueue, queue ...).
              if (e.repeat) return
              const run = cardKeyHandler(page, keyHandlers, e.key, cardKeyModifiers(e))
              if (!run || (guardInteractive && fromInteractive(e))) return
              e.preventDefault()
              run()
            }
          : undefined
      }
      role={roving ? 'article' : asButton ? 'button' : undefined}
      aria-labelledby={roving ? labelledBy : undefined}
      tabIndex={roving ? -1 : asButton ? 0 : undefined}
    >
      {children}
    </div>
  )
})
