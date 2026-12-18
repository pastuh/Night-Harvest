// The app-window IPC handlers of initIpc; module state through ctx.
import { ipcMain } from 'electron'
import { desktopNotices } from '../desktop-notices'
import { getAppIconDataUrl } from '../tray-icon'
import { isWindowHidden } from '../window-visibility'
import type { IpcContext } from './context'

export function registerAppWindowIpc(ctx: IpcContext): void {
  ipcMain.handle('app:rendererReady', async () => {
    await ctx.onRendererReady()
  })

  ipcMain.handle('app:startSession', async () => {
    await ctx.ensureSchedulerStarted()
  })

  // The renderer loaded its boot lists (Library, Updates); Harvest and the startup scan may start.
  ipcMain.handle('app:bootListsLoaded', () => {
    ctx.scheduler.markBootListsLoaded()
  })

  ipcMain.handle('app:iconDataUrl', () => getAppIconDataUrl(32))

  // The header × hides to the tray: a user close for the one-time tray hint.
  ipcMain.handle('window:hide', () => {
    if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) {
      ctx.mainWindow.hide()
      desktopNotices.userHidWindow()
    }
  })

  ipcMain.handle('window:toggleFullscreen', () => {
    if (!ctx.mainWindow || ctx.mainWindow.isDestroyed()) return false
    ctx.mainWindow.setFullScreen(!ctx.mainWindow.isFullScreen())
    return ctx.mainWindow.isFullScreen()
  })

  ipcMain.handle('window:isFullScreen', () => {
    if (!ctx.mainWindow || ctx.mainWindow.isDestroyed()) return false
    return ctx.mainWindow.isFullScreen()
  })

  // The page pulls the hidden / minimized state when it subscribes to window:visibility.
  ipcMain.handle('window:isHidden', () => {
    if (!ctx.mainWindow || ctx.mainWindow.isDestroyed()) return false
    return isWindowHidden(ctx.mainWindow)
  })
}
