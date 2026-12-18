import { localeChoices, type AppLocale } from '../../../shared/locale'
import { useT } from '../i18n/context'
import { LOCALE_LABEL_KEY } from '../i18n/locale-labels'

/** The `<option>`s of the language select: the offered languages plus the stored one. */
export function LocaleOptions({ stored }: { stored: AppLocale }) {
  const t = useT()
  return (
    <>
      {localeChoices(stored).map((value) => (
        <option key={value} value={value}>
          {t(LOCALE_LABEL_KEY[value])}
        </option>
      ))}
    </>
  )
}
