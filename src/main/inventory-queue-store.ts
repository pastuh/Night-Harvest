import type Database from 'better-sqlite3'
import type { DownloadQueueItem } from '../shared/types'

export interface PersistedDownloadQueueState {
  paused: boolean
  items: DownloadQueueItem[]
}

const PERSISTABLE_QUEUE_STATUSES = new Set<DownloadQueueItem['status']>([
  'queued',
  'downloading',
  'failed',
  'deferred'
])

export function parseDownloadQueueItems(raw: unknown): DownloadQueueItem[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((item): item is DownloadQueueItem => {
    if (!item || typeof item !== 'object') return false
    const row = item as DownloadQueueItem
    return (
      typeof row.id === 'string' &&
      typeof row.modelId === 'number' &&
      typeof row.versionId === 'number' &&
      typeof row.modelName === 'string' &&
      PERSISTABLE_QUEUE_STATUSES.has(row.status)
    )
  })
}

/**
 * One row per item. Compared with the stored rows, not a cache, so only changed rows are
 * written and external writers (Forget, migrations) are never overwritten from stale memory. Positions
 * only need to increase; an item keeps its stored position while it is still in order.
 */
export function saveQueueState(db: Database.Database, state: PersistedDownloadQueueState): void {
  const items = state.items.filter((i) => PERSISTABLE_QUEUE_STATUSES.has(i.status))
  db.transaction(() => {
    const rows = db.prepare('SELECT id, position, item_json FROM download_queue_items').all() as
      Array<{ id: string; position: number; item_json: string }>
    const stored = new Map(rows.map((row) => [row.id, row]))
    const insert = db.prepare('INSERT INTO download_queue_items (id, position, item_json, updated_at) VALUES (?, ?, ?, ?)')
    const update = db.prepare('UPDATE download_queue_items SET position = ?, item_json = ?, updated_at = ? WHERE id = ?')
    const now = new Date().toISOString()
    const seen = new Set<string>()
    let prev = 0
    for (const item of items) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      const json = JSON.stringify(item)
      const row = stored.get(item.id)
      const position = row && row.position > prev ? row.position : prev + 1
      if (!row) insert.run(item.id, position, json, now)
      else if (row.item_json !== json || row.position !== position) update.run(position, json, now, item.id)
      prev = position
    }
    const remove = db.prepare('DELETE FROM download_queue_items WHERE id = ?')
    for (const id of stored.keys()) if (!seen.has(id)) remove.run(id)
    const paused = state.paused ? 1 : 0
    const current = db.prepare('SELECT paused FROM download_queue_state WHERE id = 1').get() as { paused: number } | undefined
    if (!current) {
      db.prepare(`INSERT INTO download_queue_state (id, paused, items_json, updated_at) VALUES (1, ?, '[]', ?)`).run(paused, now)
    } else if (current.paused !== paused) {
      db.prepare('UPDATE download_queue_state SET paused = ?, updated_at = ? WHERE id = 1').run(paused, now)
    }
  }).immediate()
}

export function loadQueueState(db: Database.Database): PersistedDownloadQueueState | null {
  const state = db.prepare('SELECT paused FROM download_queue_state WHERE id = 1').get() as { paused: number } | undefined
  const rows = db.prepare('SELECT item_json FROM download_queue_items ORDER BY position, rowid').all() as Array<{ item_json: string }>
  if (!state && rows.length === 0) return null
  const parsed: unknown[] = []
  for (const row of rows) {
    try { parsed.push(JSON.parse(row.item_json)) } catch { /* broken row: skipped here, deleted by the next save */ }
  }
  return { paused: state ? Boolean(state.paused) : true, items: parseDownloadQueueItems(parsed) }
}

/** Forget: delete the stored rows that match. A broken row matches nothing (load drops it). */
export function pruneQueueItemRows(db: Database.Database, matches: (row: DownloadQueueItem) => boolean): void {
  const remove = db.prepare('DELETE FROM download_queue_items WHERE id = ?')
  for (const row of db.prepare('SELECT id, item_json FROM download_queue_items').all() as Array<{ id: string; item_json: string }>) {
    let item: unknown
    try { item = JSON.parse(row.item_json) } catch { continue }
    if (item && typeof item === 'object' && matches(item as DownloadQueueItem)) remove.run(row.id)
  }
}
