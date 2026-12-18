import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'fs'
import { basename, join } from 'path'

// Startup copies of the library DB and the settings file. Plain fs only: this runs from
// bootstrap-user-data.ts before electron-store or SQLite open anything.
// Copies taken right before each DB migration live next to them as
// `migration-<time>-to-vNNN/`, rotate on their own, and are offered by the same recovery dialog.

export const INVENTORY_DB_FILE = 'inventory.db'
/** electron-store `name`; the file on disk is `<name>.json`. */
export const SETTINGS_STORE_NAME = 'civitai-swarm-downloader'
export const SETTINGS_FILE = `${SETTINGS_STORE_NAME}.json`
/** The WAL can hold committed transactions after an unclean exit, so it is copied with the DB. */
const STARTUP_BACKUP_FILES = [INVENTORY_DB_FILE, `${INVENTORY_DB_FILE}-wal`, SETTINGS_FILE]
export const BACKUP_DIR_NAME = 'backups'
export const STARTUP_BACKUPS_KEPT = 3
/** Copies taken right before a library DB migration. */
export const MIGRATION_BACKUPS_KEPT = 3
const MANIFEST = 'manifest.json'

/** Copies taken right before the startup prune of old Browse cache rows. */
export const PRUNE_BACKUPS_KEPT = 2

/** Copies taken right before a settings-file migration; never prunes the DB copies. */
export const SETTINGS_MIGRATION_BACKUPS_KEPT = 3

/** Copies taken right before a settings import; pruned only among themselves. */
const SETTINGS_IMPORT_BACKUPS_KEPT = 3

export type BackupKind = 'startup' | 'migration' | 'prune' | 'settings-migration' | 'settings-import'
const PREFIXES: Record<BackupKind, string> = {
  startup: 'startup-',
  migration: 'migration-',
  prune: 'prune-',
  'settings-migration': 'settings-migration-',
  'settings-import': 'settings-import-'
}

interface FileStamp { size: number; mtimeMs: number }
interface Manifest { createdAt: string; kind?: BackupKind; meta?: Record<string, unknown>; files: Record<string, FileStamp> }

export interface BackupSnapshot {
  dir: string
  name: string
  kind: BackupKind
  createdAt: string
  files: string[]
}

interface StartupBackupOptions {
  userDataDir: string
  files?: string[]
  keep?: number
  now?: () => Date
}

type StartupBackupResult =
  | { status: 'created'; dir: string; files: string[]; removed: string[] }
  | { status: 'unchanged' | 'nothing-to-copy'; removed: string[] }

export function backupRootFor(userDataDir: string): string {
  return join(userDataDir, BACKUP_DIR_NAME)
}

function stampName(date: Date, kind: BackupKind = 'startup'): string {
  const pad = (n: number, w = 2): string => String(n).padStart(w, '0')
  return `${PREFIXES[kind]}${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}-${pad(date.getMilliseconds(), 3)}`
}

function kindOf(name: string): BackupKind | null {
  for (const kind of Object.keys(PREFIXES) as BackupKind[]) if (name.startsWith(PREFIXES[kind])) return kind
  return null
}

/** The time part of the folder name; sorts the same for every kind. */
function sortKey(name: string): string {
  const kind = kindOf(name)
  return kind ? name.slice(PREFIXES[kind].length) : name
}

function freeSnapshotDir(root: string, base: string, suffix = ''): string {
  let dir = join(root, base + suffix)
  for (let n = 1; existsSync(dir); n++) dir = join(root, `${base}-${n}${suffix}`)
  return dir
}

function readManifest(dir: string): Manifest | null {
  try {
    const parsed = JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8')) as Manifest
    return parsed && typeof parsed.files === 'object' && parsed.files ? parsed : null
  } catch {
    return null
  }
}

/** Snapshot folder names of one kind, or of every kind; newest first. */
function snapshotDirs(root: string, kind?: BackupKind): string[] {
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => {
      const entryKind = entry.isDirectory() ? kindOf(entry.name) : null
      return entryKind !== null && (kind === undefined || entryKind === kind)
    })
    .map((entry) => entry.name)
    .sort((a, b) => (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0))
}

/** Complete snapshots (manifest written last) of every kind, or of one kind; newest first. */
export function listBackups(root: string, kind?: BackupKind): BackupSnapshot[] {
  const out: BackupSnapshot[] = []
  for (const name of snapshotDirs(root, kind)) {
    const dir = join(root, name)
    const manifest = readManifest(dir)
    if (!manifest) continue
    out.push({ dir, name, kind: kindOf(name) as BackupKind, createdAt: manifest.createdAt, files: Object.keys(manifest.files) })
  }
  return out
}

