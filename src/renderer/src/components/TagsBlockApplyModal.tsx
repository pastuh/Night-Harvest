import { useEffect, useRef } from 'react'

import type { HiddenTagApplyProgress } from '../../../shared/types'
import { useT } from '../i18n/context'
import { tagApplyText } from '../utils/tag-apply-message'
import { Dialog, DialogTitle } from './ui/Dialog'

/**
 * The Tags tab's view of an apply: main's progress, or, when the save returned before main reported done, the tag
 * the tab itself marks done (its own text, shown in the UI language).
 */
export type TagsBlockApplyState = HiddenTagApplyProgress & { blockedTag?: string }

type Props = {
  progress: TagsBlockApplyState
  /** Close is offered only when the apply is done (Escape and the overlay are ignored while it runs). */
  onClose: () => void
}

/** Tags tab: progress of applying a tag ban (purge queue, scan library) until done. */
export function TagsBlockApplyModal({ progress, onClose }: Props) {
  const t = useT()
  const done = progress.phase === 'done'
  const closeRef = useRef<HTMLButtonElement>(null)

  // While running the only button is disabled, so the dialog itself holds the focus; when done, Close takes it.
  useEffect(() => {
    if (!done) return
    const button = closeRef.current
    const card = button?.closest('.tags-block-apply-modal')
    const active = document.activeElement
    if (button && (active === card || active === document.body || active === null)) button.focus({ preventScroll: true })
  }, [done])

  return (
    <Dialog
      className="confirm-modal tags-block-apply-modal"
      onClose={() => {
        if (done) onClose()
      }}
      initialFocusRef={closeRef}
    >
      <DialogTitle>{t('tagsTab.blockApplyingTitle')}</DialogTitle>
      <p className="confirm-modal-message muted">{t('tagsTab.blockApplyingLead')}</p>
      <p className="tags-block-apply-status">
        {progress.blockedTag !== undefined
          ? t('tagsTab.tagBlockedMsg', { tag: progress.blockedTag })
          : tagApplyText(t, progress) ?? t('tagsTab.blockApplyingLead')}
      </p>
      {progress.total > 0 ? (
        <div className="tags-block-apply-bar" aria-hidden>
          <div
            className="tags-block-apply-bar-fill"
            style={{
              width: `${Math.min(100, Math.round((progress.scanned / progress.total) * 100))}%`
            }}
          />
        </div>
      ) : null}
      <ul className="tags-block-apply-stats muted">
        <li>{progress.tags.join(', ')}</li>
        <li>
          {t('tagsTab.blockApplyScanned', { count: progress.scanned })}
          {progress.total ? ` / ${progress.total}` : ''}
        </li>
        <li>{t('tagsTab.blockApplyMatched', { count: progress.matched })}</li>
        <li>{t('tagsTab.blockApplyPurged', { count: progress.purged })}</li>
        {progress.staleRemoved > 0 ? (
          <li>{t('tagsTab.blockApplyStaleRemoved', { count: progress.staleRemoved })}</li>
        ) : null}
      </ul>
      <div className="modal-footer confirm-modal-actions">
        <button ref={closeRef} type="button" className="primary" disabled={!done} onClick={onClose}>
          {done ? t('tagsTab.blockApplyingDone') : t('common.loading')}
        </button>
      </div>
    </Dialog>
  )
}
