import {
  ACTIVITY_MESSAGE_TEXT,
  type ActivityMessage,
  type ActivityMessageCode,
  type ActivityVar
} from '../../../shared/activity-message'
import type { AppLocale } from '../../../shared/locale'
import type { ActivityEntry } from '../../../shared/types'
import type { MessageKey, TranslateFn } from '../i18n/context'
import { modelNameText } from './civitai-labels'
import { downloadReasonText } from './download-reason'
import { incompleteReasonText } from './main-reason'

// Every code main logs has a key (compile-time complete); en renders the frozen English of
// src/shared/activity-message.ts. The special codes are the same in every language: `text` (data), `reason` (a
// download reason: downloadReasonText in lt / pl, else an Incomplete reason), list joins.
type SpecialCode = 'text' | 'reason' | 'joinComma' | 'joinSemicolon'
type KeyedCode = Exclude<ActivityMessageCode, SpecialCode>

/** Compile-time complete: a code without an ctivityMsg.* key does not typecheck. */
const key = (code: KeyedCode): MessageKey => `activityMsg.${code}`

const has = (record: object, name: string): boolean => Object.prototype.hasOwnProperty.call(record, name)

/**
 * A placeholder model name main made ("Model #id" / "Local #id") in the UI language, display only: `name`,
 * the first part of `item` ("name · base · #id"), each part of `names` ("A, B, C"). Other values stay as sent.
 */
function nameVarText(t: TranslateFn, name: string, value: string): string {
  if (name === 'name') return modelNameText(value, t)
  if (name === 'item') {
    const [first, ...rest] = value.split(' · ')
    return [modelNameText(first, t), ...rest].join(' · ')
  }
  if (name === 'names') return value.split(', ').map((part) => modelNameText(part, t)).join(', ')
  return value
}

/** The text of a code and its values in the UI language; null when the message or a nested part is not known. */
function partText(t: TranslateFn, msg: unknown, locale: AppLocale, depth: number): string | null {
  if (depth > 64 || !msg || typeof msg !== 'object') return null
  const { code, vars } = msg as { code?: unknown; vars?: unknown }
  if (typeof code !== 'string' || !has(ACTIVITY_MESSAGE_TEXT, code)) return null
  if (vars !== undefined && (vars === null || typeof vars !== 'object' || Array.isArray(vars))) return null
  const filled: Record<string, string | number> = {}
  for (const [name, value] of Object.entries((vars ?? {}) as Record<string, unknown>)) {
    if (typeof value === 'string') filled[name] = nameVarText(t, name, value)
    else if (typeof value === 'number') filled[name] = value
    else {
      const nested = partText(t, value, locale, depth + 1)
      if (nested == null) return null
      filled[name] = nested
    }
  }
  const text = typeof filled.text === 'string' ? filled.text : String(filled.text ?? '')
  if (code === 'text') return text
  if (code === 'reason') {
    if (locale === 'en') return text
    const shown = downloadReasonText(t, { reason: text }, text)
    return shown === text.trim() ? incompleteReasonText(t, text) || text : shown
  }
  if (code === 'joinComma') return `${filled.a ?? ''}, ${filled.b ?? ''}`
  if (code === 'joinSemicolon') return `${filled.a ?? ''}; ${filled.b ?? ''}`
  return t(key(code as KeyedCode), filled)
}

/**
 * An Activity line in the UI language. A known code reads its key (nested parts too); a line of an older build (no
 * code), an unknown code or a broken value shows the stored English `message`; nothing → ''.
 */
export function activityMessageText(
  t: TranslateFn,
  entry: Pick<ActivityEntry, 'message' | 'messageMsg'> | null | undefined,
  locale: AppLocale = 'en'
): string {
  const sent = typeof entry?.message === 'string' ? entry.message : ''
  const msg = entry?.messageMsg as ActivityMessage | ActivityVar | null | undefined
  if (!msg) return sent
  return partText(t, msg, locale, 0) ?? sent
}
