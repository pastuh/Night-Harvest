import { topLayerKind } from './components/ui/layer-stack'
import type { MessageKey } from './i18n/context'

/**
 * The application shortcuts, renderer only (no globalShortcut: it would take
 * keys from other applications). One table feeds the window handler, the shortcut sheet and the Help section.
 */

/** A key cap: the text printed on the key, or an i18n key for a key the lt UI names in words. */
type KeyCap = string | { readonly text: MessageKey }
/** One way to press a row: its caps pressed together (`Ctrl` + `F`). */
type KeyCombo = readonly KeyCap[]

interface ShortcutRow {
  readonly id: string
  /** Alternatives (`Ctrl` + `F` or `/`). */
  readonly keys: readonly KeyCombo[]
  readonly label: MessageKey
}

interface ShortcutGroup {
  readonly id: string
  readonly title: MessageKey
  readonly rows: readonly ShortcutRow[]
}

const row = (id: string, keys: KeyCombo[], label: MessageKey): ShortcutRow =>
  Object.freeze({ id, keys: Object.freeze(keys.map((combo) => Object.freeze([...combo]))), label })
const group = (id: string, title: MessageKey, rows: ShortcutRow[]): ShortcutGroup =>
  Object.freeze({ id, title, rows: Object.freeze(rows) })

/**
 * The `app` group is what the handler below runs; the other groups list keys that pages and layers handle themselves
 * (card-contract.ts CARD_ACTIONS, useCardRoving.ts, context menus, the layer stack, WatchRulesTab.tsx Ctrl+Z), unchanged.
 */
export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = Object.freeze([
  group('app', 'shortcuts.groupApp', [
    row('sheet', [['F1'], ['?']], 'shortcuts.sheet'),
    row('search', [['Ctrl', 'F'], ['/']], 'shortcuts.search'),
    row('tabs', [['Ctrl', '1 … 9']], 'shortcuts.tabs'),
    row('settings', [['Ctrl', ',']], 'shortcuts.settings')
  ]),
  group('cards', 'shortcuts.groupCards', [
    row('move', [['←'], ['→'], ['↑'], ['↓'], ['Home'], ['End']], 'shortcuts.cardMove'),
    row('details', [['Enter']], 'shortcuts.cardDetails'),
    row('click', [[{ text: 'shortcuts.keySpace' }]], 'shortcuts.cardClick'),
    row('queue', [['Q']], 'shortcuts.cardQueue'),
    row('seen', [['S']], 'shortcuts.cardSeen'),
    row('menu', [[{ text: 'shortcuts.keyMenu' }]], 'shortcuts.cardMenu')
  ]),
  group('layers', 'shortcuts.groupLayers', [
    row('escape', [['Esc']], 'shortcuts.escape'),
    row('undoRule', [['Ctrl', 'Z']], 'shortcuts.undoRule')
  ])
])

type ShortcutAction = { kind: 'sheet' } | { kind: 'search' } | { kind: 'tab'; index: number } | { kind: 'settings' }

interface ShortcutHandlers {
  openSheet: () => void
  /** Focus the current page's search field (see `focusPageSearch`). */
  focusSearch: () => void
  /** The n-th tab of the tab bar (0-based), through the tab button's own click path. */
  openTab: (index: number) => void
  openSettings: () => void
  /** True while the App takes no input (boot / busy overlay): no shortcut acts. */
  blocked?: () => boolean
}

const DIGIT_CODE = /^Digit([1-9])$/

/** The shortcut a key press is, by keys only. */
function shortcutOf(event: KeyboardEvent): ShortcutAction | null {
  if (event.ctrlKey) {
    // AltGr arrives as Ctrl+Alt on Windows: typing, never a shortcut. Meta and Shift make another shortcut.
    if (event.altKey || event.metaKey || event.shiftKey) return null
    // By code: the Lithuanian layout types letters on the number row; Ctrl+F the same on every layout.
    const digit = DIGIT_CODE.exec(event.code)
    if (digit) return { kind: 'tab', index: Number(digit[1]) - 1 }
    if (event.code === 'Comma') return { kind: 'settings' }
    if (event.code === 'KeyF') return { kind: 'search' }
    return null
  }
  if (event.altKey || event.metaKey) return null
  if (event.key === 'F1') return event.shiftKey ? null : { kind: 'sheet' }
  // By key: wherever the layout puts the symbol (Shift included).
  if (event.key === '?') return { kind: 'sheet' }
  if (event.key === '/') return { kind: 'search' }
  return null
}

