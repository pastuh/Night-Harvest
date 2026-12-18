import type Database from 'better-sqlite3'
import { createDbSnapshot, listBackups, pruneBackups, PRUNE_BACKUPS_KEPT } from './data-backup'
import { checkFreeSpace, freeSpaceBytes, MIGRATION_FREE_SPACE_RESERVE_BYTES } from './disk-space'

// Once at startup, before the queue is restored, old
// browse_card_cache rows that nothing uses are deleted after a prune-* copy of the DB. A row is kept
// while any Library, Missing, Early access, Pending, Browse gallery or queue data names its version or model.

const BROWSE_CACHE_PRUNE_MAX_AGE_DAYS = 60
const BROWSE_CACHE_PRUNE_MIN_ROWS = 100
const BROWSE_CACHE_PRUNE_MIN_INTERVAL_DAYS = 7
/** More candidates than this share of the cache means cleared galleries or a clock jump, not old cards. */
export const BROWSE_CACHE_PRUNE_MAX_SHARE = 0.2
const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Card JSON that may be Early access: a set isEarlyAccess other than false, or any earlyAccessEndsAt.
 * Corrupt JSON counts too. Shared by the EA reconcile prefilter and the prune (reconcile restores them).
 */
export const BROWSE_CARD_EA_CANDIDATE_SQL = `CASE WHEN json_valid(card_json)
    THEN coalesce(json_type(card_json, '$.isEarlyAccess') NOT IN ('false', 'null'), 0)
      OR coalesce(json_type(card_json, '$.earlyAccessEndsAt') NOT IN ('null'), 0)
    ELSE 1 END`
const DELETE_CHUNK = 500

interface PruneProtectedColumn { table: string; column: string; kind: 'version' | 'model' }

/** Every id column of these tables keeps a cache row (a test checks the schema against this list). */
export const BROWSE_CACHE_PRUNE_PROTECTED: PruneProtectedColumn[] = [
  { table: 'versions', column: 'version_id', kind: 'version' },
  { table: 'versions', column: 'model_id', kind: 'model' },
  { table: 'versions', column: 'duplicate_of_version_id', kind: 'version' },
  { table: 'deferred_downloads', column: 'version_id', kind: 'version' },
  { table: 'deferred_downloads', column: 'model_id', kind: 'model' },
  { table: 'pending_versions', column: 'version_id', kind: 'version' },
  { table: 'pending_versions', column: 'model_id', kind: 'model' },
  { table: 'skipped_pending_versions', column: 'version_id', kind: 'version' },
  { table: 'skipped_pending_versions', column: 'model_id', kind: 'model' },
  { table: 'pending_seen', column: 'version_id', kind: 'version' },
  { table: 'missing_models', column: 'version_id', kind: 'version' },
  { table: 'missing_models', column: 'model_id', kind: 'model' },
  { table: 'missing_models', column: 'link_version_id', kind: 'version' },
  { table: 'missing_ban_seen', column: 'model_id', kind: 'model' },
  { table: 'incomplete_models', column: 'resolved_version_id', kind: 'version' },
  { table: 'incomplete_models', column: 'model_id', kind: 'model' },
  { table: 'banned_models', column: 'version_id', kind: 'version' },
  { table: 'banned_models', column: 'model_id', kind: 'model' },
  { table: 'banned_versions', column: 'version_id', kind: 'version' },
  { table: 'banned_versions', column: 'model_id', kind: 'model' },
  { table: 'tag_skip_reviews', column: 'version_id', kind: 'version' },
  { table: 'tag_skip_reviews', column: 'model_id', kind: 'model' },
  { table: 'tag_skip_allowlist', column: 'model_id', kind: 'model' },
  { table: 'auto_update_models', column: 'model_id', kind: 'model' },
  { table: 'library_version_checks', column: 'model_id', kind: 'model' },
  { table: 'version_preview_prefs', column: 'version_id', kind: 'version' },
  { table: 'version_preview_prefs', column: 'model_id', kind: 'model' },
  { table: 'ea_access_seen', column: 'version_id', kind: 'version' },
  { table: 'browse_rule_gallery', column: 'version_id', kind: 'version' }
]

/** Id columns that do not keep a row: a video check result, Forget ids (never cached), log lines, the cache itself. */
export const BROWSE_CACHE_PRUNE_NOT_PROTECTING = ['version_video_preview', 'forgotten_selections', 'activity_log', 'browse_card_cache']

/** Ids inside queue JSON: v2 item rows and a leftover legacy items_json array (broken JSON protects nothing; it is never loaded). */
const QUEUE_ITEM_JSON = `CASE WHEN json_valid(item_json) THEN item_json END`
const LEGACY_ITEMS = `json_each(CASE WHEN json_valid(s.items_json) AND json_type(s.items_json) = 'array' THEN s.items_json ELSE '[]' END)`
const queueIds = (field: 'versionId' | 'modelId'): string[] => [
  `SELECT CAST(json_extract(${QUEUE_ITEM_JSON}, '$.${field}') AS INTEGER) AS id FROM download_queue_items`,
  `SELECT CAST(json_extract(e.value, '$.${field}') AS INTEGER) AS id FROM download_queue_state s, ${LEGACY_ITEMS} e`
]

/**
 * SQL listing the protected version or model ids. `gallery: false` leaves the Browse gallery out
 * (the preview cache limit frees exactly the files only the gallery uses).
 */
