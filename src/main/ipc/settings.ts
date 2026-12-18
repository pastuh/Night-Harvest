// The settings IPC handlers of initIpc; module state through ctx.
import { app, dialog, ipcMain, type OpenDialogOptions } from 'electron'
import type {
  AppSettingsSave,
  TagFolderRule,
  WatchRule,
  TagDisplayNamesSaveResult
} from '../../shared/types'
import { sendToRenderer } from '../window-notify'
import {
  getSettings,
  getTagRules,
  getWatchRules,
  getTagDisplayNames,
  saveTagDisplayNamesResult,
  getViewPrefs,
  saveViewPrefs,
  toPublicSettings
} from '../settings-store'
import { getSettingsForced, installSettingsForcedSender } from '../settings-forced'
import { createSettingsTransfer } from '../settings-transfer'
import { createDialogFolders, withFolder } from '../dialog-folders'
import type { SettingsExportReply, SettingsImportApplyOptions, SettingsImportApplyResult, SettingsImportPreviewReply } from '../../shared/settings-transfer'
import type { IpcContext } from './context'
import { queueAction } from '../queue-action'

export function registerSettingsIpc(ctx: IpcContext): void {
  // Electron 43 opens dialogs in Downloads; the last folder is remembered here instead.
  const dialogFolders = createDialogFolders(() => app.getPath('userData'))
  ipcMain.handle('settings:get', () => toPublicSettings(getSettings()))

  ipcMain.handle('settings:save', queueAction(ctx, (_e, partial: AppSettingsSave) => ctx.settingsSave.saveSettings(partial)))
  // Remove asks in the renderer first; Test sends one /me request per click.
  ipcMain.handle('settings:removeApiKey', () => ctx.settingsSave.removeApiKey())
  ipcMain.handle('settings:testApiKey', () => ctx.settingsSave.testApiKey())

  // Export / import through main-owned dialogs; the renderer never sends a path.
  // The import writes through the handlers above (one settings save: broadcast and effects once). Tag Folders,
  // Browse rules and tag display names have no broadcast: the renderer reloads them after a successful apply.
  const settingsTransfer = createSettingsTransfer({
    saveSettings: (partial) => ctx.settingsSave.saveSettings(partial),
    saveTagRules: (rules) => ctx.settingsSave.saveTagRules(rules),
    saveWatchRules: (rules) => ctx.settingsSave.saveWatchRules(rules),
    appVersion: () => app.getVersion(),
    userDataDir: () => app.getPath('userData')
  })
  ipcMain.handle('settings:export', async (): Promise<SettingsExportReply> => {
    const d = new Date()
    const pad = (n: number): string => String(n).padStart(2, '0')
    const defaultName = `night-harvest-settings-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`
    const options = { defaultPath: withFolder(dialogFolders.defaultFolder('settingsFile'), defaultName), filters: [{ name: 'JSON', extensions: ['json'] }] }
    const result = ctx.mainWindow ? await dialog.showSaveDialog(ctx.mainWindow, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return { saved: false }
    dialogFolders.rememberFile('settingsFile', result.filePath)
    return settingsTransfer.exportTo(result.filePath)
  })
  ipcMain.handle('settings:importPreview', async (): Promise<SettingsImportPreviewReply> => {
    const options: OpenDialogOptions = { properties: ['openFile'], defaultPath: dialogFolders.defaultFolder('settingsFile'), filters: [{ name: 'JSON', extensions: ['json'] }] }
    const result = ctx.mainWindow ? await dialog.showOpenDialog(ctx.mainWindow, options) : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return { ok: false, error: 'cancelled' }
    dialogFolders.rememberFile('settingsFile', result.filePaths[0])
    return settingsTransfer.previewFile(result.filePaths[0])
  })
  ipcMain.handle('settings:importApply', (_e, options: SettingsImportApplyOptions): Promise<SettingsImportApplyResult> =>
    settingsTransfer.apply({
      token: typeof options?.token === 'string' ? options.token : '',
      skipFolders: options?.skipFolders === true
    })
  )

  ipcMain.handle('dialog:pickFolder', async () => {
    const result = await dialog.showOpenDialog(ctx.mainWindow!, {
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: dialogFolders.defaultFolder('folder')
    })
    if (result.canceled || !result.filePaths[0]) return null
    dialogFolders.rememberFolder('folder', result.filePaths[0])
    return result.filePaths[0]
  })

  ipcMain.handle('tagRules:get', () => getTagRules())
  ipcMain.handle('tagRules:save', (_e, rules: TagFolderRule[]) => ctx.settingsSave.saveTagRules(rules))

  // Forced-setting reasons, tag display names and view prefs. Not settings: no effect row,
  // no scheduler call, no settings broadcast.
  installSettingsForcedSender((notice) => sendToRenderer(() => ctx.mainWindow, 'settings:forced', notice))
  ipcMain.handle('settings:getForced', () => getSettingsForced())
  ipcMain.handle('tagDisplayNames:get', () => getTagDisplayNames())
  ipcMain.handle('tagDisplayNames:save', (_e, names: unknown): TagDisplayNamesSaveResult => {
    const saved = saveTagDisplayNamesResult(names)
    return { names: saved.names, warnings: saved.notSaved ? [{ code: saved.notSaved }] : [] }
  })
  ipcMain.handle('viewPrefs:get', () => getViewPrefs())
  ipcMain.handle('viewPrefs:save', (_e, prefs: unknown) => {
    saveViewPrefs(prefs)
  })

  ipcMain.handle('watchRules:get', () => getWatchRules())
  ipcMain.handle('watchRules:save', (_e, rules: WatchRule[]) => ctx.settingsSave.saveWatchRules(rules))
}
