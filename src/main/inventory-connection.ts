import type Database from 'better-sqlite3'

export const INVENTORY_BUSY_TIMEOUT_MS = 5000

export interface InventoryConnectionSettings {
  /** What SQLite reports after asking for WAL, for example 'wal', 'delete' or 'memory'. */
  journalMode: string
  synchronous: 'normal' | 'full'
}

type PragmaDb = Pick<Database.Database, 'pragma'>

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Per-connection settings of the library DB; none of them changes the schema or user_version.
 * `synchronous = NORMAL` only when SQLite confirms WAL: in WAL a power cut can lose the last commits but
 * never corrupts the file. In any other journal mode NORMAL can corrupt it, so FULL is kept.
 */
export function configureInventoryConnection(db: PragmaDb, log: (message: string) => void = console.warn): InventoryConnectionSettings {
  // First, so that switching to WAL waits for another connection's lock instead of failing at once.
  db.pragma(`busy_timeout = ${INVENTORY_BUSY_TIMEOUT_MS}`)
  const journalMode = String(db.pragma('journal_mode = WAL', { simple: true })).toLowerCase()
  db.pragma('temp_store = MEMORY')
  const wal = journalMode === 'wal'
  db.pragma(`synchronous = ${wal ? 'NORMAL' : 'FULL'}`)
  if (!wal) log(`[inventory] Library DB journal mode is ${journalMode}, not WAL; synchronous stays FULL`)
  return { journalMode, synchronous: wal ? 'normal' : 'full' }
}

/**
 * `PRAGMA optimize` (statistics for the query planner where SQLite expects them to help; since SQLite 3.46
 * it limits its own analysis). After open the 0x10002 form also checks tables this connection has not used
 * yet. A failure only costs the statistics, so it never blocks opening or closing the library.
 */
export function optimizeInventoryConnection(db: PragmaDb, when: 'open' | 'close', log: (message: string) => void = console.warn): boolean {
  try {
    db.pragma(when === 'open' ? 'optimize = 0x10002' : 'optimize')
    return true
  } catch (error) {
    log(`[inventory] PRAGMA optimize (${when}) failed: ${errorText(error)}`)
    return false
  }
}
