import type { ErrorReport } from '../shared/error-report'
import { capText } from '../shared/error-report'
import { MAIN_DIALOG_TEXTS, type MainDialogTexts } from '../shared/main-dialog-texts'
import { formatMainText } from '../shared/main-texts'

// After an unknown main-process error the downloader may be in an unknown state, so the user is
// told and offered a restart instead of the error vanishing into the activity list. The native dialog
// and the clipboard are injected; this file has no Electron imports so it runs in plain Node tests.

const buttonsOf = (t: MainDialogTexts): string[] => [t.mainErrorCopy, t.mainErrorOpenLog, t.mainErrorRestart, t.mainErrorKeepRunning]
/** The en button labels, in button order (shown in the UI language through `texts`). */
export const MAIN_ERROR_BUTTONS: readonly string[] = Object.freeze(buttonsOf(MAIN_DIALOG_TEXTS.en))
const COPY = 0
const OPEN_LOG = 1
const RESTART = 2
const KEEP_RUNNING = 3

/** After "Keep running", further errors are only logged for this long. */
const MAIN_ERROR_QUIET_MS = 10 * 60_000
const ERRORS_KEPT = 10
const MESSAGE_SHOWN_CHARS = 600

interface MainErrorDialogView {
  message: string
  detail: string
  buttons: string[]
  defaultId: number
  cancelId: number
}

interface MainErrorDialogDeps {
  /** Shows the dialog and resolves with the index of the pressed button. */
  show: (view: MainErrorDialogView) => Promise<number>
  copyDiagnostics: (errors: ErrorReport[]) => void | Promise<void>
  openLogFolder: () => unknown
  restart: () => void
  /** Applied to the dialog text, so a screenshot of it does not show the API key or link tokens. */
  redact?: (text: string) => string
  /** The dialog texts of the UI language, read each time the dialog is drawn (en when not given). */
  texts?: () => MainDialogTexts
  now?: () => number
  quietMs?: number
}

interface MainErrorDialog {
  report(error: ErrorReport): void
  /** Dialogs can be shown from now on (call after app 'ready'). */
  setReady(): void
  isOpen(): boolean
  /** Resolves when no dialog is open (tests). */
  whenIdle(): Promise<void>
}

export function createMainErrorDialog(deps: MainErrorDialogDeps): MainErrorDialog {
  const now = deps.now ?? (() => Date.now())
  const quietMs = deps.quietMs ?? MAIN_ERROR_QUIET_MS
  const texts = (): MainDialogTexts => {
    try {
      return deps.texts?.() ?? MAIN_DIALOG_TEXTS.en
    } catch {
      return MAIN_DIALOG_TEXTS.en
    }
  }
  let ready = false
  let running: Promise<void> | null = null
  let quietUntil = -Infinity
  let errors: ErrorReport[] = []
  let total = 0

  const view = (note: string | null): MainErrorDialogView => {
    const t = texts()
    const latest = errors[errors.length - 1]
    // Redact before the cut, so a key at the limit is not shown in part.
    const message = capText(latest.message, MESSAGE_SHOWN_CHARS, deps.redact, ' …')
    const lines = [
      `${latest.kind}: ${message}`,
      ...(total > 1 ? [formatMainText(t.mainErrorMore, { count: total - 1 })] : []),
      '',
      t.mainErrorState,
      t.mainErrorCopyHint,
      ...(note ? ['', note] : [])
    ]
    const detail = lines.join('\n')
    let shown = detail
    try {
      shown = deps.redact ? deps.redact(detail) : detail
    } catch {
      /* show the unredacted text rather than nothing */
    }
    return {
      message: t.mainErrorMessage,
      detail: shown,
      buttons: buttonsOf(t),
      defaultId: RESTART,
      cancelId: KEEP_RUNNING
    }
  }

  const loop = async (): Promise<void> => {
    let note: string | null = null
    for (;;) {
      let choice: number
      try {
        choice = await deps.show(view(note))
      } catch {
        choice = KEEP_RUNNING
      }
      if (choice === COPY) {
        try {
          await deps.copyDiagnostics([...errors])
          note = texts().mainErrorCopied
        } catch (error) {
          note = formatMainText(texts().mainErrorCopyFailed, { error: error instanceof Error ? error.message : String(error) })
        }
        continue
      }
      if (choice === OPEN_LOG) {
        try {
          await deps.openLogFolder()
          note = null
        } catch (error) {
          note = formatMainText(texts().mainErrorLogFailed, { error: error instanceof Error ? error.message : String(error) })
        }
        continue
      }
      if (choice === RESTART) {
        try { deps.restart() } catch { /* the app is quitting anyway */ }
        return
      }
      quietUntil = now() + quietMs
      return
    }
  }

  const maybeShow = (): void => {
    if (!ready || running || errors.length === 0 || now() < quietUntil) return
    running = loop().finally(() => {
      running = null
      errors = []
      total = 0
    })
  }

  return {
    report(error) {
      if (!running && now() < quietUntil) return
      errors.push(error)
      if (errors.length > ERRORS_KEPT) errors.shift()
      total++
      maybeShow()
    },
    setReady() {
      ready = true
      maybeShow()
    },
    isOpen: () => running !== null,
    whenIdle: async () => {
      while (running) await running
    }
  }
}
