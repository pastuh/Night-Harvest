// The shell-diagnostics IPC handlers of initIpc; module state through ctx.
import { ipcMain, shell } from 'electron'
import { copyDiagnosticsWith, currentAppInfo, logRendererError, openLogFolderPath, redactReportText } from '../diagnostics-electron'
import { sanitizeErrorReport } from '../../shared/error-report'
import { isCivitaiHttpsUrl } from '../navigation-policy'
import * as inventory from '../inventory'
import { getShowInFolderFolders } from '../media-cache-path'
import { showInFolderWith } from '../show-in-folder-policy'
import type { IpcContext } from './context'

export function registerShellDiagnosticsIpc(ctx: IpcContext): void {
  // Only a library root, a path inside one, or a library record's modelPath is shown.
  ipcMain.handle('shell:showInFolder', (_e, filePath: unknown) => {
    showInFolderWith(filePath, {
      scope: () => ({
        ...getShowInFolderFolders(),
        recordPaths: () => inventory.getAllVersions().map((record) => record.modelPath)
      }),
      show: (path) => shell.showItemInFolder(path),
      warn: (line) => console.warn(line)
    })
  })

  ipcMain.handle('diagnostics:openLogFolder', () => openLogFolderPath())

  ipcMain.handle('diagnostics:appInfo', () => currentAppInfo())

  ipcMain.handle('diagnostics:copy', (_e, current?: unknown) =>
    copyDiagnosticsWith(current === undefined ? null : sanitizeErrorReport(current, 'renderer', redactReportText)))

  ipcMain.handle('diagnostics:reportError', (_e, report: unknown) => {
    logRendererError(report)
  })

  ipcMain.handle('shell:openExternal', (_e, url: string) => {
    if (typeof url !== 'string' || !isCivitaiHttpsUrl(url)) {
      throw new Error('Only Civitai model page URLs are allowed')
    }
    void shell.openExternal(url)
  })
}
