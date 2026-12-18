// Ask the renderer to save pending Settings edits when the window hides
// (closed to the tray or `window:hide`) or minimizes. With `backgroundThrottling: false` the page's
// `visibilitychange` may never fire on hide, so main sends the request itself. The quit handshake
// is in quit-coordinator.ts.
import type { BrowserWindow } from 'electron'

export const SETTINGS_FLUSH_REQUEST_CHANNEL = 'settings:flushRequest'

export function installSettingsFlushRequest(win: BrowserWindow): void {
  const request = () => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return
    win.webContents.send(SETTINGS_FLUSH_REQUEST_CHANNEL)
  }
  win.on('hide', request)
  win.on('minimize', request)
}
