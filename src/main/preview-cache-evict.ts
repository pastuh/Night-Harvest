import type Database from 'better-sqlite3'
import { createHash } from 'crypto'
import { appendFile, lstat, mkdir, readdir, readFile, rename, rmdir, stat, unlink, utimes, writeFile } from 'fs/promises'
import { dirname, join, resolve } from 'path'
import { civitaiVideoToStillFrameUrl, normalizePreviewDisplayUrls } from '../shared/utils'
import { BROWSE_CARD_EA_CANDIDATE_SQL, protectedIdsSql } from './browse-card-cache-prune'
import { notePreviewCacheChanged } from './preview-lookup-memory'

// Over the cap, old preview and video cache files that only the
// Browse gallery uses are moved into one preview-cache-evicted-* folder that goes to the Recycle Bin.
// Unknown, recent and protected files stay; any doubt (DB, index, clock, a change during the run) skips
// the whole run. A failed trash and a leftover evicted folder are moved back into the cache, never deleted
// (only previews/ is a cache folder; old hover video files in a leftover folder are discarded).

export const PREVIEW_CACHE_CAP_BYTES = 4 * 1024 ** 3
export const PREVIEW_CACHE_TARGET_BYTES = 3 * 1024 ** 3
export const PREVIEW_CACHE_MIN_IDLE_DAYS = 30
export const PREVIEW_CACHE_EVICTED_PREFIX = 'preview-cache-evicted-'
export const PREVIEW_CACHE_INDEX_FILE = 'cache-index.jsonl'
export const PREVIEW_CACHE_SWEEP_DELAY_MS = 3 * 60 * 1000
export const PREVIEW_CACHE_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000
/** A hit refreshes the mtime (the LRU clock; atime is off on Windows) at most once a day. */
export const PREVIEW_CACHE_TOUCH_AFTER_MS = 24 * 60 * 60 * 1000

const DAY_MS = 24 * 60 * 60 * 1000
// Hover videos are not stored; video-previews/ is no live cache folder (removed after startup).
const CACHE_FOLDERS = ['previews'] as const
/** The old hover video cache: its files in a leftover evicted folder are discarded, never moved back. */
const OLD_VIDEO_FOLDER = 'video-previews'
const OLD_VIDEO_ENTRY = /^[0-9a-f]{64}\.(mp4|webm|mov|m4v)$/
const ENTRY_NAME = /^[0-9a-f]{64}\.(jpg|mp4|webm|mov|m4v)$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID_TOKEN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const NAME_TOKEN = /(?<![0-9a-f])[0-9a-f]{64}\.(?:jpg|mp4|webm|mov|m4v)(?![0-9a-z])/gi
const CIVITAI_URL_TOKEN = /https?:\/\/image\.civitai\.(?:com|red)\/[^\s"'<>\\]+/gi
const VIDEO_EXT = /\.(mp4|webm|mov|m4v)(\?|$)/i
const TEXT_MARKERS = ['%civitai%', '%.jpg%', '%.mp4%', '%.webm%', '%.mov%', '%.m4v%']
const NOT_SCANNED = new Set(['activity_log', 'inventory_migrations'])
const ROW_SCOPED = new Set(['browse_card_cache', 'version_video_preview'])
/** Rows per synchronous read between yields to the event loop. */
export const PREVIEW_CACHE_SCAN_PAGE_ROWS = 500
const PAGE_ROWS = PREVIEW_CACHE_SCAN_PAGE_ROWS

interface PreviewCacheSweepOptions {
  cacheRoot: string
  now?: () => Date
  capBytes?: number
  targetBytes?: number
  minIdleDays?: number
  trash: (folder: string) => Promise<void>
  log?: (message: string) => void
  dryRun?: boolean
  /** Test hook: runs after the selection, before the re-stat and the move. */
  beforeMove?: (fileNames: string[]) => Promise<void> | void
}

type PreviewCacheSweepResult =
  | { status: 'under-cap'; totalBytes: number }
  | { status: 'evicted'; evicted: number; freedBytes: number; totalBytes: number; folder: string }
  | { status: 'nothing-evictable'; totalBytes: number; candidates: 0 }
  | { status: 'skipped'; reason: 'no-root' | 'clock' | 'pending-folder' | 'db-error' | 'changed' }
  | { status: 'failed'; error: string; folder: string; restored: number }
  | { status: 'dry-run'; selected: string[]; protectedCount: number; unknownCount: number; totalBytes: number }

interface CacheEntry { folder: string; name: string; size: number; mtimeMs: number }

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')
const yieldToLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
const megabytes = (bytes: number): string => (bytes / 1024 / 1024).toFixed(1)
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** The image UUID of a Civitai CDN link (`image.civitai.{com,red}/<bucket>/<uuid>/...`), shared by its variants. */
export function cacheImageUuid(link: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(link)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
  if (!/^image\.civitai\.(com|red)$/i.test(parsed.hostname)) return null
  const id = parsed.pathname.split('/')[2]
  return id && UUID.test(id) ? id.toLowerCase() : null
}

/** Remembers which image a newly written cache file holds: only the UUID, never the link (no signed URLs). */
export async function appendCacheIndex(dir: string, fileName: string, link: string): Promise<void> {
  if (!ENTRY_NAME.test(fileName)) return
  let parsed: URL
  try {
    parsed = new URL(link)
  } catch {
    return
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) return
  const id = cacheImageUuid(link)
  if (!id) return
  await appendFile(join(dir, PREVIEW_CACHE_INDEX_FILE), `${JSON.stringify({ f: fileName, id })}\n`)
}

/** Refreshes the mtime of a cache hit older than a day; best effort, never throws. */
export async function touchCacheFile(path: string, mtimeMs: number, now = Date.now()): Promise<boolean> {
  if (!(now - mtimeMs > PREVIEW_CACHE_TOUCH_AFTER_MS)) return false
  try {
    const at = new Date(now)
    await utimes(path, at, at)
    return true
  } catch {
    return false
  }
}

/** True when `path` is a file directly inside one of `folders` (resolved; case-insensitive on Windows). */
export function isInsideCacheFolder(path: string, folders: string[]): boolean {
  const normalize = (p: string): string => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p))
  const parent = normalize(dirname(resolve(path)))
  return folders.some((folder) => normalize(folder) === parent)
}

