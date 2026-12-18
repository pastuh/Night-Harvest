import { app } from 'electron'
import { cpSync, existsSync, mkdirSync, readdirSync } from 'fs'
import { join } from 'path'
import { isolatedProfileDir } from './profile-dir'
import { createStartupBackup } from './data-backup'
import { fileLog, installFileLog } from './file-log'
import { repairSettingsFile, type SettingsRepairResult } from './settings-recovery'

const USER_DATA_DIR = 'civitai-night-harvest'
/** One-time migration source if you used the app before the rename. */
const LEGACY_USER_DATA_DIR = 'civitai-swarm-downloader'

function copyMissingEntries(srcDir: string, destDir: string): void {
  mkdirSync(destDir, { recursive: true })
  for (const name of readdirSync(srcDir)) {
    const from = join(srcDir, name)
    const to = join(destDir, name)
    if (!existsSync(to)) {
      cpSync(from, to, { recursive: true })
    }
  }
}

/** Must run before any module reads app.getPath('userData') (inventory, electron-store). */
function initUserDataPath(): void {
  const isolated = isolatedProfileDir()
  if (isolated) {
    // Fixture/test run: never read, migrate or write the real profile.
    mkdirSync(isolated, { recursive: true })
    app.setPath('userData', isolated)
    console.warn(`[profile] Isolated profile: ${isolated}`)
    return
  }

  const appData = app.getPath('appData')
  const userDataPath = join(appData, USER_DATA_DIR)
  const legacyPath = join(appData, LEGACY_USER_DATA_DIR)

  if (existsSync(legacyPath)) {
    copyMissingEntries(legacyPath, userDataPath)
  }

  app.setPath('userData', userDataPath)
}

/** A failed copy is logged and never blocks startup. */
function backupUserDataAtStartup(): void {
  try {
    const result = createStartupBackup({ userDataDir: app.getPath('userData') })
    if (result.status === 'created') console.warn(`[backup] Startup copy: ${result.dir}`)
  } catch (error) {
    console.error('[backup] Startup copy failed:', error)
  }
}

initUserDataPath()

/**
 * Taken here, after the userData path is final (the lock is tied to it) and before the backup: a second
 * instance must not copy files the running instance has open. index.ts reads this instead of asking again.
 */
export const gotSingleInstanceLock = app.requestSingleInstanceLock()
// Only the lock owner writes the log, so a second instance never rotates the running one's file.
if (gotSingleInstanceLock) {
  installFileLog({ dir: join(app.getPath('userData'), 'logs') })
  fileLog('info', 'app', `Started ${app.getName()} ${app.getVersion()} (Electron ${process.versions.electron}, ${process.platform} ${process.arch})`)
}

/** Before electron-store reads it and before the startup copy, so a damaged file is never copied. */
function repairSettingsAtStartup(): SettingsRepairResult {
  try {
    return repairSettingsFile({ userDataDir: app.getPath('userData'), log: (message) => console.warn(message) })
  } catch (error) {
    console.error('[settings] Settings check failed:', error)
    return { outcome: 'unreadable', error: error instanceof Error ? error.message : String(error) }
  }
}

export const settingsRepair: SettingsRepairResult = gotSingleInstanceLock
  ? repairSettingsAtStartup()
  : { outcome: 'ok' }
if (gotSingleInstanceLock) backupUserDataAtStartup()
