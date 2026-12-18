import type { AppLocale } from '../../../shared/locale'
import type { MessageKey } from './context'

/** The name of each UI language (its endonym, the same in every dictionary): the Settings select and first run. */
export const LOCALE_LABEL_KEY: Record<AppLocale, MessageKey> = {
  en: 'settings.options.langEn',
  lt: 'settings.options.langLt',
  pl: 'settings.options.langPl'
}