/** A plain symbol key belongs to a text field, select or contenteditable that has the focus. */
const isPlainKey = (event: KeyboardEvent): boolean => event.key === '?' || event.key === '/'

const NOT_TEXT_INPUTS = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'])

function isTextEntry(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false
  const el = target as HTMLElement
  const tag = el.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag === 'INPUT') return !NOT_TEXT_INPUTS.has((el.getAttribute('type') ?? 'text').toLowerCase())
  return el.isContentEditable === true || el.closest('[contenteditable=""], [contenteditable="true"]') !== null
}

/**
 * The layer rule: with no layer or the model detail page on top every shortcut acts, except the
 * page search under model detail; under a dialog, menu, popover or autocomplete none acts.
 */
function allowedUnderTopLayer(action: ShortcutAction): boolean {
  const kind = topLayerKind()
  if (kind === null) return true
  if (kind === 'modelDetail') return action.kind !== 'search'
  return false
}

/**
 * The window-level handler (bubble phase, so a field, a card or a layer that took the key first wins). Returns the
 * function that removes it.
 */
export function installShortcuts(target: Window, handlers: ShortcutHandlers): () => void {
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing) return
    const action = shortcutOf(event)
    if (!action) return
    if (isPlainKey(event) && isTextEntry(event.target)) return
    if (!allowedUnderTopLayer(action)) return
    if (handlers.blocked?.()) return
    event.preventDefault()
    // A held key does not run the action again (the first press did).
    if (event.repeat) return
    switch (action.kind) {
      case 'sheet':
        handlers.openSheet()
        break
      case 'search':
        handlers.focusSearch()
        break
      case 'tab':
        handlers.openTab(action.index)
        break
      case 'settings':
        handlers.openSettings()
        break
    }
  }
  target.addEventListener('keydown', onKeyDown)
  return () => target.removeEventListener('keydown', onKeyDown)
}

/**
 * Runs a tab request the way a click on a tab button does: the press first takes the focus from the field
 * (its blur commits an inline edit still waiting to be committed, e.g. a typed Tag Folders rule name), and the click
 * comes in a later task, after that commit rendered, so the unsaved-changes guard sees it.
 */
export function likeTabClick(root: Document, go: () => void): void {
  const el = root.activeElement as HTMLElement | null
  const win = root.defaultView
  if (!el || el === root.body || typeof el.blur !== 'function' || !win) {
    go()
    return
  }
  el.blur()
  win.setTimeout(go, 0)
}

/**
 * The search field of each page, by the classes the pages already write (no new class or attribute): the list
 * pages' PageToolbar field, Tag Folders, Activity, Settings. Help has none.
 */
const PAGE_SEARCH_SELECTOR = [
  'input.browse-results-search',
  '.tag-library-search input',
  'input.activity-search-input',
  'input.settings-filter-input'
].join(', ')

const HIDDEN_PANEL = '[inert], [aria-hidden="true"], .tab-panel-under-overlay, .tab-keepalive-offscreen'

/** Focuses (and selects the text of) the shown page's search field; false when the page has none. */
export function focusPageSearch(root: Document): boolean {
  const fields = Array.from(root.querySelectorAll<HTMLInputElement>(PAGE_SEARCH_SELECTOR))
  const field = fields.find(
    (el) => !el.disabled && !el.closest(HIDDEN_PANEL) && el.getClientRects().length > 0
  )
  if (!field) return false
  field.focus()
  if (root.activeElement !== field) return false
  if (typeof field.select === 'function') field.select()
  return true
}
