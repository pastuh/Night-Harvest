import { app, type BrowserWindow } from 'electron'
import { windowIconPath } from './tray-icon'

/**
 * The main window's own Windows taskbar identity. Without it the window is grouped under electron.exe's
 * implicit id, and Windows shows electron.exe's icon (or that of a Start Menu `Electron.lnk` / an Electron pin that
 * claims the same exe) instead of the window icon. Set on the window only, never as the process-wide id:
 * the tray balloons keep their channel. A pin made from the window starts Night Harvest, not bare Electron.
 */
const APP_USER_MODEL_ID = 'pastuh.NightHarvest'
const RELAUNCH_NAME = 'Night Harvest'

const quote = (arg: string): string => `"${arg}"`

export function applyTaskbarIdentity(win: BrowserWindow): void {
  if (process.platform !== 'win32') return
  const appIconPath = windowIconPath()
  // Started as `electron.exe <app folder>` (npm run app), the relaunch command needs the folder too (as the login item).
  const appArgs = process.defaultApp ? [app.getAppPath()] : []
  try {
    win.setAppDetails({
      appId: APP_USER_MODEL_ID,
      ...(appIconPath ? { appIconPath, appIconIndex: 0 } : {}),
      relaunchCommand: [process.execPath, ...appArgs].map(quote).join(' '),
      relaunchDisplayName: RELAUNCH_NAME
    })
  } catch (err) {
    console.warn('[window] taskbar identity could not be set:', err instanceof Error ? err.message : err)
  }
}
