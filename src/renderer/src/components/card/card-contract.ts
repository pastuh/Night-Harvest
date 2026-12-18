/** Pages with a card grid. Updates is the `pending` tab, Early access the `awaiting` tab. */
export type CardPage = 'browse' | 'library' | 'updates' | 'earlyAccess' | 'missing' | 'incomplete'
export type CardAction = 'queue' | 'select' | 'details' | 'seen'
type CardKey = 'Enter' | 'Space' | 'Q' | 'S'
/** The handlers a page offers a card; an action without a handler does nothing (e.g. Updates outside Mark-seen). */
export type CardActionHandlers = Partial<Record<CardAction, () => void>>

interface CardActionRow {
  readonly click: CardAction | null
  readonly keys: Readonly<Partial<Record<CardKey, CardAction>>>
}

const row = (click: CardAction | null, keys: Partial<Record<CardKey, CardAction>> = {}): CardActionRow =>
  Object.freeze({ click, keys: Object.freeze({ ...keys }) })

/**
 * The card click and keys per page. Early access: Enter = details, S = seen (Mark-seen mode).
 * Incomplete: Enter = details, Q = queue (the Download button's action). Updates: click and Space = seen
 * (Mark-seen mode), Enter = details, S = seen, Q = queue (the Download button's action). Missing: click,
 * Enter and Space = details, S = seen (Mark-seen mode); no Q (no Missing card has a queue action).
 * Library: click = select (Ctrl+click is the same click), Enter = details, Space = select; no Q, no S.
 * Browse: click = queue / unqueue, Enter = details, Q = queue (the click's action); no Space, S.
 */
export const CARD_ACTIONS: Readonly<Record<CardPage, CardActionRow>> = Object.freeze({
  browse: row('queue', { Enter: 'details', Q: 'queue' }),
  library: row('select', { Enter: 'details', Space: 'select' }),
  updates: row('seen', { Enter: 'details', Space: 'seen', Q: 'queue', S: 'seen' }),
  earlyAccess: row(null, { Enter: 'details', S: 'seen' }),
  missing: row('details', { Enter: 'details', Space: 'details', S: 'seen' }),
  incomplete: row(null, { Enter: 'details', Q: 'queue' })
})

/** A click or key on one of these inside a card never runs the card action (when the shell guards). */
export const CARD_INTERACTIVE_SELECTOR =
  'button, a, input, label, select, textarea, .tag-chip, [role="menuitem"]'

/** Modifier state of a key press (a KeyboardEvent; `isComposing` from the native event). */
interface CardKeyModifiers {
  ctrlKey?: boolean
  altKey?: boolean
  metaKey?: boolean
  isComposing?: boolean
}

/** The modifier state of a (React) keydown; `isComposing` comes from the native event. */
export function cardKeyModifiers(e: {
  ctrlKey: boolean
  altKey: boolean
  metaKey: boolean
  nativeEvent?: { isComposing?: boolean }
}): CardKeyModifiers {
  return { ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey, isComposing: e.nativeEvent?.isComposing === true }
}

/**
 * The card key a press is, or null. Nothing while an IME composes; the letter keys Q / S only
 * without Ctrl / Alt / Meta (those are shortcuts; Shift = the capital letter).
 */
function cardKeyOf(key: string, mods: CardKeyModifiers = {}): CardKey | null {
  if (mods.isComposing) return null
  if (key === 'Enter') return 'Enter'
  if (key === ' ') return 'Space'
  if (mods.ctrlKey || mods.altKey || mods.metaKey) return null
  if (key === 'q' || key === 'Q') return 'Q'
  if (key === 's' || key === 'S') return 'S'
  return null
}

/** The handler a card click runs on `page`, or undefined when the page offers none. */
export function cardClickHandler(
  page: CardPage,
  handlers: CardActionHandlers | undefined
): (() => void) | undefined {
  const action = CARD_ACTIONS[page].click
  return action ? handlers?.[action] : undefined
}

/** The handler a card key runs on `page`, or undefined. */
export function cardKeyHandler(
  page: CardPage,
  handlers: CardActionHandlers | undefined,
  key: string,
  mods?: CardKeyModifiers
): (() => void) | undefined {
  const name = cardKeyOf(key, mods)
  const action = name ? CARD_ACTIONS[page].keys[name] : undefined
  return action ? handlers?.[action] : undefined
}

/** True when any card key of `page` has a handler. */
export function cardHasKeys(page: CardPage, handlers: CardActionHandlers | undefined): boolean {
  return Object.values(CARD_ACTIONS[page].keys).some((action) => action != null && handlers?.[action] != null)
}
