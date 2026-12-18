import { copyFileSync, existsSync, readFileSync, renameSync, rmSync } from 'fs'
import { basename, dirname, extname, join } from 'path'
import { SETTINGS_FILE, backupRootFor, listBackups } from './data-backup'
import { MAIN_DIALOG_TEXTS, type MainDialogTexts } from '../shared/main-dialog-texts'
import { formatMainText } from '../shared/main-texts'

// electron-store throws on a settings file that is not valid JSON, which
// stopped the app at startup. Runs from bootstrap-user-data.ts before the store is created. Plain fs only.

export type SettingsRepairResult =
  | { outcome: 'ok' }
  | { outcome: 'missing' }
  | { outcome: 'restored'; error: string; brokenCopy: string; restoredFrom: string }
  | { outcome: 'defaults'; error: string; brokenCopy: string | null }
  | { outcome: 'unreadable'; error: string }

interface SettingsRepairOptions {
  userDataDir: string
  backupRoot?: string
  now?: () => Date
  log?: (message: string) => void
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** null when the store can use the text; otherwise why it cannot. */
export function settingsTextProblem(text: string): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    // Never the parse message; the JavaScript engine quotes file text in it, which can hold part of the API key.
    return 'The settings file is not valid JSON.'
  }
  if (!isPlainObject(parsed)) return 'The settings file does not hold an object.'
  if ('settings' in parsed && !isPlainObject(parsed.settings)) return '"settings" is not an object.'
  for (const key of ['tagRules', 'watchRules']) {
    if (key in parsed && !Array.isArray(parsed[key])) return `"${key}" is not a list.`
  }
  return null
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** `<name>.json` → `<name>.broken-<time>.json` next to it. */
function brokenSettingsPath(file: string, date: Date): string {
  const ext = extname(file)
  const stamp = date.toISOString().replace(/[:.]/g, '-')
  return join(dirname(file), `${basename(file, ext)}.broken-${stamp}${ext}`)
}

function usableBackup(backupRoot: string, log?: (message: string) => void): { file: string; dir: string } | null {
  for (const snapshot of listBackups(backupRoot)) {
    if (!snapshot.files.includes(SETTINGS_FILE)) continue
    const file = join(snapshot.dir, SETTINGS_FILE)
    try {
      const problem = settingsTextProblem(readFileSync(file, 'utf8'))
      if (!problem) return { file, dir: snapshot.dir }
      log?.(`[settings] Backup ${snapshot.name} is not usable: ${problem}`)
    } catch (error) {
      log?.(`[settings] Backup ${snapshot.name} could not be read: ${errorText(error)}`)
    }
  }
  return null
}

/**
 * Leaves a usable settings file alone. A damaged one is renamed (never deleted), then the newest startup
 * backup that parses is put in its place; without one, electron-store starts from its defaults.
 */
export function repairSettingsFile(options: SettingsRepairOptions): SettingsRepairResult {
  const file = join(options.userDataDir, SETTINGS_FILE)
  const now = options.now ?? (() => new Date())
  const log = options.log
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { outcome: 'missing' }
    log?.(`[settings] Settings file could not be read: ${errorText(error)}`)
    return { outcome: 'unreadable', error: errorText(error) }
  }
  const problem = settingsTextProblem(text)
  if (!problem) return { outcome: 'ok' }

  log?.(`[settings] Settings file is damaged: ${problem}`)
  const brokenCopy = brokenSettingsPath(file, now())
  try {
    renameSync(file, brokenCopy)
  } catch (error) {
    log?.(`[settings] Damaged settings file could not be set aside: ${errorText(error)}`)
    return { outcome: 'unreadable', error: `${problem} (${errorText(error)})` }
  }

  const backup = usableBackup(options.backupRoot ?? backupRootFor(options.userDataDir), log)
  if (backup) {
    const temp = `${file}.restore-tmp`
    try {
      copyFileSync(backup.file, temp)
      renameSync(temp, file)
      log?.(`[settings] Settings restored from ${backup.dir}; damaged file kept as ${brokenCopy}`)
      return { outcome: 'restored', error: problem, brokenCopy, restoredFrom: backup.dir }
    } catch (error) {
      rmSync(temp, { force: true })
      log?.(`[settings] Restore from ${backup.dir} failed: ${errorText(error)}`)
    }
  }
  if (existsSync(file)) rmSync(file, { force: true })
  log?.(`[settings] Starting with default settings; damaged file kept as ${brokenCopy}`)
  return { outcome: 'defaults', error: problem, brokenCopy }
}

/**
 * What to tell the user after startup, or null when nothing happened. In the UI language (`texts`, en by
 * default); the error text, paths and backup names stay as they are.
 */
export function settingsRepairNotice(
  result: SettingsRepairResult,
  texts: MainDialogTexts = MAIN_DIALOG_TEXTS.en
): { message: string; detail: string } | null {
  if (result.outcome === 'ok' || result.outcome === 'missing') return null
  const errorLine = formatMainText(texts.errorLine, { error: result.error })
  if (result.outcome === 'unreadable') {
    return {
      message: texts.settingsUnreadableMessage,
      detail: [errorLine, '', texts.settingsUnreadableHint].join('\n')
    }
  }
  const kept = result.brokenCopy ? formatMainText(texts.settingsKept, { path: result.brokenCopy }) : ''
  if (result.outcome === 'restored') {
    return {
      message: texts.settingsRestoredMessage,
      detail: [
        errorLine,
        '',
        formatMainText(texts.settingsRestoredFrom, { name: basename(result.restoredFrom) }),
        kept
      ].join('\n')
    }
  }
  return {
    message: texts.settingsDefaultsMessage,
    detail: [errorLine, '', texts.settingsDefaultsHint, texts.settingsDefaultsSafe, kept].join('\n')
  }
}