function stampName(date: Date): string {
  const pad = (n: number, w = 2): string => String(n).padStart(w, '0')
  return `${PREVIEW_CACHE_EVICTED_PREFIX}${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}-${pad(date.getMilliseconds(), 3)}`
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

async function listEntries(cacheRoot: string): Promise<CacheEntry[]> {
  const entries: CacheEntry[] = []
  for (const folder of CACHE_FOLDERS) {
    let names: string[]
    try {
      names = await readdir(join(cacheRoot, folder))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
    for (const name of names) {
      if (!ENTRY_NAME.test(name)) continue
      try {
        const info = await stat(join(cacheRoot, folder, name))
        if (info.isFile()) entries.push({ folder, name, size: info.size, mtimeMs: info.mtimeMs })
      } catch {
        /* removed meanwhile */
      }
    }
  }
  return entries
}

interface IndexLine { f: string; id: string }

function parseIndex(text: string): IndexLine[] {
  const lines: IndexLine[] = []
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue
    try {
      const line = JSON.parse(raw) as Partial<IndexLine>
      if (typeof line.f === 'string' && ENTRY_NAME.test(line.f) && typeof line.id === 'string' && UUID.test(line.id)) {
        lines.push({ f: line.f, id: line.id.toLowerCase() })
      }
    } catch {
      /* a torn line identifies nothing */
    }
  }
  return lines
}

async function readIndex(folderPath: string): Promise<IndexLine[]> {
  try {
    return parseIndex(await readFile(join(folderPath, PREVIEW_CACHE_INDEX_FILE), 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

interface DbTokens { links: Set<string>; uuids: Set<string>; names: Set<string> }

function collectText(text: string, protect: boolean, tokens: DbTokens): void {
  for (const match of text.matchAll(CIVITAI_URL_TOKEN)) tokens.links.add(match[0])
  if (!protect) return
  for (const match of text.matchAll(UUID_TOKEN)) tokens.uuids.add(match[0].toLowerCase())
  for (const match of text.matchAll(NAME_TOKEN)) tokens.names.add(match[0].toLowerCase())
}

const quoteName = (name: string): string => `"${name.replace(/"/g, '""')}"`

/** Reads matching rows page by page (each page fully consumed before yielding, so the connection is never left busy). */
async function scanRows(db: Database.Database, select: string, from: string, where: string, onRow: (text: string, protect: boolean) => void): Promise<void> {
  const filter = where === '1' ? '' : ` AND (${where})`
  const page = db.prepare(`SELECT rowid AS r, ${select} FROM ${from} WHERE rowid > ?${filter} ORDER BY rowid LIMIT ${PAGE_ROWS}`)
  let last = Number.MIN_SAFE_INTEGER
  for (;;) {
    let count = 0
    for (const row of page.iterate(last) as IterableIterator<{ r: number; t: string | null; p?: number }>) {
      if (!(row.r > last)) throw new Error('rowid out of order')
      last = row.r
      count++
      if (row.t) onRow(row.t, row.p === undefined ? true : row.p === 1)
    }
    if (count < PAGE_ROWS) return
    await yieldToLoop()
  }
}

function textColumns(db: Database.Database, table: string): string[] {
  const columns = db.pragma(`table_info(${quoteName(table)})`) as Array<{ name: string; type: string }>
  return columns.filter((c) => !/INT|REAL|FLOA|DOUB/i.test(c.type)).map((c) => c.name)
}

function markerFilter(columns: string[]): string {
  return columns.map((c) => TEXT_MARKERS.map((m) => `${quoteName(c)} LIKE '${m}'`).join(' OR ')).join(' OR ')
}

function concatText(columns: string[]): string {
  return columns.map((c) => `coalesce(CAST(${quoteName(c)} AS TEXT), '')`).join(` || char(10) || `)
}

async function readDbTokens(db: Database.Database): Promise<DbTokens> {
  const tokens: DbTokens = { links: new Set(), uuids: new Set(), names: new Set() }
  const tables = db.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
    .all() as Array<{ name: string; sql: string | null }>
  const onRow = (text: string, protect: boolean): void => collectText(text, protect, tokens)
  const versionIds = protectedIdsSql('version', { gallery: false })
  const modelIds = protectedIdsSql('model', { gallery: false })
  for (const { name, sql } of tables) {
    if (NOT_SCANNED.has(name)) continue
    if (/WITHOUT\s+ROWID/i.test(sql ?? '')) throw new Error('a table without rowid cannot be paged')
    if (name === 'browse_card_cache') {
      const protect = `CASE WHEN (${BROWSE_CARD_EA_CANDIDATE_SQL}) OR version_id IN (${versionIds}) OR model_id IN (${modelIds}) THEN 1 ELSE 0 END`
      await scanRows(db, `card_json AS t, ${protect} AS p`, 'browse_card_cache', markerFilter(['card_json']), onRow)
      continue
    }
    if (name === 'version_video_preview') {
      const columns = ['video_preview_url', 'video_preview_urls_json']
      const earlyAccess = `SELECT version_id FROM browse_card_cache WHERE ${BROWSE_CARD_EA_CANDIDATE_SQL}`
      const protect = `CASE WHEN version_id IN (${versionIds}) OR model_id IN (${modelIds}) OR version_id IN (${earlyAccess}) THEN 1 ELSE 0 END`
      await scanRows(db, `${concatText(columns)} AS t, ${protect} AS p`, 'version_video_preview', markerFilter(columns), onRow)
      continue
    }
    if (ROW_SCOPED.has(name)) continue
    // Protecting tables are read whole: a bare UUID or file name protects too.
    const columns = textColumns(db, name)
    if (!columns.length) continue
    await scanRows(db, `${concatText(columns)} AS t`, quoteName(name), '1', onRow)
  }
  return tokens
}

/** The protected version and model ids (Browse gallery left out), read in one synchronous step. */
function readProtectedIds(db: Database.Database): Set<string> {
  const ids = new Set<string>()
  for (const id of db.prepare(protectedIdsSql('version', { gallery: false })).pluck().all() as unknown[]) ids.add(`v${String(id)}`)
  for (const id of db.prepare(protectedIdsSql('model', { gallery: false })).pluck().all() as unknown[]) ids.add(`m${String(id)}`)
  return ids
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false)
}

async function appendIndexLines(dir: string, lines: IndexLine[]): Promise<void> {
  if (!lines.length) return
  try {
    await appendFile(join(dir, PREVIEW_CACHE_INDEX_FILE), lines.map(({ f, id }) => `${JSON.stringify({ f, id })}\n`).join(''))
  } catch {
    /* the files stay; without a line they are unknown and kept */
  }
}

/**
 * Moves the cache entries of an evicted folder back into previews/ where no file of that name exists now, appends
 * index lines for `ids` (file name → UUID), discards old hover video files of an evicted video-previews/ (never
 * moved back, so video-previews/ is not recreated), then removes the folders left empty (rmdir only: anything
 * else stays). Returns how many files went back.
 */
async function restoreFolder(cacheRoot: string, folder: string, ids?: Map<string, string>): Promise<number> {
  let restored = 0
  for (const sub of CACHE_FOLDERS) {
    const from = join(folder, sub)
    let names: string[]
    try {
      names = await readdir(from)
    } catch {
      continue
    }
    const to = join(cacheRoot, sub)
    const lines: IndexLine[] = []
    for (const name of names) {
      if (!ENTRY_NAME.test(name)) continue
      const target = join(to, name)
      try {
        if (await exists(target)) continue
        await mkdir(to, { recursive: true })
        await rename(join(from, name), target)
        restored++
        const id = ids?.get(name)
        if (id) lines.push({ f: name, id })
      } catch {
        /* it stays in the evicted folder */
      }
    }
    await appendIndexLines(to, lines)
    await rmdir(from).catch(() => {})
  }
  await discardOldVideoFiles(join(folder, OLD_VIDEO_FOLDER))
  await rmdir(folder).catch(() => {})
  if (restored) notePreviewCacheChanged()
  return restored
}

/** Deletes the old hover video cache files (names only) of an evicted video-previews/, then the folder if empty. */
async function discardOldVideoFiles(dir: string): Promise<void> {
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return
  }
  for (const name of names) {
    if (!OLD_VIDEO_ENTRY.test(name)) continue
    try {
      const file = join(dir, name)
      if ((await lstat(file)).isFile()) await unlink(file)
    } catch {
      /* in use: it stays, and the leftover folder with it */
    }
  }
  await rmdir(dir).catch(() => {})
}

/** Cache file name → image UUID for every DB link and the variants the renderer derives from it. */
async function knownNamesFromLinks(links: Set<string>, known: Map<string, string>): Promise<void> {
  let done = 0
  for (const link of links) {
    const id = cacheImageUuid(link)
    if (id) {
      const variants = new Set([link, ...normalizePreviewDisplayUrls([link])])
      const still = civitaiVideoToStillFrameUrl(link)
      if (still) variants.add(still)
      for (const variant of variants) {
        const hash = sha256(variant)
        if (!known.has(`${hash}.jpg`)) known.set(`${hash}.jpg`, id)
        const ext = variant.match(VIDEO_EXT)?.[1]?.toLowerCase()
        if (ext && !known.has(`${hash}.${ext}`)) known.set(`${hash}.${ext}`, id)
      }
    }
    if (++done % PAGE_ROWS === 0) await yieldToLoop()
  }
}

async function rewriteIndexes(cacheRoot: string, listed: CacheEntry[], moved: Set<string>): Promise<void> {
  for (const folder of CACHE_FOLDERS) {
    const folderPath = join(cacheRoot, folder)
    const file = join(folderPath, PREVIEW_CACHE_INDEX_FILE)
    try {
      const lines = await readIndex(folderPath)
      if (!lines.length && !(await stat(file).then(() => true, () => false))) continue
      const present = new Set(listed.filter((e) => e.folder === folder).map((e) => e.name))
      const kept = new Map<string, string>()
      for (const line of lines) {
        if (moved.has(`${folder}/${line.f}`)) continue
        if (!present.has(line.f) && !(await stat(join(folderPath, line.f)).then(() => true, () => false))) continue
        kept.set(line.f, line.id)
      }
      const temporary = `${file}.${process.pid}.tmp`
      await writeFile(temporary, [...kept].map(([f, id]) => `${JSON.stringify({ f, id })}\n`).join(''))
      await rename(temporary, file)
    } catch {
      /* a stale index line only names a missing file */
    }
  }
}

export async function sweepPreviewCache(db: Database.Database, options: PreviewCacheSweepOptions): Promise<PreviewCacheSweepResult> {
  const nowDate = (options.now ?? (() => new Date()))()
  const now = nowDate.getTime()
  const capBytes = options.capBytes ?? PREVIEW_CACHE_CAP_BYTES
  const targetBytes = options.targetBytes ?? PREVIEW_CACHE_TARGET_BYTES
  const idleMs = (options.minIdleDays ?? PREVIEW_CACHE_MIN_IDLE_DAYS) * DAY_MS
  const log = options.log ?? ((): void => {})
  const root = options.cacheRoot

  if (!(await isDirectory(root))) return { status: 'skipped', reason: 'no-root' }
  let pending: string[]
  let entries: CacheEntry[]
  try {
    pending = (await readdir(root, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && e.name.startsWith(PREVIEW_CACHE_EVICTED_PREFIX)).map((e) => join(root, e.name))
    entries = await listEntries(root)
  } catch {
    return { status: 'skipped', reason: 'no-root' }
  }
  if (pending.length) {
    // A crash mid-run or a folder restored from the Recycle Bin: its files go back (unknown → kept).
    if (!options.dryRun) {
      let restored = 0
      for (const folder of pending) restored += await restoreFolder(root, folder)
      if (restored) log(`[preview-cache] Cache limit: ${restored} file(s) from an earlier cache-limit folder were moved back into the cache`)
    }
    return { status: 'skipped', reason: 'pending-folder' }
  }

  const totalBytes = entries.reduce((sum, e) => sum + e.size, 0)
  if (totalBytes <= capBytes) return { status: 'under-cap', totalBytes }
  if (entries.some((e) => e.mtimeMs > now + DAY_MS)) {
    log('[preview-cache] Cache limit skipped: a cache file is dated more than a day ahead of the clock')
    return { status: 'skipped', reason: 'clock' }
  }
  if (entries.every((e) => e.mtimeMs < now - idleMs)) {
    log('[preview-cache] Cache limit skipped: no cache file was used recently (clock jumped ahead or the app was unused)')
    return { status: 'skipped', reason: 'clock' }
  }

  const known = new Map<string, string>()
  let tokens: DbTokens
  let idsBefore: Set<string>
  try {
    idsBefore = readProtectedIds(db)
    for (const folder of CACHE_FOLDERS) {
      for (const line of await readIndex(join(root, folder))) known.set(line.f, line.id)
    }
    tokens = await readDbTokens(db)
    await knownNamesFromLinks(tokens.links, known)
  } catch {
    return { status: 'skipped', reason: 'db-error' }
  }

  const cutoff = now - idleMs
  let protectedCount = 0
  let unknownCount = 0
  const candidates: CacheEntry[] = []
  for (const entry of entries) {
    const id = known.get(entry.name)
    if (!id) unknownCount++
    else if (tokens.uuids.has(id) || tokens.names.has(entry.name)) protectedCount++
    else if (entry.mtimeMs < cutoff) candidates.push(entry)
  }
  candidates.sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name))
  const selected: CacheEntry[] = []
  let remaining = totalBytes
  for (const entry of candidates) {
    if (remaining <= targetBytes) break
    selected.push(entry)
    remaining -= entry.size
  }
  if (options.dryRun) {
    return { status: 'dry-run', selected: selected.map((e) => e.name), protectedCount, unknownCount, totalBytes }
  }
  if (!selected.length) {
    log(`[preview-cache] Cache is ${megabytes(totalBytes)} MB (over the ${megabytes(capBytes)} MB limit) but no file may be removed: ${protectedCount} in use, ${unknownCount} of unknown origin`)
    return { status: 'nothing-evictable', totalBytes, candidates: 0 }
  }

  await options.beforeMove?.(selected.map((e) => e.name))
  try {
    for (const id of readProtectedIds(db)) if (!idsBefore.has(id)) return { status: 'skipped', reason: 'changed' }
  } catch {
    return { status: 'skipped', reason: 'db-error' }
  }
  const folder = join(root, stampName(nowDate))
  const moved = new Set<string>()
  let freedBytes = 0
  for (const entry of selected) {
    const source = join(root, entry.folder, entry.name)
    try {
      const info = await stat(source)
      if (!info.isFile() || info.mtimeMs !== entry.mtimeMs || info.size !== entry.size) continue
      await mkdir(join(folder, entry.folder), { recursive: true })
      await rename(source, join(folder, entry.folder, entry.name))
      moved.add(`${entry.folder}/${entry.name}`)
      freedBytes += entry.size
    } catch {
      /* in use or gone: it stays */
    }
  }
  if (!moved.size) return { status: 'nothing-evictable', totalBytes, candidates: 0 }
  notePreviewCacheChanged()

  try {
    await options.trash(folder)
  } catch (error) {
    // Undo the move; the files keep their index lines (their UUIDs are known in this run).
    const restored = await restoreFolder(root, folder, known)
    log(`[preview-cache] Cache limit: the Recycle Bin refused ${moved.size} file(s) (${megabytes(freedBytes)} MB); ${restored} moved back into the cache: ${errorText(error)}`)
    return { status: 'failed', error: errorText(error), folder, restored }
  }
  await rewriteIndexes(root, entries, moved)
  log(`[preview-cache] Cache limit: ${moved.size} unused Browse preview file(s) (${megabytes(freedBytes)} MB) moved to the Recycle Bin; cache now ${megabytes(totalBytes - freedBytes)} MB`)
  return { status: 'evicted', evicted: moved.size, freedBytes, totalBytes: totalBytes - freedBytes, folder }
}
