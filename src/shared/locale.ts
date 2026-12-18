export type AppLocale = 'en' | 'lt' | 'pl'

/** Every locale the code knows. */
export const UI_LOCALES: readonly AppLocale[] = ['en', 'lt', 'pl']

/** The locales the UI offers (the Settings select and the first-run radios). */
export const SELECTABLE_LOCALES: readonly AppLocale[] = ['en', 'lt', 'pl']

export function normalizeLocale(value: unknown): AppLocale {
  return (UI_LOCALES as readonly unknown[]).includes(value) ? (value as AppLocale) : 'en'
}

/** The language lists: the selectable locales plus the stored one when it is not selectable. */
export function localeChoices(stored: AppLocale): readonly AppLocale[] {
  return SELECTABLE_LOCALES.includes(stored) ? SELECTABLE_LOCALES : [...SELECTABLE_LOCALES, stored]
}

const INTL_TAGS: Record<AppLocale, string | null> = { en: null, lt: 'lt-LT', pl: 'pl-PL' }

/** The Intl locale of a date site: en keeps the tag the site passes, lt and pl their own. */
export function intlLocale(locale: AppLocale, enTag: string | undefined): string | undefined {
  return INTL_TAGS[locale] ?? enTag
}
