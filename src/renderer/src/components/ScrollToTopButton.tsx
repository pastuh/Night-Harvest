import { useEffect, useRef, useState } from 'react'
import { useT } from '../i18n/context'

const SHOW_AFTER_PX = 280
const FOCUSABLE =
  'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** Floating control: scroll the main `.content` pane back to the top. */
export function ScrollToTopButton() {
  const t = useT()
  const [visible, setVisible] = useState(false)
  const visibleRef = useRef(false)

  useEffect(() => {
    const onScroll = (e: Event) => {
      const target = e.target
      if (!(target instanceof HTMLElement) || !target.classList.contains('content')) return
      const next = target.scrollTop > SHOW_AFTER_PX
      if (next === visibleRef.current) return
      visibleRef.current = next
      setVisible(next)
    }
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => document.removeEventListener('scroll', onScroll, true)
  }, [])

  // While hidden (opacity 0) the button is no Tab stop and not announced.
  return (
    <button
      type="button"
      className={`scroll-to-top${visible ? ' is-visible' : ''}`}
      title={t('common.scrollToTop')}
      aria-label={t('common.scrollToTop')}
      tabIndex={visible ? undefined : -1}
      aria-hidden={visible ? undefined : true}
      inert={visible ? undefined : ''}
      onClick={(e) => {
        const el = document.querySelector('.content')
        if (el instanceof HTMLElement) {
          // No smooth scrolling under reduced motion (the CSS block cannot reach a script scroll).
          const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true ||
            document.documentElement.classList.contains('reduce-motion')
          el.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' })
          // The button turns inert at the top; a keyboard user's focus moves to the first stop of the page
          // instead of falling to <body>.
          if (e.currentTarget.contains(document.activeElement)) {
            const first = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].find(
              (node) =>
                !node.closest('[inert], [aria-hidden="true"], .tab-keepalive-offscreen') &&
                node.getClientRects().length > 0
            )
            first?.focus({ preventScroll: true })
          }
        }
      }}
    >
      <span className="scroll-to-top-arrow" aria-hidden>
        ↑
      </span>
    </button>
  )
}