export function protectedIdsSql(kind: 'version' | 'model', options: { gallery?: boolean } = {}): string {
  const gallery = options.gallery ?? true
  const selects = BROWSE_CACHE_PRUNE_PROTECTED.filter((p) => p.kind === kind && (gallery || p.table !== 'browse_rule_gallery'))
    .map((p) => `SELECT ${p.column} AS id FROM ${p.table}`)
  selects.push(...queueIds(kind === 'version' ? 'versionId' : 'modelId'))
  // Every version of a model with a Browse gallery row (pack siblings used by Browse search).
  if (kind === 'model' && gallery) selects.push('SELECT model_id AS id FROM browse_card_cache WHERE version_id IN (SELECT version_id FROM browse_rule_gallery)')
  return `SELECT id FROM (${selects.join(' UNION ')}) WHERE id IS NOT NULL`
}

/** One `?`: the ISO cutoff. NULL ids are filtered out above, so NOT IN never turns unknown. */
const ISO_CACHED_AT = `cached_at GLOB '[0-9][0-9][0-9][0-9]-*'`
const PRUNE_CONDITION = `${ISO_CACHED_AT} AND cached_at < ?
  AND NOT (${BROWSE_CARD_EA_CANDIDATE_SQL})
  AND version_id NOT IN (${protectedIdsSql('version')})
  AND model_id NOT IN (${protectedIdsSql('model')})`

interface BrowseCachePruneOptions {
  backupRoot: string
  now?: () => Date
  maxAgeDays?: number
  minRows?: number
  minIntervalDays?: number
  keep?: number
  /** Free bytes on the volume of `dir`, null when unknown (tests replace it). */
  freeSpace?: (dir: string) => number | null
  log?: (message: string) => void
}

export type BrowseCachePruneResult =
  | { status: 'pruned'; candidates: number; deleted: number; copyDir: string }
  | { status: 'skipped'; reason: 'recent-copy' | 'clock' | 'few-candidates' | 'too-many'; candidates?: number; total?: number }
  | { status: 'failed'; candidates: number; error: string }

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function pruneBrowseCardCache(db: Database.Database, options: BrowseCachePruneOptions): BrowseCachePruneResult {
  const now = (options.now ?? (() => new Date()))()
  const keep = Math.max(1, options.keep ?? PRUNE_BACKUPS_KEPT)
  try {
    // Removes a copy left incomplete by a crash during VACUUM INTO (and copies beyond `keep`).
    pruneBackups(options.backupRoot, keep, 'prune')
  } catch {
    /* an extra copy left behind is harmless */
  }
  const minIntervalMs = (options.minIntervalDays ?? BROWSE_CACHE_PRUNE_MIN_INTERVAL_DAYS) * DAY_MS
  const newestCopy = listBackups(options.backupRoot, 'prune')[0]
  const copiedAt = newestCopy ? Date.parse(newestCopy.createdAt) : NaN
  if (Number.isFinite(copiedAt) && now.getTime() - copiedAt < minIntervalMs) return { status: 'skipped', reason: 'recent-copy' }

  const newestCached = db.prepare(`SELECT MAX(cached_at) FROM browse_card_cache WHERE ${ISO_CACHED_AT}`).pluck().get() as string | null
  if (newestCached && now.toISOString() < newestCached) return { status: 'skipped', reason: 'clock' }

  const cutoff = new Date(now.getTime() - (options.maxAgeDays ?? BROWSE_CACHE_PRUNE_MAX_AGE_DAYS) * DAY_MS).toISOString()
  const ids = db.prepare(`SELECT version_id FROM browse_card_cache WHERE ${PRUNE_CONDITION}`).pluck().all(cutoff) as number[]
  if (ids.length < (options.minRows ?? BROWSE_CACHE_PRUNE_MIN_ROWS)) return { status: 'skipped', reason: 'few-candidates', candidates: ids.length }
  const total = db.prepare('SELECT COUNT(*) FROM browse_card_cache').pluck().get() as number
  if (ids.length > total * BROWSE_CACHE_PRUNE_MAX_SHARE) return { status: 'skipped', reason: 'too-many', candidates: ids.length, total }

  let copyDir: string
  try {
    // VACUUM INTO writes at most page_count * page_size bytes (WAL content included), as before a migration.
    const dbBytes = Number(db.pragma('page_count', { simple: true })) * Number(db.pragma('page_size', { simple: true }))
    const space = checkFreeSpace({
      dir: options.backupRoot,
      neededBytes: dbBytes,
      reserveBytes: MIGRATION_FREE_SPACE_RESERVE_BYTES,
      purpose: 'for the copy of the library database before the Browse cache cleanup',
      freeBytes: (options.freeSpace ?? freeSpaceBytes)(options.backupRoot)
    })
    if (!space.ok) throw new Error(space.message)
    copyDir = createDbSnapshot({
      backupRoot: options.backupRoot,
      kind: 'prune',
      meta: { candidates: ids.length, cutoff },
      now: () => now,
      writeDb: (target) => { db.prepare('VACUUM INTO ?').run(target) }
    }).dir
  } catch (error) {
    return { status: 'failed', candidates: ids.length, error: `No Browse cache rows were deleted: ${errorText(error)}` }
  }

  let deleted = 0
  db.transaction(() => {
    for (let start = 0; start < ids.length; start += DELETE_CHUNK) {
      const chunk = ids.slice(start, start + DELETE_CHUNK)
      deleted += db.prepare(`DELETE FROM browse_card_cache WHERE version_id IN (${chunk.map(() => '?').join(',')}) AND ${PRUNE_CONDITION}`)
        .run(...chunk, cutoff).changes
    }
  })()
  try {
    pruneBackups(options.backupRoot, keep, 'prune')
  } catch {
    /* an extra copy left behind is harmless */
  }
  options.log?.(`[inventory] Browse cache cleanup: deleted ${deleted} unused card(s) cached before ${cutoff.slice(0, 10)}; copy before it: ${copyDir}`)
  return { status: 'pruned', candidates: ids.length, deleted, copyDir }
}