/** The `meta` written with a snapshot, or null for an incomplete copy or one without metadata. */
export function readSnapshotMeta(snapshotDir: string): Record<string, unknown> | null {
  return readManifest(snapshotDir)?.meta ?? null
}

/** True when both files exist and hold the same bytes (compared in chunks, so a large DB is not read at once). */
export function sameFileContent(a: string, b: string): boolean {
  let fa: number | null = null
  let fb: number | null = null
  try {
    if (statSync(a).size !== statSync(b).size) return false
    fa = openSync(a, 'r')
    fb = openSync(b, 'r')
    const bufA = Buffer.alloc(1024 * 1024)
    const bufB = Buffer.alloc(1024 * 1024)
    for (;;) {
      const n = readSync(fa, bufA, 0, bufA.length, null)
      const m = readSync(fb, bufB, 0, bufB.length, null)
      if (n !== m) return false
      if (n === 0) return true
      if (!bufA.subarray(0, n).equals(bufB.subarray(0, m))) return false
    }
  } catch {
    return false
  } finally {
    if (fa !== null) closeSync(fa)
    if (fb !== null) closeSync(fb)
  }
}

/** True when the snapshot holds a DB copy with data (a zero-length file is not a usable copy). */
export function hasNonEmptyDbCopy(snapshotDir: string): boolean {
  try {
    return statSync(join(snapshotDir, INVENTORY_DB_FILE)).size > 0
  } catch {
    return false
  }
}

/**
 * Keeps the newest `keep` complete snapshots of one kind; removes older ones and any incomplete copy
 * of that kind. Other kinds are not touched. The newest snapshot with a non-empty DB copy is always
 * kept, so startups that copy only the settings file (for example while the DB is missing) cannot
 * rotate the last DB copy out.
 */
export function pruneBackups(root: string, keep: number, kind: BackupKind = 'startup'): string[] {
  const removed: string[] = []
  let kept = 0
  let dbCopyKept = false
  for (const name of snapshotDirs(root, kind)) {
    const dir = join(root, name)
    const complete = readManifest(dir) !== null
    const lastDbCopy = complete && !dbCopyKept && hasNonEmptyDbCopy(dir)
    if (lastDbCopy) dbCopyKept = true
    if (complete && (kept < keep || lastDbCopy)) {
      kept++
      continue
    }
    rmSync(dir, { recursive: true, force: true })
    removed.push(name)
  }
  return removed
}

function sameStamps(a: Record<string, FileStamp>, b: Record<string, FileStamp>): boolean {
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((key) => b[key] && b[key].size === a[key].size && b[key].mtimeMs === a[key].mtimeMs)
}

/**
 * Copies the present files into `backups/startup-<time>/`. Skips the copy when every file is unchanged
 * since the newest snapshot, so restarting with a damaged DB does not push the good copies out.
 */
export function createStartupBackup(options: StartupBackupOptions): StartupBackupResult {
  const files = options.files ?? STARTUP_BACKUP_FILES
  const keep = Math.max(1, options.keep ?? STARTUP_BACKUPS_KEPT)
  const root = backupRootFor(options.userDataDir)
  const present: Record<string, FileStamp> = {}
  for (const file of files) {
    const source = join(options.userDataDir, file)
    if (!existsSync(source)) continue
    const stat = statSync(source)
    // A zero-length DB is what SQLite leaves when the file was lost; copying it would rotate good copies out.
    if (file === INVENTORY_DB_FILE && stat.size === 0) continue
    if (stat.isFile()) present[file] = { size: stat.size, mtimeMs: stat.mtimeMs }
  }
  if (Object.keys(present).length === 0) return { status: 'nothing-to-copy', removed: pruneBackups(root, keep) }

  const newest = listBackups(root, 'startup')[0]
  const newestManifest = newest ? readManifest(newest.dir) : null
  if (newestManifest && sameStamps(present, newestManifest.files)) {
    return { status: 'unchanged', removed: pruneBackups(root, keep) }
  }

  const now = (options.now ?? (() => new Date()))()
  const dir = freeSnapshotDir(root, stampName(now))
  mkdirSync(dir, { recursive: true })
  for (const file of Object.keys(present)) copyFileSync(join(options.userDataDir, file), join(dir, file))
  const manifest: Manifest = { createdAt: now.toISOString(), kind: 'startup', files: present }
  writeFileSync(join(dir, MANIFEST), JSON.stringify(manifest, null, 2))
  return { status: 'created', dir, files: Object.keys(present), removed: pruneBackups(root, keep) }
}

