import { randomUUID } from 'crypto'
import type Database from 'better-sqlite3'

// A TEMP change log on the open connection records every write on
// `versions`, so the Library can ask for the rows changed since a revision. Nothing is written to inventory.db.

const VERSION_CHANGE_LOG_MAX_ROWS = 20_000
const VERSION_CHANGE_LOG_KEEP_ROWS = 10_000

/** A delta is valid only from a revision at or above the floor (raised by trimming). */
const floors = new WeakMap<Database.Database, number>()

/** Creates the TEMP log table and triggers on this connection. A new epoch per call. */
export function installVersionChangeLog(db: Database.Database): { epoch: string } {
  // Trigger bodies cannot qualify table names; inv_version_changes resolves to the temp table.
  db.exec(`
    CREATE TEMP TABLE IF NOT EXISTS inv_version_changes (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      version_id INTEGER NOT NULL
    );
    CREATE TEMP TRIGGER IF NOT EXISTS inv_versions_after_insert AFTER INSERT ON main.versions BEGIN
      INSERT INTO inv_version_changes (version_id) VALUES (NEW.version_id);
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS inv_versions_after_update AFTER UPDATE ON main.versions BEGIN
      INSERT INTO inv_version_changes (version_id) VALUES (OLD.version_id);
      INSERT INTO inv_version_changes (version_id) SELECT NEW.version_id WHERE NEW.version_id IS NOT OLD.version_id;
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS inv_versions_after_delete AFTER DELETE ON main.versions BEGIN
      INSERT INTO inv_version_changes (version_id) VALUES (OLD.version_id);
    END;
  `)
  if (!floors.has(db)) floors.set(db, 0)
  return { epoch: randomUUID() }
}

/** Last logged seq (0 when nothing was logged). Trimming does not lower it. */
export function readVersionChangeRevision(db: Database.Database): number {
  const row = db.prepare("SELECT seq FROM temp.sqlite_sequence WHERE name = 'inv_version_changes'").get() as { seq: number } | undefined
  return Number(row?.seq) || 0
}

export function readVersionChangesSince(
  db: Database.Database,
  since: number
): { full: true } | { full: false; versionIds: number[] } {
  if (since < (floors.get(db) ?? 0)) return { full: true }
  const rows = db.prepare('SELECT DISTINCT version_id FROM temp.inv_version_changes WHERE seq > ?').all(since) as Array<{ version_id: number }>
  return { full: false, versionIds: rows.map((r) => r.version_id) }
}

/** Above maxRows keeps the newest keepRows and raises the floor to just below the oldest kept seq. */
export function trimVersionChangeLog(
  db: Database.Database,
  { maxRows = VERSION_CHANGE_LOG_MAX_ROWS, keepRows = VERSION_CHANGE_LOG_KEEP_ROWS }: { maxRows?: number; keepRows?: number } = {}
): void {
  const count = (db.prepare('SELECT COUNT(*) AS c FROM temp.inv_version_changes').get() as { c: number }).c
  if (count <= maxRows) return
  const oldestKept = db.prepare('SELECT seq FROM temp.inv_version_changes ORDER BY seq DESC LIMIT 1 OFFSET ?').get(Math.max(keepRows, 1) - 1) as { seq: number } | undefined
  if (!oldestKept) return
  db.prepare('DELETE FROM temp.inv_version_changes WHERE seq < ?').run(oldestKept.seq)
  floors.set(db, Math.max(floors.get(db) ?? 0, oldestKept.seq - 1))
}
