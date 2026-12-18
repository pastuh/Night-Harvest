import { app } from 'electron'
import { isolatedProfileDir } from './profile-dir'

const HIDDEN_ARG = '--hidden'
const LOGIN_ITEM_NAME = 'Night Harvest'
/** The Windows Run entry of the name before the rename; removed so the app does not start twice at login. */
const LEGACY_LOGIN_ITEM_NAME = 'Civitai Night Harvest'

/**
 * True when the app should open to tray only (Windows login / --hidden). Electron 44 removed the macOS-12-only
 * `openAsHidden` (never set on Windows, where the login item passes --hidden), so only the argument decides.
 */
export function shouldStartHidden(): boolean {
  return process.argv.includes(HIDDEN_ARG)
}

export function applyLaunchAtLogin(enabled: boolean): void {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return
  // The login item is shared with the real profile; a fixture run must not add or remove it.
  if (isolatedProfileDir()) return

  const set = (openAtLogin: boolean, name: string, args: string[]): void => {
    try {
      app.setLoginItemSettings({ openAtLogin, name, args })
    } catch (err) {
      console.warn('setLoginItemSettings failed:', err)
    }
  }
  if (process.platform === 'win32') set(false, LEGACY_LOGIN_ITEM_NAME, [])
  // Started as `electron.exe <app folder>` (npm run app), the login entry must name the folder too, or
  // Windows starts bare Electron. Electron quotes each argument itself.
  const appArgs = process.defaultApp ? [app.getAppPath()] : []
  set(enabled, LOGIN_ITEM_NAME, enabled && process.platform === 'win32' ? [...appArgs, HIDDEN_ARG] : [])
}
