import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { AppLocale } from '../../../shared/locale'
import { en, type Messages } from './en'
import { lt } from './lt'
import { pl } from './pl'

function messagesFor(locale: AppLocale): Messages {
  // Live ESM bindings — the table is built per call, never snapshot into a stale module-level object (HMR-safe).
  // A Record over AppLocale, so a locale without a dictionary is a compile error.
  const table: Record<AppLocale, Messages> = { en, lt, pl }
  return table[locale] ?? en
}

function getNested(obj: Record<string, unknown>, path: string): string | undefined {
  const parts = path.split('.')
  let cur: unknown = obj
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[part]
  }
  return typeof cur === 'string' ? cur : undefined
}

/** Supports `{key}` and `{{key}}` placeholders. */
function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template
  return template.replace(/\{\{(\w+)\}\}|\{(\w+)\}/g, (match, doubleKey: string, singleKey: string) => {
    const key = doubleKey || singleKey
    return vars[key] !== undefined ? String(vars[key]) : match
  })
}

/** Every dot path to a string leaf of `Messages`, e.g. `'browse.unban'`. */
type LeafPaths<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string ? `${Prefix}${K}` : LeafPaths<T[K], `${Prefix}${K}.`>
}[keyof T & string]

export type MessageKey = LeafPaths<Messages>

export function translate(
  locale: AppLocale,
  key: MessageKey,
  vars?: Record<string, string | number>
): string {
  const messages = messagesFor(locale)
  const raw =
    getNested(messages as unknown as Record<string, unknown>, key) ??
    getNested(en as unknown as Record<string, unknown>, key) ??
    key
  return interpolate(raw, vars)
}

export type TranslateFn = (key: MessageKey, vars?: Record<string, string | number>) => string

const I18nContext = createContext<{ locale: AppLocale; t: TranslateFn }>({
  locale: 'en',
  t: (key, vars) => {
    const raw = getNested(en as unknown as Record<string, unknown>, key) ?? key
    return interpolate(raw, vars)
  }
})

export function getMessages(locale: AppLocale): Messages {
  return messagesFor(locale)
}

export function I18nProvider({
  locale,
  children
}: {
  locale: AppLocale
  children: ReactNode
}) {
  const value = useMemo(() => {
    const t: TranslateFn = (key, vars) => translate(locale, key, vars)
    return { locale, t }
  }, [locale])

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n() {
  return useContext(I18nContext)
}

export function useT(): TranslateFn {
  return useI18n().t
}
