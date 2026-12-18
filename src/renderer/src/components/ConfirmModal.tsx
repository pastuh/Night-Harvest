import { useRef, useState, type ReactNode } from 'react'

import { useT } from '../i18n/context'
import { Dialog, DialogTitle } from './ui/Dialog'

interface Props {
  title?: string
  message: string
  /** Optional scrollable detail under the message (e.g. model move preview). */
  detail?: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  /**
   * Optional second destructive action (e.g. "Delete all versions").
   * Shown between Cancel and the primary confirm when set.
   */
  secondaryConfirmLabel?: string
  onSecondaryConfirm?: () => void
  /** Use danger styling for destructive confirms (Ban / delete). */
  danger?: boolean
  /**
   * Optional "Don't ask me again (this session)" checkbox. When present the checkbox
   * appears below the message; `onConfirm` is still called normally — the caller decides
   * whether to honor the checkbox value (e.g. store it module-scoped / sessionStorage).
   */
  dontAskAgainLabel?: string
  dontAskAgainDefault?: boolean
  onDontAskAgainChange?: (checked: boolean) => void
  onConfirm: () => void
  onCancel: () => void
}

export function ConfirmModal({
  title,
  message,
  detail,
  confirmLabel,
  cancelLabel,
  secondaryConfirmLabel,
  onSecondaryConfirm,
  danger = false,
  dontAskAgainLabel,
  dontAskAgainDefault = false,
  onDontAskAgainChange,
  onConfirm,
  onCancel
}: Props) {
  const t = useT()
  const [dontAsk, setDontAsk] = useState(dontAskAgainDefault)
  /** The safe choice gets the initial focus, also in the "don't ask again" variant. */
  const cancelRef = useRef<HTMLButtonElement>(null)

  const toggleDontAsk = (checked: boolean) => {
    setDontAsk(checked)
    onDontAskAgainChange?.(checked)
  }

  return (
    <Dialog className="confirm-modal" onClose={onCancel} initialFocusRef={cancelRef}>
      <DialogTitle>{title ?? t('common.confirmTitle')}</DialogTitle>
      <p className="confirm-modal-message">{message}</p>
      {detail ? <div className="confirm-modal-detail">{detail}</div> : null}
      <div className="modal-footer confirm-modal-actions">
        {dontAskAgainLabel ? (
          <label className="checkbox-field confirm-modal-dont-ask">
            <input
              type="checkbox"
              checked={dontAsk}
              onChange={(e) => toggleDontAsk(e.target.checked)}
            />
            {dontAskAgainLabel}
          </label>
        ) : (
          <span />
        )}
        <div className="confirm-modal-buttons">
          <button ref={cancelRef} type="button" onClick={onCancel}>
            {cancelLabel ?? t('common.cancel')}
          </button>
          {secondaryConfirmLabel && onSecondaryConfirm ? (
            <button
              type="button"
              className={danger ? 'danger-btn' : undefined}
              onClick={onSecondaryConfirm}
            >
              {secondaryConfirmLabel}
            </button>
          ) : null}
          <button
            type="button"
            className={danger ? 'danger-btn' : 'primary'}
            onClick={onConfirm}
          >
            {confirmLabel ?? t('common.confirm')}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
