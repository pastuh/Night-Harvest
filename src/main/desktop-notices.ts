// The tray hint and the desktop notices, shown as Windows tray balloons
// (`tray.displayBalloon`, no AppUserModelID needed). Shown only while the
// window is hidden or minimized and `desktopNotifications` is on (absent = on):
// - the hint, once per profile, when the user hides the window to the tray (header × or a window close; never on a
//   `--hidden` start); main then writes `trayHintShown: true`;
// - one summary when the download queue has stayed idle for IDLE_SETTLE_MS after >= 1 download finished in the hidden
//   period (counts at that time);
// - one notice per self-pause cause (full disk, output folder unavailable) per hidden period; a user Pause is silent.
// Electron-free: the tray, the window, the settings and the queue come in through small interfaces. The app's
// instance is `desktopNotices`, configured by ipc-handlers.ts.
import { formatMainText, mainTexts, type MainTexts } from '../shared/main-texts'

/** Why the queue paused itself (download-queue.ts); a pause without a cause is the user's or a setting's. */
export type QueuePauseCause = 'diskFull' | 'outputMissing'

/** What the notices read from the queue (memory only; `downloaded` / `failed` count this app session). */
export interface NoticeQueueView {
  paused: boolean
  pauseCause: QueuePauseCause | null
  /** A row is queued or downloading. */
  busy: boolean
  downloaded: number
  failed: number
}

type NoticeKind = 'idleSummary' | QueuePauseCause

interface NoticeContext {
  enabled: boolean
  hidden: boolean
  /** The queue counters when the hidden period began; null = no hidden period. */
  since: { downloaded: number; failed: number } | null
  /** Notices already shown in this hidden period. */
  shown: ReadonlySet<NoticeKind>
}

interface Notice {
  kind: NoticeKind
  /** Since the hidden period began. */
  downloaded: number
  failed: number
}

/** The policy (pure): the notice the change from `prev` to `next` asks for, or null. */
export function notificationFor(prev: NoticeQueueView, next: NoticeQueueView, ctx: NoticeContext): Notice | null {
  if (!ctx.enabled || !ctx.hidden || !ctx.since) return null
  const downloaded = Math.max(0, next.downloaded - ctx.since.downloaded)
  const failed = Math.max(0, next.failed - ctx.since.failed)
  const cause = next.paused ? next.pauseCause : null
  if (cause && !(prev.paused && prev.pauseCause === cause) && !ctx.shown.has(cause)) return { kind: cause, downloaded, failed }
  if (!next.busy && downloaded >= 1 && !ctx.shown.has('idleSummary')) return { kind: 'idleSummary', downloaded, failed }
  return null
}

interface NoticeSettings {
  locale?: unknown
  desktopNotifications?: boolean
  trayHintShown?: boolean
}

/** The hint is due while notifications are on (absent = on) and it was never shown on this profile. */
export function trayHintDue(settings: NoticeSettings): boolean {
  return settings.desktopNotifications !== false && settings.trayHintShown !== true
}

interface BalloonOptions {
  title: string
  content: string
  iconType: 'info' | 'warning'
  noSound: boolean
  respectQuietTime: boolean
}

interface NoticeTray {
  displayBalloon(options: BalloonOptions): void
}

type WindowEvent = 'show' | 'hide' | 'minimize' | 'restore'

interface NoticeWindow {
  isVisible(): boolean
  isMinimized(): boolean
  isDestroyed(): boolean
  on(event: WindowEvent, listener: () => void): unknown
}

interface DesktopNoticesDeps {
  settings(): NoticeSettings
  /** Main writes `trayHintShown: true` (writer: 'main'). */
  markTrayHintShown(): void
  queueView(): NoticeQueueView | null
  log(line: string): void
  /** Timers of the idle settle (tests pass fakes). Default setTimeout / clearTimeout, unref'd. */
  setTimer?(fn: () => void, ms: number): unknown
  clearTimer?(id: unknown): void
}

/**
 * A night harvest goes idle between auto-queue batches and retries, so the summary waits until the queue
 * has stayed idle this long (any busy sample, a shown window or a detached tray cancels it).
 */
export const IDLE_SETTLE_MS = 10 * 60_000

function balloonFor(notice: Notice, text: MainTexts): Pick<BalloonOptions, 'title' | 'content' | 'iconType'> {
  if (notice.kind === 'diskFull') return { title: text.diskFullTitle, content: text.diskFullBody, iconType: 'warning' }
  if (notice.kind === 'outputMissing') return { title: text.outputMissingTitle, content: text.outputMissingBody, iconType: 'warning' }
  return {
    title: text.idleTitle,
    content: formatMainText(text.idleBody, { downloaded: notice.downloaded, failed: notice.failed }),
    iconType: 'info'
  }
}

