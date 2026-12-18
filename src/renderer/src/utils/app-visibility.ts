// Main reports a hidden or minimized window (`window:visibility`); html.app-hidden pauses every
// animation (components.css), and cosmetic tick timers skip their re-render while it is set.

const HIDDEN_CLASS = 'app-hidden'

interface ClassRoot {
  classList: { toggle(token: string, force?: boolean): unknown; contains(token: string): boolean }
}

export function applyAppHidden(root: ClassRoot | null | undefined, hidden: boolean): void {
  root?.classList.toggle(HIDDEN_CLASS, hidden)
}

/** True while main reports the window hidden or minimized. */
export function isAppHidden(): boolean {
  return typeof document !== 'undefined' && document.documentElement?.classList.contains(HIDDEN_CLASS) === true
}
