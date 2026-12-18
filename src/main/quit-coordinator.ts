// The quit handshake. On the first `before-quit` the quit is prevented and
// the renderer is asked once (1500 ms): it flushes pending Settings edits (the save queue) and returns its dirty
// editors. Only with a dirty editor a dialog offers Go back (default) / Quit without saving; Go back changes nothing
// (the tray stays, `isQuitting` stays false, so a later window close still hides to the tray). The final pass
// destroys the tray, sets `isQuitting`, quits again, and runs the queue persist flush and keep-awake dispose once.
// The automatic part has a 3 s cap; an open dialog waits for the user. Bypass (quit at once, Settings flush best
// effort): no single-instance lock, relaunch, no window, renderer gone. `app.exit()` and a Windows session end
// emit no `before-quit`: drafts are not guarded there (Help says so). No electron import: tested with fakes.
import {
  QUIT_REPLY_CHANNEL,
  QUIT_REQUEST_CHANNEL,
  type QuitDialogText,
  type QuitRendererReply
} from '../shared/quit-handshake'
import { MAIN_DIALOG_TEXTS, type MainDialogTexts } from '../shared/main-dialog-texts'

export { QUIT_REPLY_CHANNEL, QUIT_REQUEST_CHANNEL }

export const QUIT_RENDERER_TIMEOUT_MS = 1500
export const QUIT_HANDSHAKE_CAP_MS = 3000

type QuitBypassReason = 'noLock' | 'relaunch'
type QuitRendererState = 'ready' | 'noWindow' | 'gone'
type QuitPhase = 'idle' | 'asking' | 'dialog' | 'final'

/** The fallback quit dialog text in one UI language (main-dialog-texts.ts). */
export function quitDialogTextFrom(texts: MainDialogTexts): QuitDialogText {
  return {
    title: texts.quitTitle,
    message: texts.quitMessage,
    detail: texts.quitDetail,
    goBack: texts.quitGoBack,
    quitWithoutSaving: texts.quitWithoutSaving
  }
}

export const DEFAULT_QUIT_DIALOG_TEXT: QuitDialogText = Object.freeze(quitDialogTextFrom(MAIN_DIALOG_TEXTS.en))

const MAX_TEXT = 1000
const MAX_EDITORS = 10

function boundedText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text ? text.slice(0, MAX_TEXT) : null
}

/** Dialog text from the renderer (its locale); allback (English by default) for any missing or invalid string. */
export function quitDialogText(
  raw: Partial<QuitDialogText> | null | undefined,
  fallback: QuitDialogText = DEFAULT_QUIT_DIALOG_TEXT
): QuitDialogText {
  const out = { ...fallback }
  if (!raw || typeof raw !== 'object') return out
  for (const key of Object.keys(out) as Array<keyof QuitDialogText>) {
    const text = boundedText(raw[key])
    if (text) out[key] = text
  }
  return out
}

/** Keeps only well-formed parts of a renderer reply; null when it is not a reply at all. */
function normalizeQuitReply(raw: unknown): QuitRendererReply | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as { dirty?: unknown; dialog?: unknown }
  const dirty: QuitRendererReply['dirty'] = []
  if (Array.isArray(value.dirty)) {
    for (const entry of value.dirty) {
      if (!entry || typeof entry !== 'object') continue
      const id = boundedText((entry as { id?: unknown }).id)
      const label = boundedText((entry as { label?: unknown }).label)
      if (id && label) dirty.push({ id, label })
      if (dirty.length >= MAX_EDITORS) break
    }
  }
  const dialog = value.dialog && typeof value.dialog === 'object' ? quitDialogText(value.dialog as Partial<QuitDialogText>) : undefined
  return dialog ? { dirty, dialog } : { dirty }
}

type TimerId = unknown

interface QuitCoordinatorDeps {
  rendererState(): QuitRendererState
  /** Resolves null on timeout or when the renderer cannot answer. */
  askRenderer(timeoutMs: number): Promise<QuitRendererReply | null>
  showDialog(text: QuitDialogText): Promise<'goBack' | 'quit'>
  /** Best effort on a bypass with a live renderer (`settings:flushRequest`). */
  requestSettingsFlush(): void
  destroyTray(): void
  setQuitting(): void
  flushQueue(): void
  disposeKeepAwake(): void
  quit(): void
  setTimer(fn: () => void, ms: number): TimerId
  clearTimer(id: TimerId): void
  log?(message: string): void
  /** The fallback dialog text in the UI language when the renderer sent none (English when not given). */
  fallbackText?(): QuitDialogText
}

interface QuitCoordinator {
  /** The next `before-quit` quits at once (no single-instance lock, relaunch). */
  bypass(reason: QuitBypassReason): void
  onBeforeQuit(event: { preventDefault(): void }): void
  phase(): QuitPhase
}