interface DbSnapshotOptions {
  backupRoot: string
  kind: BackupKind
  /** Appended to the folder name, for example `to-v002`. */
  label?: string
  /** Writes a complete standalone DB file to `target` (for example SQLite `VACUUM INTO`). */
  writeDb: (target: string) => void
  meta?: Record<string, unknown>
  now?: () => Date
}

/**
 * Writes `backups/<kind>-<time>[-label]/inventory.db` through `writeDb`, then the manifest (last, so an
 * interrupted copy is never listed). On failure the partial folder is removed and the error passed on.
 */
export function createDbSnapshot(options: DbSnapshotOptions): BackupSnapshot {
  const now = (options.now ?? (() => new Date()))()
  const dir = freeSnapshotDir(options.backupRoot, stampName(now, options.kind), options.label ? `-${options.label}` : '')
  mkdirSync(dir, { recursive: true })
  try {
    const target = join(dir, INVENTORY_DB_FILE)
    options.writeDb(target)
    const stat = statSync(target)
    if (stat.size === 0) throw new Error('The database copy is empty')
    const manifest: Manifest = {
      createdAt: now.toISOString(),
      kind: options.kind,
      ...(options.meta ? { meta: options.meta } : {}),
      files: { [INVENTORY_DB_FILE]: { size: stat.size, mtimeMs: stat.mtimeMs } }
    }
    writeFileSync(join(dir, MANIFEST), JSON.stringify(manifest, null, 2))
  } catch (error) {
    rmSync(dir, { recursive: true, force: true })
    throw error
  }
  const name = basename(dir)
  return { dir, name, kind: options.kind, createdAt: now.toISOString(), files: [INVENTORY_DB_FILE] }
}

interface SettingsSnapshotOptions {
  userDataDir: string
  fromVersion: number
  toVersion: number
  keep?: number
  now?: () => Date
  /**
   * The text to keep instead of a byte copy (the file with the key sealed, so the snapshot never holds
   * the plain key); `meta` notes it.
   */
  content?: string
  meta?: Record<string, unknown>
  /**
   * `settings-import` (a copy before a settings import: no version suffix, kept
   * SETTINGS_IMPORT_BACKUPS_KEPT) or the default `settings-migration`. Each kind is pruned only among itself.
   */
  kind?: 'settings-migration' | 'settings-import'
}

/**
 * Copies the settings file to `backups/settings-migration-<time>-v<from>-to-v<to>/` before the first
 * migrating write (or `backups/settings-import-<time>/` before an import); the copy is checked byte for byte
 * and the manifest is written last. On failure the partial folder is removed and the error passed on. Keeps the
 * newest `keep` of this kind only.
 */
export function createSettingsSnapshot(options: SettingsSnapshotOptions): BackupSnapshot {
  const now = (options.now ?? (() => new Date()))()
  const root = backupRootFor(options.userDataDir)
  const source = join(options.userDataDir, SETTINGS_FILE)
  const kind: BackupKind = options.kind ?? 'settings-migration'
  const suffix = kind === 'settings-migration' ? `-v${options.fromVersion}-to-v${options.toVersion}` : ''
  const dir = freeSnapshotDir(root, stampName(now, kind), suffix)
  try {
    let stat = statSync(source)
    mkdirSync(dir, { recursive: true })
    const target = join(dir, SETTINGS_FILE)
    if (options.content === undefined) {
      copyFileSync(source, target)
      if (!sameFileContent(source, target)) throw new Error('The settings copy differs from the file')
    } else {
      writeFileSync(target, options.content)
      if (readFileSync(target, 'utf8') !== options.content) throw new Error('The settings copy differs from its content')
      stat = statSync(target)
    }
    const manifest: Manifest = {
      createdAt: now.toISOString(),
      kind,
      meta: { fromVersion: options.fromVersion, toVersion: options.toVersion, ...(options.meta ?? {}) },
      files: { [SETTINGS_FILE]: { size: stat.size, mtimeMs: stat.mtimeMs } }
    }
    writeFileSync(join(dir, MANIFEST), JSON.stringify(manifest, null, 2))
  } catch (error) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // The folder could not be made (for example `backups` is a file): nothing to remove.
    }
    throw error
  }
  try {
    const keep = options.keep ?? (kind === 'settings-import' ? SETTINGS_IMPORT_BACKUPS_KEPT : SETTINGS_MIGRATION_BACKUPS_KEPT)
    pruneBackups(root, Math.max(1, keep), kind)
  } catch {
    // Rotation is retried by the next snapshot; the new copy is complete.
  }
  return { dir, name: basename(dir), kind, createdAt: now.toISOString(), files: [SETTINGS_FILE] }
}
