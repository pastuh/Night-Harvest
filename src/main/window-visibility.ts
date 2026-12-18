// Tell the renderer when the window is hidden (closed to the tray, `window:hide`) or minimized, and
// when it is shown or restored, so the page pauses its animations (html.app-hidden). `backgroundThrottling: false`
// (downloads and the crawl rely on it) and the disabled occlusion check keep the page painting while hidden, and
// `visibilitychange` may never fire there. A focus loss alone is not hidden: the window is still on screen.
// The page also pulls the current state when it subscribes (`window:isHidden`), so a push sent before
// the App mounted (did-finish-load of a `--hidden` start) is not lost.
import type { BrowserWindow } from 'electron'

export const WINDOW_VISIBILITY_CHANNEL = 'window:visibility'
export const WINDOW_VISIBILITY_GET_CHANNEL = 'window:isHidden'

export function isWindowHidden(win: Pick<BrowserWindow, 'isVisible' | 'isMinimized'>): boolean {
  return !win.isVisible() || win.isMinimized()
}

export function installWindowVisibility(win: BrowserWindow): void {
  const send = () => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return
    win.webContents.send(WINDOW_VISIBILITY_CHANNEL, isWindowHidden(win))
  }
  for (const event of ['hide', 'show', 'minimize', 'restore'] as const) win.on(event as 'hide', send)
  // A `--hidden` start or a reload: the page learns the current state once it has loaded.
  win.webContents.on('did-finish-load', send)
}