/** One instance per app (`desktopNotices` below); tests make their own with fakes. Unconfigured = every call a no-op. */
export function createDesktopNotices(initial?: DesktopNoticesDeps) {
  let deps: DesktopNoticesDeps | null = initial ?? null
  let tray: NoticeTray | null = null
  let hidden = false
  let since: NoticeContext['since'] = null
  let shown = new Set<NoticeKind>()
  let prev: NoticeQueueView | null = null
  let applyTrayTexts: ((text: MainTexts) => void) | null = null
  let trayTextsFor: MainTexts | null = null
  let idleTimer: unknown = null

  /**
   * Silent balloons (night runs). Notices respect Windows quiet time; the one-time hint does not (a
   * suppressed hint would still be marked shown). False when nothing could be shown.
   */
  function show(balloon: Pick<BalloonOptions, 'title' | 'content' | 'iconType'>, respectQuietTime: boolean): boolean {
    if (!tray || !deps) return false
    try {
      tray.displayBalloon({ ...balloon, noSound: true, respectQuietTime })
      return true
    } catch (error) {
      deps.log(`[notices] The tray balloon could not be shown (${error instanceof Error ? error.name : 'error'})`)
      return false
    }
  }

  function cancelIdle(): void {
    if (idleTimer === null) return
    if (deps?.clearTimer) deps.clearTimer(idleTimer)
    else clearTimeout(idleTimer as ReturnType<typeof setTimeout>)
    idleTimer = null
  }

  function startIdle(): void {
    if (idleTimer !== null || !deps) return
    const fire = (): void => {
      idleTimer = null
      evaluate(true)
    }
    if (deps.setTimer) idleTimer = deps.setTimer(fire, IDLE_SETTLE_MS)
    else {
      const timer = setTimeout(fire, IDLE_SETTLE_MS)
      timer.unref?.()
      idleTimer = timer
    }
  }

  /** `settled`: the idle settle time has passed; only then may an idle summary show. */
  function evaluate(settled: boolean): void {
    if (!deps) return
    const next = deps.queueView()
    if (!next) return
    const before = prev ?? next
    prev = next
    if (next.busy) cancelIdle()
    const settings = deps.settings()
    const notice = notificationFor(before, next, { enabled: settings.desktopNotifications !== false, hidden, since, shown })
    if (!notice) return
    if (notice.kind === 'idleSummary' && !settled) {
      startIdle()
      return
    }
    shown.add(notice.kind)
    show(balloonFor(notice, mainTexts(settings.locale)), true)
  }

  function setHidden(next: boolean): void {
    if (next === hidden) return
    cancelIdle()
    hidden = next
    const view = deps?.queueView() ?? null
    prev = view
    shown = new Set()
    since = next && view ? { downloaded: view.downloaded, failed: view.failed } : null
  }

  function syncTrayTexts(): void {
    if (!deps || !applyTrayTexts) return
    const text = mainTexts(deps.settings().locale)
    if (text === trayTextsFor) return
    trayTextsFor = text
    applyTrayTexts(text)
  }

  return {
    configure(next: DesktopNoticesDeps): void {
      deps = next
    },
    attachTray(next: NoticeTray | null): void {
      if (!next) cancelIdle()
      tray = next
    },
    /** Hidden periods follow the window: hidden or minimized; a window that starts hidden starts one. */
    watchWindow(win: NoticeWindow): void {
      const sync = (): void => {
        if (!win.isDestroyed()) setHidden(!win.isVisible() || win.isMinimized())
      }
      for (const event of ['show', 'hide', 'minimize', 'restore'] as const) win.on(event, sync)
      sync()
    },
    /** The user hid the window to the tray (header × or a window close): the one-time hint. */
    userHidWindow(): void {
      if (!deps) return
      const settings = deps.settings()
      if (!trayHintDue(settings)) return
      const text = mainTexts(settings.locale)
      if (show({ title: text.trayHintTitle, content: text.trayHintBody, iconType: 'info' }, false)) deps.markTrayHintShown()
    },
    /** The queue changed (download-queue.ts `onNoticeState`): a self-pause shows now, an idle summary after the settle time. */
    queueChanged(): void {
      evaluate(false)
    },
    /** The tray menu and tooltip builder; called now and whenever the locale changes (syncTrayTexts). */
    onTrayTexts(apply: ((text: MainTexts) => void) | null): void {
      applyTrayTexts = apply
      trayTextsFor = null
      syncTrayTexts()
    },
    syncTrayTexts,
    /** Tests. */
    snapshot(): { hidden: boolean; since: NoticeContext['since']; shown: NoticeKind[]; idleWaiting: boolean } {
      return { hidden, since, shown: [...shown], idleWaiting: idleTimer !== null }
    }
  }
}

export const desktopNotices = createDesktopNotices()
