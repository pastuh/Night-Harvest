import { Fragment, useRef } from 'react'

import { useT } from '../i18n/context'
import { SHORTCUT_GROUPS } from '../shortcuts'
import { Dialog, DialogTitle } from './ui/Dialog'

interface Props {
  /** Escape, the overlay and the Close button. */
  onClose: () => void
}

type ShortcutRow = (typeof SHORTCUT_GROUPS)[number]['rows'][number]

/** The key caps of one table row (`Ctrl`+`F` or `/`); shared by the sheet and the Help Keyboard section. */
export function ShortcutKeys({ row }: { row: ShortcutRow }) {
  const t = useT()
  const or = t('shortcuts.or')
  return (
    <>
      {row.keys.map((combo, i) => (
        <Fragment key={i}>
          {i === 0 ? null : i === row.keys.length - 1 ? ` ${or} ` : ', '}
          {combo.map((cap, j) => (
            <Fragment key={j}>
              {j > 0 ? '+' : null}
              <kbd>{typeof cap === 'string' ? cap : t(cap.text)}</kbd>
            </Fragment>
          ))}
        </Fragment>
      ))}
    </>
  )
}

/**
 * The keyboard shortcut sheet (F1 or ?), a Dialog (role="dialog") built from the one shortcut table.
 */
export function ShortcutSheet({ onClose }: Props) {
  const t = useT()
  const closeRef = useRef<HTMLButtonElement>(null)

  return (
    <Dialog className="shortcut-sheet" onClose={onClose} initialFocusRef={closeRef}>
      <DialogTitle>{t('shortcuts.title')}</DialogTitle>
      {SHORTCUT_GROUPS.map((group) => (
        <section key={group.id} className="shortcut-sheet-group">
          <h4>{t(group.title)}</h4>
          <dl className="shortcut-sheet-list">
            {group.rows.map((row) => (
              <div key={row.id} className="shortcut-sheet-row">
                <dt>
                  <ShortcutKeys row={row} />
                </dt>
                <dd>{t(row.label)}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      <p className="muted shortcut-sheet-note">{t('shortcuts.note')}</p>
      <div className="modal-footer">
        <button ref={closeRef} type="button" onClick={onClose}>
          {t('shortcuts.close')}
        </button>
      </div>
    </Dialog>
  )
}
