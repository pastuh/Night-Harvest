import { useEffect, useRef, useState } from 'react'

import { useT } from '../i18n/context'
import { Dialog, DialogTitle } from './ui/Dialog'

/** One entry of about/third-party-notices.json (a generated file). */
interface NoticeEntry {
  name: string
  version: string
  licence: string
  /** The package's own licence file; null = the package has none. */
  licenceFile: string | null
  licenceText: string
}

interface Notices {
  packages: NoticeEntry[]
}

type LoadState = { kind: 'loading' } | { kind: 'ready'; notices: Notices } | { kind: 'failed' }

interface Props {
  onClose: () => void
}

/**
 * The third-party licences, in the shared Dialog. The list (generated, ~120 KB) is loaded by a dynamic import, so it
 * is a separate chunk that only this dialog fetches. Chromium's notices file is named, never opened.
 */
export function ThirdPartyNoticesDialog({ onClose }: Props) {
  const t = useT()
  const closeRef = useRef<HTMLButtonElement>(null)
  const [state, setState] = useState<LoadState>({ kind: 'loading' })

  useEffect(() => {
    let alive = true
    import('../about/third-party-notices.json')
      .then((mod) => {
        if (alive) setState({ kind: 'ready', notices: mod.default as Notices })
      })
      .catch(() => {
        if (alive) setState({ kind: 'failed' })
      })
    return () => {
      alive = false
    }
  }, [])

  return (
    <Dialog className="third-party-dialog" onClose={onClose} initialFocusRef={closeRef}>
      <DialogTitle>{t('help.about.thirdPartyTitle')}</DialogTitle>
      {state.kind === 'loading' && <p className="muted">{t('common.loading')}</p>}
      {state.kind === 'failed' && <p className="muted">{t('help.about.thirdPartyFailed')}</p>}
      {state.kind === 'ready' && (
        <>
          <p className="muted">{t('help.about.thirdPartyIntro', { count: state.notices.packages.length })}</p>
          <p className="muted">{t('help.about.chromium')}</p>
          <ul className="third-party-list">
            {state.notices.packages.map((entry) => (
              <li key={`${entry.name}@${entry.version}`} className="third-party-entry">
                <details>
                  <summary>
                    {entry.name} {entry.version} · {entry.licence}
                  </summary>
                  {entry.licenceFile ? (
                    <pre className="third-party-text">{entry.licenceText}</pre>
                  ) : (
                    <p className="muted">{t('help.about.noLicenceFile')}</p>
                  )}
                </details>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="modal-footer">
        <button ref={closeRef} type="button" onClick={onClose}>
          {t('help.about.close')}
        </button>
      </div>
    </Dialog>
  )
}
