import { copyFileSync, existsSync, renameSync, rmSync, statSync } from 'fs'
import { basename, dirname, extname, join } from 'path'
import { INVENTORY_DB_FILE, hasNonEmptyDbCopy, listBackups, type BackupSnapshot } from './data-backup'

// Open the library DB behind a recovery choice instead of crashing on a damaged file.
// SQLite and the dialog are injected so the decision logic runs in plain Node tests.

export type RecoveryChoice = 'restore' | 'fresh' | 'quit'

export interface RecoveryPrompt {
  error: string
  /** Snapshots that contain a DB copy; 0 hides the restore option. */
  backupCount: number
  /** True after every backup failed the check. */
  restoreFailed: boolean
}

interface OpenWithRecoveryDeps<D> {
  dbPath: string
  backupRoot: string
  /** Opens (or creates) the DB file. May throw. */
  open: (path: string) => D
  /** Throws when the opened DB is unusable (for example PRAGMA quick_check is not "ok"). */
  check: (db: D) => void
  close: (db: D) => void
  ask: (prompt: RecoveryPrompt) => RecoveryChoice
  now?: () => Date
  log?: (message: string) => void
}

type OpenWithRecoveryResult<D> =
  | { outcome: 'ok'; db: D }
  | { outcome: 'restored'; db: D; restoredFrom: string; brokenCopy: string | null }
  | { outcome: 'fresh'; db: D; brokenCopy: string | null }
  | { outcome: 'quit'; db: null }

const SIDE_FILES = ['-wal', '-shm']

/** SQLite `PRAGMA quick_check`; throws unless it reports exactly "ok". */
export function assertQuickCheckOk(database: { pragma: (source: string) => unknown }): void {
  const rows = database.pragma('quick_check') as Array<{ quick_check: string }>
  if (rows.length === 1 && rows[0].quick_check === 'ok') return
  throw new Error(`Integrity check failed: ${rows.slice(0, 3).map((row) => row.quick_check).join('; ')}`)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function removeDbFiles(path: string): void {
  for (const suffix of ['', ...SIDE_FILES]) rmSync(path + suffix, { force: true })
}

function tryOpen<D>(deps: OpenWithRecoveryDeps<D>, path: string): { db: D } | { error: string } {
  let db: D | null = null
  try {
    db = deps.open(path)
    deps.check(db)
    return { db }
  } catch (error) {
    if (db !== null) {
      try { deps.close(db) } catch { /* already unusable */ }
    }
    return { error: errorText(error) }
  }
}

/** `inventory.db` → `inventory.broken-<time>.db` (+ `-wal`). Never deletes the damaged data. */
function brokenCopyPath(dbPath: string, date: Date): string {
  const ext = extname(dbPath)
  const stamp = date.toISOString().replace(/[:.]/g, '-')
  return join(dirname(dbPath), `${basename(dbPath, ext)}.broken-${stamp}${ext}`)
}

function setAside(dbPath: string, date: Date): string | null {
  if (!existsSync(dbPath)) {
    removeDbFiles(dbPath)
    return null
  }
  const target = brokenCopyPath(dbPath, date)
  renameSync(dbPath, target)
  if (existsSync(dbPath + '-wal')) renameSync(dbPath + '-wal', target + '-wal')
  rmSync(dbPath + '-shm', { force: true })
  return target
}

/** Checks each snapshot (newest first) in a scratch file; the live file is not touched. */
function findWorkingBackup<D>(deps: OpenWithRecoveryDeps<D>, backups: BackupSnapshot[]): { snapshot: BackupSnapshot; scratch: string } | null {
  const scratch = deps.dbPath + '.restore-check'
  for (const snapshot of backups) {
    removeDbFiles(scratch)
    try {
      copyFileSync(join(snapshot.dir, INVENTORY_DB_FILE), scratch)
      const wal = join(snapshot.dir, `${INVENTORY_DB_FILE}-wal`)
      if (existsSync(wal)) copyFileSync(wal, scratch + '-wal')
    } catch (error) {
      deps.log?.(`[inventory] Backup ${snapshot.name} could not be copied: ${errorText(error)}`)
      continue
    }
    const opened = tryOpen(deps, scratch)
    if ('db' in opened) {
      deps.close(opened.db)
      return { snapshot, scratch }
    }
    deps.log?.(`[inventory] Backup ${snapshot.name} is not usable: ${opened.error}`)
  }
  removeDbFiles(scratch)
  return null
}

function moveScratchIntoPlace(scratch: string, dbPath: string): void {
  renameSync(scratch, dbPath)
  if (existsSync(scratch + '-wal')) renameSync(scratch + '-wal', dbPath + '-wal')
  rmSync(scratch + '-shm', { force: true })
}

function usableDbBackups(backupRoot: string): BackupSnapshot[] {
  return listBackups(backupRoot).filter((b) => b.files.includes(INVENTORY_DB_FILE) && hasNonEmptyDbCopy(b.dir))
}

function isMissingOrEmpty(path: string): boolean {
  try {
    return statSync(path).size === 0
  } catch {
    return true
  }
}

const MISSING_DB_ERROR = 'The library database file is missing or empty, but a backup of it exists.'

export function openDatabaseWithRecovery<D>(deps: OpenWithRecoveryDeps<D>): OpenWithRecoveryResult<D> {
  const now = deps.now ?? (() => new Date())
  // SQLite would silently create a new empty DB here, so a lost file must not look like a first run.
  const lost = isMissingOrEmpty(deps.dbPath) && usableDbBackups(deps.backupRoot).length > 0
  let error: string
  if (lost) {
    error = MISSING_DB_ERROR
  } else {
    const first = tryOpen(deps, deps.dbPath)
    if ('db' in first) return { outcome: 'ok', db: first.db }
    error = first.error
  }

  let restoreFailed = false
  deps.log?.(`[inventory] Library database could not be opened: ${error}`)
  for (;;) {
    const backups = restoreFailed ? [] : usableDbBackups(deps.backupRoot)
    const choice = deps.ask({ error, backupCount: backups.length, restoreFailed })
    if (choice === 'quit') return { outcome: 'quit', db: null }

    if (choice === 'restore') {
      const found = findWorkingBackup(deps, backups)
      if (!found) {
        restoreFailed = true
        continue
      }
      const brokenCopy = setAside(deps.dbPath, now())
      moveScratchIntoPlace(found.scratch, deps.dbPath)
      const reopened = tryOpen(deps, deps.dbPath)
      if ('db' in reopened) {
        deps.log?.(`[inventory] Restored the library database from ${found.snapshot.name}`)
        return { outcome: 'restored', db: reopened.db, restoredFrom: found.snapshot.dir, brokenCopy }
      }
      error = reopened.error
      continue
    }

    const brokenCopy = setAside(deps.dbPath, now())
    const reopened = tryOpen(deps, deps.dbPath)
    if ('db' in reopened) {
      deps.log?.('[inventory] Started with an empty library database')
      return { outcome: 'fresh', db: reopened.db, brokenCopy }
    }
    error = reopened.error
  }
}
