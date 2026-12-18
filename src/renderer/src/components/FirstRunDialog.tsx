import { useRef, useState } from 'react'

import { localeChoices, type AppLocale } from '../../../shared/locale'
import type { ContentFilter } from '../../../shared/types'
import { useT, type MessageKey } from '../i18n/context'
import { LOCALE_LABEL_KEY } from '../i18n/locale-labels'
import { Dialog, DialogTitle } from './ui/Dialog'

export interface FirstRunChoice {
  locale: AppLocale
  contentFilter: ContentFilter
  blurPreviews: boolean
}

interface Props {
  /** The stored language, preselected; SFW and blur are always preselected. */
  initialLocale: AppLocale
  /** The language applies to the whole UI at once, without a save. */
  onLocaleChange: (locale: AppLocale) => void
  /** Every close (the button, Escape, the overlay) hands over what the dialog shows; the App saves it once. */
  onClose: (choice: FirstRunChoice) => void
}

const CONTENT: readonly (readonly [ContentFilter, MessageKey])[] = [
  ['sfw', 'settings.options.contentSfw'],
  ['all', 'settings.options.contentAll'],
  ['nsfw', 'settings.options.contentNsfw']
]

/** Shown once after a clean first start, while `firstRunPending === true`. */
export function FirstRunDialog({ initialLocale, onLocaleChange, onClose }: Props) {
  const t = useT()
  const [locale, setLocale] = useState<AppLocale>(initialLocale)
  const [contentFilter, setContentFilter] = useState<ContentFilter>('sfw')
  const [blurPreviews, setBlurPreviews] = useState(true)
  const startRef = useRef<HTMLButtonElement>(null)
  const closingRef = useRef(false)

  const close = () => {
    if (closingRef.current) return
    closingRef.current = true
    onClose({ locale, contentFilter, blurPreviews })
  }

  const chooseLocale = (next: AppLocale) => {
    setLocale(next)
    onLocaleChange(next)
  }

  return (
    <Dialog className="first-run-dialog" onClose={close} initialFocusRef={startRef}>
      <DialogTitle>{t('firstRun.title')}</DialogTitle>
      <p className="first-run-intro">{t('firstRun.intro')}</p>
      <fieldset className="first-run-group">
        <legend>{t('settings.fields.language')}</legend>
        {/* The offered languages plus the stored one, so a stored pl shows as a checked "Polski". */}
        {localeChoices(initialLocale).map((value) => (
          <label key={value} className="first-run-option">
            <input
              type="radio"
              name="first-run-locale"
              value={value}
              checked={locale === value}
              onChange={() => chooseLocale(value)}
            />
            {t(LOCALE_LABEL_KEY[value])}
          </label>
        ))}
      </fieldset>
      <fieldset className="first-run-group">
        <legend>{t('settings.fields.contentFilter')}</legend>
        {CONTENT.map(([value, label]) => (
          <label key={value} className="first-run-option">
            <input
              type="radio"
              name="first-run-content"
              value={value}
              checked={contentFilter === value}
              onChange={() => setContentFilter(value)}
            />
            {t(label)}
          </label>
        ))}
        <p className="muted first-run-hint">{t('firstRun.contentHint')}</p>
      </fieldset>
      <div className="first-run-group">
        <label className="first-run-option">
          <input
            type="checkbox"
            name="first-run-blur"
            checked={blurPreviews}
            onChange={(e) => setBlurPreviews(e.target.checked)}
          />
          {t('settings.fields.blurPreviews')}
        </label>
        <p className="muted first-run-hint">{t('firstRun.blurHint')}</p>
      </div>
      <div className="modal-footer">
        <button ref={startRef} type="button" className="primary first-run-start" onClick={close}>
          {t('firstRun.start')}
        </button>
      </div>
    </Dialog>
  )
}
