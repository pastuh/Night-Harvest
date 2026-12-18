import type Database from 'better-sqlite3'
import { rmSync } from 'fs'
import { join } from 'path'
import {
  createDbSnapshot,
  INVENTORY_DB_FILE,
  listBackups,
  MIGRATION_BACKUPS_KEPT,
  pruneBackups,
  readSnapshotMeta,
  sameFileContent
} from './data-backup'
import { checkFreeSpace, freeSpaceBytes, MIGRATION_FREE_SPACE_RESERVE_BYTES } from './disk-space'

// Numbered library DB migrations. The schema version is SQLite
// `PRAGMA user_version`. Before each pending step a DB with data is copied with `VACUUM INTO`
// (a consistent standalone file that includes committed WAL content) into backups/, where the
// recovery dialog can restore it. Each step and its version bump commit in one transaction.

export interface InventoryMigration {
  /** 1, 2, 3, ... in order; never renumber or edit a released step, add a new one. */
  version: number
  name: string
  up: (db: Database.Database) => void
}

export interface RunMigrationsOptions {
  db: Database.Database
  migrations: InventoryMigration[]
  backupRoot: string
  keepBackups?: number
  now?: () => Date
  log?: (message: string) => void
  /** Free bytes on the volume of `dir`, null when unknown (tests replace it). */
  freeSpace?: (dir: string) => number | null
}

export interface RunMigrationsResult {
  from: number
  to: number
  applied: number[]
  /** Snapshot folders written before the applied steps, in order. */
  backups: string[]
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function readSchemaVersion(db: Pick<Database.Database, 'pragma'>): number {
  return Number(db.pragma('user_version', { simple: true })) || 0
}

export function latestSchemaVersion(migrations: InventoryMigration[]): number {
  return migrations.length === 0 ? 0 : migrations[migrations.length - 1].version
}

/** Throws when the DB was written by a build with a newer schema than `latest`. */
export function assertSchemaSupported(db: Pick<Database.Database, 'pragma'>, latest: number): void {
  const version = readSchemaVersion(db)
  if (version <= latest) return
  throw new Error(
    `The library database was written by a newer version of the app (schema version ${version}; ` +
      `this version supports up to ${latest}). Update the app, or restore an older backup.`
  )
}

function assertNumbered(migrations: InventoryMigration[]): void {
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new Error(`Library DB migrations must be numbered 1, 2, 3, ... in order (found ${migration.version} at position ${index + 1})`)
    }
  })
}

/**
 * A step that fails at every start would leave one more copy each time (rotation runs only
 * after success). Earlier copies of the same step with the same bytes as the new copy are removed;
 * a different earlier copy (the DB changed, for example after restoring another backup) is kept.
 */
function removeRepeatedCopies(backupRoot: string, newCopyDir: string, fromVersion: number, toVersion: number): void {
  const newDb = join(newCopyDir, INVENTORY_DB_FILE)
  for (const copy of listBackups(backupRoot, 'migration')) {
    if (copy.dir === newCopyDir) continue
    const meta = readSnapshotMeta(copy.dir)
    if (meta?.fromVersion !== fromVersion || meta?.toVersion !== toVersion) continue
    if (sameFileContent(join(copy.dir, INVENTORY_DB_FILE), newDb)) rmSync(copy.dir, { recursive: true, force: true })
  }
}

function hasAnySchema(db: Database.Database): boolean {
  return (db.prepare('SELECT COUNT(*) AS n FROM sqlite_master').get() as { n: number }).n > 0
}

export function runInventoryMigrations(options: RunMigrationsOptions): RunMigrationsResult {
  const { db, migrations, backupRoot } = options
  assertNumbered(migrations)
  const latest = latestSchemaVersion(migrations)
  assertSchemaSupported(db, latest)
  const from = readSchemaVersion(db)
  const pending = migrations.filter((migration) => migration.version > from)
  const result: RunMigrationsResult = { from, to: from, applied: [], backups: [] }
  if (pending.length === 0) return result

  // A brand-new file holds no user data; copying its intermediate schemas would only rotate real copies out.
  const copyFirst = hasAnySchema(db)
  for (const migration of pending) {
    const before = readSchemaVersion(db)
    let copyDir: string | null = null
    if (copyFirst) {
      try {
        // VACUUM INTO writes at most page_count * page_size bytes (WAL content included).
        const dbBytes = Number(db.pragma('page_count', { simple: true })) * Number(db.pragma('page_size', { simple: true }))
        const space = checkFreeSpace({
          dir: backupRoot,
          neededBytes: dbBytes,
          reserveBytes: MIGRATION_FREE_SPACE_RESERVE_BYTES,
          purpose: 'for the copy of the library database',
          advice: 'Free up space on that drive and start the app again.',
          freeBytes: (options.freeSpace ?? freeSpaceBytes)(backupRoot)
        })
        if (!space.ok) throw new Error(space.message)
        copyDir = createDbSnapshot({
          backupRoot,
          kind: 'migration',
          label: `to-v${String(migration.version).padStart(3, '0')}`,
          meta: { fromVersion: before, toVersion: migration.version, migration: migration.name },
          now: options.now,
          writeDb: (target) => { db.prepare('VACUUM INTO ?').run(target) }
        }).dir
        try {
          removeRepeatedCopies(backupRoot, copyDir, before, migration.version)
        } catch {
          /* an extra copy left behind is harmless */
        }
      } catch (error) {
        throw new Error(
          `Could not copy the library database before migration ${migration.version} (${migration.name}); ` +
            `the database was not changed: ${errorText(error)}`
        )
      }
      result.backups.push(copyDir)
    }
    try {
      db.transaction(() => {
        migration.up(db)
        db.pragma(`user_version = ${migration.version}`)
      })()
    } catch (error) {
      throw new Error(
        `Library database migration ${migration.version} (${migration.name}) failed: ${errorText(error)}. ` +
          `The database was left at schema version ${before}.` +
          (copyDir ? ` A copy from before the migration is in ${copyDir}` : '')
      )
    }
    result.applied.push(migration.version)
    result.to = migration.version
    options.log?.(`[inventory] Migrated the library database to schema version ${migration.version} (${migration.name})` +
      (copyDir ? `; copy before it: ${copyDir}` : ''))
  }
  if (result.backups.length > 0) {
    pruneBackups(backupRoot, Math.max(options.keepBackups ?? MIGRATION_BACKUPS_KEPT, result.backups.length), 'migration')
  }
  return result
}
