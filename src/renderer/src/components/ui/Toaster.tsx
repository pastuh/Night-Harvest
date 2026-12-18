import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '../../i18n/context'
import { getToasts, notify, TOAST_AUTO_CLOSE_MS, useToasts, type Toast } from './notify'

/**
 * After the region is inserted, toasts are shown from this delay on: screen readers announce changes inside a live
 * region they already know; a region inserted together with its text is often read late or not at all.
 */
const REGION_SETTLE_MS = 100
const ICON: Record<Toast['kind'], string> = { error: '!', success: '✓', info: 'i' }

function ToastItem({ toast }: { toast: Toast }) {
  const t = useT()
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const paused = hovered || focused
  // Each show of a message is its own item (keyed by seq), so the countdown starts fresh with it.
  const remaining = useRef(TOAST_AUTO_CLOSE_MS)

  const sticky = toast.kind === 'error' || Boolean(toast.action)

  // Success / info close themselves (not with an action); hover or focus pauses the countdown, which then continues
  // with the rest.
  useEffect(() => {
    if (sticky) return
    if (paused) return
    const started = Date.now()
    const timer = window.setTimeout(() => notify.dismiss(toast.id), remaining.current)
    return () => {
      window.clearTimeout(timer)
      remaining.current = Math.max(0, remaining.current - (Date.now() - started))
    }
  }, [toast.id, toast.seq, sticky, paused])

  const action = toast.action

  return (
    <div
      className={`ui-toast ui-toast-${toast.kind}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false)
      }}
    >
      <span className="ui-toast-icon" aria-hidden="true">
        {ICON[toast.kind]}
      </span>
      <span className="ui-toast-message">{toast.message}</span>
      {action ? (
        <button
          type="button"
          className="ui-toast-action"
          title={action.title}
          onClick={() => {
            // The action first (it may move the focus out of the toast), then this show of the toast closes (not a
            // newer message the action put under the same id).
            action.onAction()
            if (getToasts().some((t) => t.id === toast.id && t.seq === toast.seq)) notify.dismiss(toast.id)
          }}
        >
          {action.label}
        </button>
      ) : null}
      <button
        type="button"
        className="ui-toast-close"
        aria-label={t('ui.dismissNotification')}
        title={t('ui.dismissNotification')}
        onClick={() => notify.dismiss(toast.id)}
      >
        ×
      </button>
    </div>
  )
}

/**
 * The one toast region, portalled to <body> above modals (`--z-toast`). The (empty, invisible)
 * region is mounted with the App, so screen readers know it before the first message. One polite live
 * region; no role=status/alert inside it. A toast is keyed by its show (seq), so the same message shown again is a
 * new node and is announced again.
 */
export function Toaster() {
  const toasts = useToasts()
  const t = useT()
  // Messages that arrive while the region is being inserted wait one short beat (the first render after mount).
  const [settled, setSettled] = useState(false)

  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(true), REGION_SETTLE_MS)
    return () => window.clearTimeout(timer)
  }, [])

  return createPortal(
    <div className="ui-toaster" role="region" aria-live="polite" aria-relevant="additions text" aria-label={t('ui.notifications')}>
      {settled ? toasts.map((toast) => <ToastItem key={`${toast.id}:${toast.seq}`} toast={toast} />) : null}
    </div>,
    document.body
  )
}
