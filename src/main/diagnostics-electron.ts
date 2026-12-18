import { app, clipboard, shell } from 'electron'
import { mkdirSync } from 'fs'
import { release } from 'os'
import { join } from 'path'
import type { AppInfo, ErrorReport } from '../shared/error-report'
import { buildDiagnosticsReport, createRecentErrors, createRendererErrorSink, readLogTail } from './diagnostics'
import { fileLog, logFilePath, logFolder, logSecrets, redactLogText } from './file-log'

// Electron side of the diagnostics (version, clipboard, log folder, renderer errors).

const recentErrors = createRecentErrors()

/** Log redaction with the current secrets, for report text before it is capped. */
export function redactReportText(text: string): string {
  return redactLogText(text, logSecrets())
}

export function currentAppInfo(): AppInfo {
  return {
    name: 'Night Harvest',
    version: app.getVersion(),
    electron: process.versions.electron ?? '',
    chrome: process.versions.chrome ?? '',
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    osRelease: release()
  }
}

export function rememberError(report: ErrorReport): void {
  recentErrors.add(report)
}

/** The recent errors of this session plus `current`, as redacted text. */
function diagnosticsReport(errors: readonly ErrorReport[] = recentErrors.list()): string {
  const file = logFilePath()
  return buildDiagnosticsReport({
    app: currentAppInfo(),
    now: new Date(),
    errors,
    logFile: file,
    logTail: file ? readLogTail(file) : '',
    secrets: logSecrets()
  })
}

/** Since Electron 44 the clipboard write is a Promise; a failed write rejects instead of reading as copied. */
export async function copyDiagnosticsToClipboard(errors?: readonly ErrorReport[]): Promise<void> {
  await clipboard.writeText(diagnosticsReport(errors))
}

/** "Copy diagnostics" from the renderer: the session's errors plus the one on screen, if any. */
export function copyDiagnosticsWith(current: ErrorReport | null): Promise<void> {
  return copyDiagnosticsToClipboard(recentErrors.with(current))
}

export async function openLogFolderPath(): Promise<void> {
  const dir = logFolder() ?? join(app.getPath('userData'), 'logs')
  mkdirSync(dir, { recursive: true })
  const error = await shell.openPath(dir)
  if (error) throw new Error(error)
}

export const logRendererError = createRendererErrorSink({
  write: (level, source, message) => fileLog(level, source, message),
  remember: rememberError,
  redact: redactReportText
})
