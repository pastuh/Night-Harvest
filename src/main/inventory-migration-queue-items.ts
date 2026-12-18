import type Database from 'better-sqlite3'

const V1_PERSISTABLE_STATUSES = new Set(['queued', 'downloading', 'failed', 'deferred'])

/** The v1 load rules (parseDownloadQueueItems at schema 1), copied so this step never changes. */
function loadableInV1(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return typeof row.id === 'string' && typeof row.modelId === 'number' && typeof row.versionId === 'number' &&
    typeof row.modelName === 'string' && V1_PERSISTABLE_STATUSES.has(row.status as string)
}

/**
 * Migration 2: the queue moves from download_queue_state.items_json into one row per item.
 * Frozen and self-contained: it must not call the runtime queue store. Elements are moved as they are
 * (load applies the status and validity rules); a duplicate id keeps its first element v1 would load.
 */
export function migrateQueueToItemRowsV2(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS download_queue_items (
      id TEXT NOT NULL PRIMARY KEY,
      position INTEGER NOT NULL,
      item_json TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT ''
    );
  `)
  const saved = db.prepare('SELECT items_json FROM download_queue_state WHERE id = 1').get() as { items_json: string } | undefined
  if (!saved) return
  let parsed: unknown
  try { parsed = JSON.parse(saved.items_json) } catch { return }
  if (!Array.isArray(parsed) || parsed.length === 0) return
  const elements: unknown[] = parsed
  const idOf = (value: unknown): string | null => {
    const id = value && typeof value === 'object' ? (value as { id?: unknown }).id : undefined
    return typeof id === 'string' && id !== '' ? id : null
  }
  const chosen = new Map<string, number>()
  elements.forEach((element, index) => {
    const id = idOf(element)
    if (id == null) return
    const prior = chosen.get(id)
    if (prior === undefined || (!loadableInV1(elements[prior]) && loadableInV1(element))) chosen.set(id, index)
  })
  let position = (db.prepare('SELECT COALESCE(MAX(position), 0) AS p FROM download_queue_items').get() as { p: number }).p
  const insert = db.prepare('INSERT OR IGNORE INTO download_queue_items (id, position, item_json, updated_at) VALUES (?, ?, ?, ?)')
  const now = new Date().toISOString()
  elements.forEach((element, index) => {
    const id = idOf(element)
    if (id != null && chosen.get(id) === index) insert.run(id, ++position, JSON.stringify(element), now)
  })
  db.prepare(`UPDATE download_queue_state SET items_json = '[]' WHERE id = 1`).run()
}