export function createQuitCoordinator(deps: QuitCoordinatorDeps): QuitCoordinator {
  let phase: QuitPhase = 'idle'
  let bypassReason: QuitBypassReason | null = null
  let finalWorkDone = false
  let cap: TimerId | null = null
  let handshake = 0
  const log = (message: string) => deps.log?.(`[quit] ${message}`)

  const stopCap = () => {
    if (cap === null) return
    deps.clearTimer(cap)
    cap = null
  }

  /** Once per process: the work that used to run on every `before-quit`. */
  const finalWork = () => {
    if (finalWorkDone) return
    finalWorkDone = true
    deps.flushQueue()
    deps.disposeKeepAwake()
  }

  const enterFinal = () => {
    stopCap()
    phase = 'final'
    deps.destroyTray()
    deps.setQuitting()
  }

  const proceed = () => {
    if (phase === 'final') return
    enterFinal()
    deps.quit()
  }

  const onReply = (id: number, reply: QuitRendererReply | null) => {
    if (id !== handshake || phase !== 'asking') return
    if (!reply || !reply.dirty.length) {
      proceed()
      return
    }
    // The user decides now; the cap covers only the automatic part.
    stopCap()
    phase = 'dialog'
    let fallback = DEFAULT_QUIT_DIALOG_TEXT
    try {
      fallback = deps.fallbackText?.() ?? DEFAULT_QUIT_DIALOG_TEXT
    } catch {
      /* English */
    }
    deps.showDialog(quitDialogText(reply.dialog, fallback)).then(
      (choice) => {
        if (id !== handshake || phase !== 'dialog') return
        if (choice === 'goBack') {
          phase = 'idle'
          log('Quit cancelled: unsaved changes (Go back)')
          return
        }
        log('Quit without saving')
        proceed()
      },
      (error: unknown) => {
        log(`Quit dialog failed (${error instanceof Error ? error.name : 'error'}); quitting`)
        if (id === handshake && phase === 'dialog') proceed()
      }
    )
  }

  return {
    bypass(reason) {
      bypassReason = reason
    },
    phase: () => phase,
    onBeforeQuit(event) {
      if (phase === 'final') {
        finalWork()
        return
      }
      if (phase === 'asking' || phase === 'dialog') {
        event.preventDefault()
        return
      }
      // No lock: the quit may run before `ready`, so no window is looked up at all.
      const renderer = bypassReason === 'noLock' ? 'noWindow' : deps.rendererState()
      if (bypassReason || renderer !== 'ready') {
        log(`Quit without the handshake (${bypassReason ?? renderer})`)
        if (renderer === 'ready') {
          try {
            deps.requestSettingsFlush()
          } catch {
            // Best effort only.
          }
        }
        enterFinal()
        finalWork()
        return
      }
      event.preventDefault()
      phase = 'asking'
      const id = ++handshake
      cap = deps.setTimer(() => {
        cap = null
        if (id !== handshake || phase !== 'asking') return
        log('Quit handshake cap reached')
        proceed()
      }, QUIT_HANDSHAKE_CAP_MS)
      let asked: Promise<QuitRendererReply | null>
      try {
        asked = deps.askRenderer(QUIT_RENDERER_TIMEOUT_MS)
      } catch {
        asked = Promise.resolve(null)
      }
      asked.then(
        (reply) => onReply(id, reply),
        () => onReply(id, null)
      )
    }
  }
}

interface IpcMainLike {
  on(channel: string, listener: (event: { sender: { id: number } }, ...args: unknown[]) => void): unknown
}

interface WebContentsLike {
  id: number
  isDestroyed(): boolean
  send(channel: string, ...args: unknown[]): void
}

/** Main side of the renderer query: one request id per call, reply matched by id and sender, timeout -> null. */
export function createRendererQuitQuery(options: {
  ipcMain: IpcMainLike
  getWebContents(): WebContentsLike | null
  setTimer(fn: () => void, ms: number): TimerId
  clearTimer(id: TimerId): void
}): (timeoutMs: number) => Promise<QuitRendererReply | null> {
  let nextId = 0
  const waiting = new Map<number, { senderId: number; resolve(reply: QuitRendererReply | null): void }>()
  options.ipcMain.on(QUIT_REPLY_CHANNEL, (event, requestId, raw) => {
    if (typeof requestId !== 'number') return
    const entry = waiting.get(requestId)
    if (!entry || event?.sender?.id !== entry.senderId) return
    entry.resolve(normalizeQuitReply(raw))
  })
  return (timeoutMs) =>
    new Promise((resolve) => {
      const wc = options.getWebContents()
      if (!wc || wc.isDestroyed()) {
        resolve(null)
        return
      }
      const id = ++nextId
      const finish = (reply: QuitRendererReply | null) => {
        if (!waiting.has(id)) return
        waiting.delete(id)
        options.clearTimer(timer)
        resolve(reply)
      }
      waiting.set(id, { senderId: wc.id, resolve: finish })
      const timer = options.setTimer(() => finish(null), timeoutMs)
      try {
        wc.send(QUIT_REQUEST_CHANNEL, id)
      } catch {
        finish(null)
      }
    })
}
