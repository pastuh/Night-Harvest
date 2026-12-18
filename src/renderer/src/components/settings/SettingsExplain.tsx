// A Settings explanation is hidden behind a small "?" next to its label (row) or title
// (section). A click shows it below in its own colour, a second click hides it. A Settings search that matches a row
// only by its explanation shows it expanded (`forced`) until the user toggles it. Warnings, results and status lines
// are not explanations and stay outside these components.
import { createContext, useContext, type ReactNode } from 'react'
import { useI18n } from '../../i18n/context'

interface ExplainState {
  /** The user's own choice per scope id; none = follow `forced`. */
  chosen: ReadonlyMap<string, boolean>
  setChosen: (id: string, open: boolean) => void
}

interface ExplainScope {
  id: string
  /** The row label or the section title (the toggle's accessible label names it). */
  label: string
  forced: boolean
}

export const SettingsExplainState = createContext<ExplainState>({ chosen: new Map(), setChosen: () => {} })
export const SettingsExplainScope = createContext<ExplainScope | null>(null)

const noteId = (id: string): string => `settings-explain-${id.replace(/[^A-Za-z0-9_-]/g, '-')}`

function useExplain(): { scope: ExplainScope; open: boolean; setOpen: (open: boolean) => void } | null {
  const scope = useContext(SettingsExplainScope)
  const state = useContext(SettingsExplainState)
  if (!scope) return null
  const open = state.chosen.get(scope.id) ?? scope.forced
  return { scope, open, setOpen: (next) => state.setChosen(scope.id, next) }
}

/** The "?" button; a native button, so Enter and Space toggle it. */
export function ExplainToggle() {
  const { t } = useI18n()
  const explain = useExplain()
  if (!explain) return null
  return (
    <button
      type="button"
      className="settings-explain-toggle"
      aria-expanded={explain.open}
      aria-controls={noteId(explain.scope.id)}
      aria-label={t('settings.explain.toggle', { label: explain.scope.label })}
      title={t('settings.explain.toggle', { label: explain.scope.label })}
      onClick={() => explain.setOpen(!explain.open)}
    >
      ?
    </button>
  )
}

/** The explanation; always mounted (aria-controls target), `hidden` while folded. */
export function ExplainNote({ children, section = false }: { children: ReactNode; section?: boolean }) {
  const explain = useExplain()
  const className = section ? 'settings-section-note settings-explain' : 'settings-field-note settings-explain'
  if (!explain) return <p className={className}>{children}</p>
  return (
    <div id={noteId(explain.scope.id)} className={className} hidden={!explain.open}>
      {children}
    </div>
  )
}

/** A label with its "?" on one line. */
export function ExplainLabel({ children }: { children: ReactNode }) {
  return (
    <div className="settings-label-line">
      {children}
      <ExplainToggle />
    </div>
  )
}
