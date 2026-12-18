import { app } from 'electron'
import Store from 'electron-store'
import { randomBytes } from 'crypto'
import { readFileSync, statSync } from 'fs'
import { dirname, join } from 'path'
import type {
  ApiKeyCheckOutcome,
  ApiKeyStatus,
  ApiKeyStorageMode,
  AppSettings,
  AppSettingsPublic,
  AppSettingsSave,
  ContentFilter,
  TagFolderRule,
  WatchRule
} from '../shared/types'
import { DEFAULT_SETTINGS, DERIVED_PUBLIC_KEYS, normalizeSettings, sanitizeSettingsPatch, type SettingIssue } from '../shared/settings-schema'
import { normalizeHiddenTags, type TagPolicyOptions } from '../shared/tag-routing'
import { getCheckpointFolder, getLoraFolder, hasAllOutputFolders } from '../shared/utils'
import { applyLaunchAtLogin } from './launch-at-login'
import { SETTINGS_FILE, SETTINGS_STORE_NAME, createSettingsSnapshot } from './data-backup'
import { appearanceFromSettings, type AppearanceBootstrap } from '../shared/appearance'
import type { MaintenanceState } from '../shared/maintenance'
import {
  PERSIST_VIEW_PREFS,
  normalizeStoredViewPrefs,
  normalizeTagDisplayNames,
  type StoredViewPrefs,
  type TagDisplayNames
} from '../shared/persisted-ui'
import {
  API_KEY_STORAGE,
  SCRUB_PLAINTEXT_COPIES,
  isSecureApiKey,
  legacyCopyHoldsKey,
  openSecureApiKey,
  scrubPlaintextKeyCopies,
  sealApiKey,
  type ApiKeyCrypto,
  type SecureApiKey
} from './api-key-store'

// The file is opened on first use (after the startup repair), read once
// into a cache and re-read only when its stamp changes (checked at most every 2 s, and before every write, so a hand
// edit is never overwritten). A file without `settingsVersion` is migrated to v1 once, behind a `settings-migration`
// snapshot, with a minimal write: the four run-once flag migrations, the 3 derived public keys dropped,
// the version stamped. Known keys are normalized in memory only; every save patches just the changed keys onto the
// stored object, so a table mistake never becomes an on-disk change by itself.

// v1 -> v2 seals the API key (`secureApiKey`, `settings.apiKey: ''`) once the OS encryption is ready
// (`installApiKeyCrypto` in whenReady), behind a snapshot that holds the blob. The opened key lives only in
// memory (`getSettings().apiKey`), so the readers and the test stubs of this module do not change.

/** The settings file format this build writes. */
export const SETTINGS_VERSION = 2
/** The v1 format: flag migrations done, derived keys dropped. */
const SETTINGS_V1 = 1
const RESTAT_INTERVAL_MS = 2000

type StoredFile = Record<string, unknown>
interface FileStamp { mtimeMs: number; size: number; ino: number }
type ReadResult =
  | { kind: 'ok'; raw: StoredFile }
  | { kind: 'missing' }
  | { kind: 'unparseable' }
  | { kind: 'error'; code: string }

interface SettingsCache {
  file: string
  /** What the file holds; while a migration waits for its snapshot, the flag-migrated object (in memory only). */
  raw: StoredFile
  view: AppSettings
  tagRules: TagFolderRule[]
  watchRules: WatchRule[]
  stamp: FileStamp | null
  checkedAt: number
  revision: number
  /** The file could not be read at load; defaults in memory, no write of any kind. */
  readOnly: boolean
  /** The snapshot failed; the migration is retried at the next load and no version is stamped. */
  pendingMigration: boolean
  lastWarning: SettingsStorageWarning | null
  loggedUnreadableStamp: string | null
  loggedRefusal: boolean
  loggedWriteFailure: boolean
  loggedMissing: boolean
  /** The last opened blob, by its data (the OS decrypts each blob once). */
  sealed: { data: string; key: string | null } | null
  /** The last Civitai check, for this key value only (memory). */
  keyCheck: { key: string; result: 'ok' | 'rejected' } | null
}

type SettingsStorageWarning = 'storageReadOnly' | 'storageWriteFailed'

/** A renderer save that did not reach the file: the IPC call is rejected. */
export class SettingsNotSavedError extends Error {
  constructor(readonly code: SettingsStorageWarning, why: string) {
    super(`Settings not saved: ${why}`)
    this.name = 'SettingsNotSavedError'
  }
}

let cache: SettingsCache | null = null
let writer: Store<StoredFile> | null = null
/** Random per start: the renderer always applies settings from a new epoch. */
const newEpoch = (): string => randomBytes(8).toString('hex')
let epoch = newEpoch()
let now: () => number = () => Date.now()
let loggedTableIssues = false
const stats = { loads: 0, normalizations: 0, migrations: 0, writes: 0 }
/** Null until whenReady installs safeStorage (status `pending`, nothing is opened or sealed). */
let keyCrypto: ApiKeyCrypto | null = null
let keyStorage: ApiKeyStorageMode = API_KEY_STORAGE
const keyLog = { plain: false, sealFailed: false }
let scrubDone = false
/** Set by bootstrap after the startup repair; only a clean start (no file, no repair) may mark the first run. */
let firstRunAllowed = false
const keyReport: { scrubbed: string[]; failed: string[]; legacyHoldsKey: boolean | null } = { scrubbed: [], failed: [], legacyHoldsKey: null }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const own = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key)

/** Assigns as data, so a hand-edited "__proto__" key never becomes a prototype. */
function setOwn(obj: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

/** Deep copy of JSON data (spread keeps an own "__proto__" key as data). */
function cloneData<V>(value: V): V {
  if (Array.isArray(value)) {
    const copy = value.slice()
    for (let i = 0; i < copy.length; i++) {
      if (typeof copy[i] === 'object' && copy[i] !== null) copy[i] = cloneData(copy[i])
    }
    return copy as V
  }
  if (isPlainObject(value)) {
    const copy: Record<string, unknown> = { ...value }
    for (const key of Object.keys(copy)) {
      const item = copy[key]
      if (typeof item === 'object' && item !== null) copy[key] = cloneData(item)
    }
    return copy as V
  }
  return value
}

/** Error code only: a JSON.parse message can quote file text, so it is never logged (the key may be in it). */
function errorCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code
  if (typeof code === 'string') return code
  return error instanceof Error ? error.name : 'unknown error'
}

function settingsFilePath(): string {
  return join(app.getPath('userData'), SETTINGS_FILE)
}

function statStamp(file: string): FileStamp | null {
  try {
    const stat = statSync(file)
    return { mtimeMs: stat.mtimeMs, size: stat.size, ino: stat.ino }
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null
    throw error
  }
}

const stampKey = (stamp: FileStamp | null): string => (stamp ? `${stamp.mtimeMs}:${stamp.size}:${stamp.ino}` : 'none')

function sameStamp(a: FileStamp | null, b: FileStamp | null): boolean {
  return stampKey(a) === stampKey(b)
}

function readStoredFile(file: string): ReadResult {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    const code = errorCode(error)
    return code === 'ENOENT' ? { kind: 'missing' } : { kind: 'error', code }
  }
  try {
    const parsed: unknown = JSON.parse(text)
    return isPlainObject(parsed) ? { kind: 'ok', raw: parsed } : { kind: 'unparseable' }
  } catch {
    return { kind: 'unparseable' }
  }
}

function storedVersion(raw: StoredFile): number {
  const version = raw.settingsVersion
  return typeof version === 'number' && Number.isInteger(version) && version >= 0 ? version : 0
}

/**
 * The four run-once migrations of the v0 store (electron-store), in its order and with its values. Each sets only the
 * keys it changes (the v0 store also wrote every default). A missing settings object or rule list starts from the
 * defaults, as the electron-store `defaults` of the v0 store did.
 */
function applyFlagMigrations(input: StoredFile): StoredFile {
  const raw: StoredFile = { ...input }
  const settings: Record<string, unknown> = isPlainObject(input.settings) ? { ...input.settings } : cloneData({ ...DEFAULT_SETTINGS })
  let watchRules: unknown[] = Array.isArray(input.watchRules) ? input.watchRules : []
  let rulesChanged = !Array.isArray(input.watchRules)
  if (input.tagRules === undefined) raw.tagRules = []
  if (!input.manualDownloadPolicyV1) {
    settings.scanOnStartup = false
    settings.scanIntervalMinutes = 0
    watchRules = watchRules.map((r) => ({ ...(isPlainObject(r) ? r : {}), autoDownloadNew: false }))
    rulesChanged = true
    raw.manualDownloadPolicyV1 = true
  }
  if (!input.contentFilterAllDefaultV1) {
    const contentFilter = settings.contentFilter ?? DEFAULT_SETTINGS.contentFilter
    if (!contentFilter || contentFilter === 'sfw') settings.contentFilter = 'all'
    watchRules = watchRules.map((r) => {
      const rule = isPlainObject(r) ? r : {}
      return rule.contentFilter === 'all' || rule.contentFilter === 'nsfw' ? r : { ...rule, contentFilter: 'all' }
    })
    rulesChanged = true
    raw.contentFilterAllDefaultV1 = true
  }
  if (!input.backfillCatalogDefaultV1) {
    settings.backfillCatalog = true
    raw.backfillCatalogDefaultV1 = true
  }
  if (!input.nightQueueAllDefaultV1) {
    settings.nightDownloadAll = true
    raw.nightQueueAllDefaultV1 = true
  }
  raw.settings = settings
  if (rulesChanged) raw.watchRules = watchRules
  return raw
}

function withoutDerivedKeys(raw: StoredFile): StoredFile {
  if (!isPlainObject(raw.settings)) return raw
  if (![...DERIVED_PUBLIC_KEYS].some((key) => own(raw.settings as object, key))) return raw
  const settings: Record<string, unknown> = { ...raw.settings }
  for (const key of DERIVED_PUBLIC_KEYS) delete settings[key]
  return { ...raw, settings }
}

/** v0 -> v1: flag migrations, the 3 derived keys dropped, version stamped. Nothing else changes. */
function migrateToV1(input: StoredFile): StoredFile {
  return { ...withoutDerivedKeys(applyFlagMigrations(input)), settingsVersion: SETTINGS_V1 }
}

/**
 * Stored settings normalized through the schema table. Unknown keys come back unchanged in the stored key
 * order, so they survive.
 */
function buildView(storedRaw: unknown): AppSettings {
  stats.normalizations++
  const stored = isPlainObject(storedRaw) ? storedRaw : {}
  const { settings, unknown } = normalizeSettings(stored)
  const out: Record<string, unknown> = { ...DEFAULT_SETTINGS, ...stored }
  for (const key of Object.keys(out)) {
    if (own(settings, key)) out[key] = (settings as unknown as Record<string, unknown>)[key]
    else if (own(unknown, key)) out[key] = unknown[key]
    else delete out[key]
  }
  return cloneData(out) as unknown as AppSettings
}

/** The plain key in the stored settings, trimmed ('' when none). */
function storedPlainKey(raw: StoredFile): string {
  const key = isPlainObject(raw.settings) ? raw.settings.apiKey : undefined
  return typeof key === 'string' ? key.trim() : ''
}

/** A non-empty plain key wins; otherwise the blob is opened, but only once the crypto is installed. */
function applySealedKey(c: SettingsCache): void {
  if (c.view.apiKey || !keyCrypto || c.raw.secureApiKey === undefined) return
  const blob = c.raw.secureApiKey
  const data = isSecureApiKey(blob) ? blob.data : ''
  if (!c.sealed || c.sealed.data !== data) {
    const opened = openSecureApiKey(keyCrypto, blob)
    c.sealed = { data, key: opened.kind === 'ok' ? opened.key : null }
  }
  if (c.sealed.key) c.view.apiKey = c.sealed.key
}

function rebuild(c: SettingsCache): void {
  c.view = buildView(c.raw.settings)
  applySealedKey(c)
  c.tagRules = Array.isArray(c.raw.tagRules) ? cloneData(c.raw.tagRules as TagFolderRule[]) : []
  const rules = Array.isArray(c.raw.watchRules) ? c.raw.watchRules : []
  c.watchRules = rules.map((r) => migrateWatchRule(isPlainObject(r) ? r : {}))
}

function newCache(file: string, raw: StoredFile, stamp: FileStamp | null): SettingsCache {
  return {
    file, raw, stamp, view: DEFAULT_SETTINGS, tagRules: [], watchRules: [], checkedAt: now(), revision: 0,
    readOnly: false, pendingMigration: false, lastWarning: null, loggedUnreadableStamp: null, loggedRefusal: false,
    loggedWriteFailure: false, loggedMissing: false, sealed: null, keyCheck: null
  }
}

/** Writes the whole stored object through electron-store (atomic), then takes the new stamp. */
function writeStored(c: SettingsCache, next: StoredFile): boolean {
  try {
    // No `defaults`: the constructor then never writes anything of its own.
    writer ??= new Store<StoredFile>({ name: SETTINGS_STORE_NAME })
    writer.store = next
  } catch (error) {
    c.lastWarning = 'storageWriteFailed'
    if (!c.loggedWriteFailure) {
      c.loggedWriteFailure = true
      console.warn(`[settings] The settings file could not be written (${errorCode(error)}); the change was not saved`)
    }
    return false
  }
  c.loggedWriteFailure = false
  stats.writes++
  c.raw = next
  rebuild(c)
  try {
    c.stamp = statStamp(c.file)
  } catch {
    c.stamp = null
  }
  c.checkedAt = now()
  c.revision++
  return true
}

function load(): SettingsCache {
  stats.loads++
  // The repair report is used by the first load of this start only.
  const markFirstRun = firstRunAllowed
  firstRunAllowed = false
  const file = settingsFilePath()
  let stamp: FileStamp | null = null
  try {
    stamp = statStamp(file)
  } catch {
    // The read below reports the problem.
  }
  const read = readStoredFile(file)
  if (read.kind === 'error' || read.kind === 'unparseable') {
    const why = read.kind === 'error' ? read.code : 'not valid JSON'
    console.warn(`[settings] The settings file could not be read (${why}); this session runs on default settings and saves nothing`)
    const c = newCache(file, migrateToV1({}), stamp)
    c.readOnly = true
    rebuild(c)
    return c
  }
  if (read.kind === 'missing') {
    // First start: nothing to back up; the file is created at v1 (the v0 store also created it at once).
    stats.migrations++
    const c = newCache(file, {}, null)
    const created = migrateToV1({})
    // A clean start marks the first run in the write that creates the file. A failed write
    // leaves it unmarked (nothing on disk would carry it).
    if (markFirstRun && isPlainObject(created.settings)) created.settings = { ...created.settings, firstRunPending: true }
    if (!writeStored(c, created)) {
      c.raw = applyFlagMigrations({})
      c.pendingMigration = true
      rebuild(c)
    }
    return c
  }
  const c = newCache(file, read.raw, stamp)
  const version = storedVersion(read.raw)
  // A newer version than this build knows is loaded as it is and never lowered; v1 -> v2 is the key step.
  if (version >= SETTINGS_V1) {
    rebuild(c)
    return c
  }
  stats.migrations++
  const pending = (): SettingsCache => {
    c.raw = applyFlagMigrations(read.raw)
    c.pendingMigration = true
    rebuild(c)
    return c
  }
  try {
    createSettingsSnapshot({ userDataDir: dirname(file), fromVersion: version, toVersion: SETTINGS_V1 })
  } catch (error) {
    console.warn(`[settings] Backup before the settings update v${version} -> v${SETTINGS_V1} failed (${errorCode(error)}); ` +
      'the file is not changed now and the update is retried at the next start')
    return pending()
  }
  let current: FileStamp | null = null
  try {
    current = statStamp(file)
  } catch {
    current = null
  }
  if (!sameStamp(current, stamp)) {
    console.warn('[settings] The settings file changed during the settings update; the update is retried at the next start')
    return pending()
  }
  if (!writeStored(c, migrateToV1(read.raw))) return pending()
  return c
}

/**
 * Once per start, names only: keys the table does not know (kept) and stored values the table rejects
 * (shown as the default in memory, never rewritten by themselves).
 */
function logTableIssuesOnce(c: SettingsCache): void {
  if (loggedTableIssues || c.readOnly) return
  loggedTableIssues = true
  const { unknown, issues } = normalizeSettings(isPlainObject(c.raw.settings) ? c.raw.settings : {})
  const names = Object.keys(unknown)
  if (names.length) console.warn(`[settings] Keys not in the settings table (kept unchanged): ${names.join(', ')}`)
  if (issues.length) {
    const list = issues.map((i) => `${i.key} (${i.code}, ${i.action})`).join(', ')
    console.warn(`[settings] Stored values the settings table does not accept, read in memory only as the table says: ${list}`)
  }
}

/** The cache, loaded on first use and re-read when the file's stamp changed (checked at most every 2 s). */
function current(): SettingsCache {
  if (!cache) {
    cache = load()
    logTableIssuesOnce(cache)
    if (keyCrypto) settleKeyForm(cache)
    return cache
  }
  const t = now()
  // A clock set back also re-stats.
  if (t >= cache.checkedAt && t - cache.checkedAt < RESTAT_INTERVAL_MS) return cache
  cache.checkedAt = t
  // A read-only session stays read-only until the next start: the renderer holds a draft of the
  // defaults, and swapping the real settings in under it would let its next full save overwrite them.
  if (cache.readOnly) return cache
  let stamp: FileStamp | null
  try {
    stamp = statStamp(cache.file)
  } catch {
    return cache
  }
  if (stamp === null) {
    if (cache.stamp !== null && !cache.loggedMissing) {
      cache.loggedMissing = true
      console.warn('[settings] The settings file is gone; the settings stay in memory and the next save writes them back')
    }
    return cache
  }
  cache.loggedMissing = false
  if (!sameStamp(stamp, cache.stamp)) reload(cache, stamp)
  return cache
}

/** Re-reads an externally changed file. Unreadable content (an editor mid-save) keeps the cache; logged once. */
function reload(c: SettingsCache, stamp: FileStamp): boolean {
  const read = readStoredFile(c.file)
  if (read.kind !== 'ok') {
    const key = stampKey(stamp)
    if (c.loggedUnreadableStamp !== key) {
      c.loggedUnreadableStamp = key
      const why = read.kind === 'error' ? read.code : read.kind === 'missing' ? 'ENOENT' : 'not valid JSON'
      console.warn(`[settings] The settings file changed on disk but cannot be read (${why}); keeping the settings in memory`)
    }
    return false
  }
  c.loggedUnreadableStamp = null
  c.raw = c.pendingMigration ? applyFlagMigrations(read.raw) : read.raw
  c.stamp = stamp
  rebuild(c)
  c.revision++
  return true
}

function refuse(c: SettingsCache, why: string): { code: SettingsStorageWarning; why: string } {
  c.lastWarning = 'storageReadOnly'
  if (!c.loggedRefusal) {
    c.loggedRefusal = true
    console.warn(`[settings] Settings not saved: ${why}`)
  }
  return { code: 'storageReadOnly', why }
}

/**
 * What a save does when the file cannot take it: `throw` (renderer saves: the IPC call is rejected, so no caller
 * acts on rules or settings that were never stored) or `memory` (main-process state flips such as Night mode off:
 * the running app follows them for this session; the file is not touched).
 */
type OnNotSaved = 'throw' | 'memory'

/** Every write: stat first, reload a changed file before the patch, never overwrite content that cannot be read. */
function commit(mutate: (raw: StoredFile) => StoredFile, onNotSaved: OnNotSaved): void {
  const c = current()
  const notSaved = (failure: { code: SettingsStorageWarning; why: string }): void => {
    if (onNotSaved === 'throw') throw new SettingsNotSavedError(failure.code, failure.why)
    c.raw = mutate(c.raw)
    rebuild(c)
    c.revision++
  }
  if (c.readOnly) return notSaved(refuse(c, 'the settings file could not be read at startup'))
  let stamp: FileStamp | null
  try {
    stamp = statStamp(c.file)
  } catch (error) {
    return notSaved(refuse(c, `the settings file cannot be checked (${errorCode(error)})`))
  }
  // A deleted file (stamp null) is written back from the cache.
  if (stamp !== null && !sameStamp(stamp, c.stamp) && !reload(c, stamp)) {
    return notSaved(refuse(c, 'the file changed on disk and cannot be read; it was not overwritten'))
  }
  let next = mutate(c.raw)
  // Derived keys a reverted build wrote back are dropped by the next write (not before the migration).
  if (!c.pendingMigration && storedVersion(next) >= SETTINGS_V1) next = withoutDerivedKeys(next)
  next = keyFormForWrite(c, next)
  if (!writeStored(c, next)) return notSaved({ code: 'storageWriteFailed', why: 'the settings file could not be written' })
  c.lastWarning = null
  c.loggedRefusal = false
}

// ---- The key form on disk -------------------------------------------------------------------------------------

/** electron-store's on-disk format, for the sealed snapshot text. */
const storedText = (raw: StoredFile): string => JSON.stringify(raw, undefined, '\t')

function sealOrNull(key: string): SecureApiKey | null {
  if (!keyCrypto || !keyCrypto.available()) {
    if (!keyLog.plain) {
      keyLog.plain = true
      console.warn('[settings] Windows encryption is not ready yet (or its key is not saved yet); the API key stays stored as plain text and is encrypted at a later start')
    }
    return null
  }
  try {
    return sealApiKey(keyCrypto, key)
  } catch (error) {
    if (!keyLog.sealFailed) {
      keyLog.sealFailed = true
      console.warn(`[settings] The API key could not be encrypted (${errorCode(error)}); it stays stored as plain text`)
    }
    return null
  }
}

/** Every write in protected mode seals a plain key it carries (a new key, a hand edit); plain mode drops a stale blob. */
function keyFormForWrite(c: SettingsCache, next: StoredFile): StoredFile {
  if (!keyCrypto || !isPlainObject(next.settings)) return next
  const plain = storedPlainKey(next)
  if (!plain) return next
  if (keyStorage === 'plain') {
    if (next.secureApiKey === undefined) return next
    const { secureApiKey: _stale, ...rest } = next
    return rest
  }
  const sealed = sealOrNull(plain)
  if (!sealed) return next
  c.sealed = { data: sealed.data, key: plain }
  return { ...next, settings: { ...next.settings, apiKey: '' }, secureApiKey: sealed }
}

interface KeyFormPlan {
  next: StoredFile
  /** The snapshot text (the file with the key sealed); undefined = a byte copy. */
  snapshot?: string
  /** The key a sealed write must give back when read from disk. */
  sealedKey?: string
}

/** What this start writes so the file holds the key in the chosen form at v2; null = nothing to write. */
function keyFormPlan(c: SettingsCache, version: number): KeyFormPlan | null {
  const raw = c.raw
  const settings: Record<string, unknown> = isPlainObject(raw.settings) ? raw.settings : {}
  const plain = storedPlainKey(raw)
  const stamped = (obj: StoredFile): StoredFile => ({ ...obj, settingsVersion: SETTINGS_VERSION })
  if (keyStorage === 'protected') {
    if (plain) {
      // Encryption unavailable (or a failed round trip): keep the plain key and the version; retried next start.
      const sealed = sealOrNull(plain)
      if (!sealed) return null
      const sealedFile: StoredFile = { ...raw, settings: { ...settings, apiKey: '' }, secureApiKey: sealed }
      c.sealed = { data: sealed.data, key: plain }
      return { next: stamped(sealedFile), snapshot: storedText(sealedFile), sealedKey: plain }
    }
    return version < SETTINGS_VERSION ? { next: stamped(raw) } : null
  }
  // Storage mode 'plain': a readable blob is written back as plain text; an unreadable one is kept.
  if (!plain && isSecureApiKey(raw.secureApiKey) && c.sealed?.key) {
    const { secureApiKey: _sealed, ...rest } = raw
    return { next: stamped({ ...rest, settings: { ...settings, apiKey: c.sealed.key } }) }
  }
  return version < SETTINGS_VERSION ? { next: stamped(raw) } : null
}

function applyKeyForm(c: SettingsCache, version: number, plan: KeyFormPlan): boolean {
  const stampBefore = c.stamp
  try {
    createSettingsSnapshot({
      userDataDir: dirname(c.file), fromVersion: version, toVersion: SETTINGS_VERSION, content: plan.snapshot,
      meta: plan.snapshot !== undefined ? { apiKey: 'sealed' } : undefined
    })
  } catch (error) {
    console.warn(`[settings] Backup before the settings update v${version} -> v${SETTINGS_VERSION} failed (${errorCode(error)}); ` +
      'the file is not changed now and the update is retried at the next start')
    return false
  }
  let now: FileStamp | null = null
  try {
    now = statStamp(c.file)
  } catch {
    now = null
  }
  if (!sameStamp(now, stampBefore)) {
    console.warn('[settings] The settings file changed during the settings update; the update is retried at the next start')
    return false
  }
  return writeStored(c, plan.next)
}

/** The file on disk holds no plain key and its blob opens to the key in memory (checked before copies are scrubbed). */
function sealedOnDisk(c: SettingsCache): boolean {
  const key = c.view.apiKey
  if (!keyCrypto || !key) return false
  const read = readStoredFile(c.file)
  if (read.kind !== 'ok' || storedPlainKey(read.raw)) return false
  const opened = openSecureApiKey(keyCrypto, read.raw.secureApiKey)
  return opened.kind === 'ok' && opened.key === key
}

/**
 * Removes the plain-text key from old settings copies (`SCRUB_PLAINTEXT_COPIES`, default: on). Once per start, only
 * when the blob this start read from the file opened (so it was sealed by an earlier start and survived a restart:
 * the OS key is on disk) and the file still holds it. The first start that seals the key does not scrub; the next
 * one scrubs. The legacy folder is only reported.
 */
function scrubCopiesOnce(c: SettingsCache, openedFromEarlierStart: boolean): void {
  if (scrubDone || !SCRUB_PLAINTEXT_COPIES || keyStorage !== 'protected' || !openedFromEarlierStart || !sealedOnDisk(c)) return
  scrubDone = true
  const userData = dirname(c.file)
  const result = scrubPlaintextKeyCopies(userData)
  keyReport.scrubbed = result.scrubbed
  keyReport.failed = result.failed
  if (result.scrubbed.length) {
    console.warn(`[settings] The plain-text API key was removed from ${result.scrubbed.length} old settings copies (backups, damaged-file copies)`)
  }
  if (result.failed.length) {
    console.warn(`[settings] ${result.failed.length} old settings copies could not be rewritten and may still hold the API key: ${result.failed.join(', ')}`)
  }
  keyReport.legacyHoldsKey = legacyCopyHoldsKey(userData)
  if (keyReport.legacyHoldsKey) {
    console.warn('[settings] The old app folder civitai-swarm-downloader next to the app data folder holds the API key as plain text; the app does not change it')
  }
}

/** With the crypto installed: open the blob, bring the file to v2 in the chosen key form, then scrub old copies. */
function settleKeyForm(c: SettingsCache): void {
  const hadKey = Boolean(c.view.apiKey)
  rebuild(c)
  if (Boolean(c.view.apiKey) !== hadKey) c.revision++
  if (c.readOnly || c.pendingMigration) return
  const blob = c.raw.secureApiKey
  const openedFromEarlierStart =
    !storedPlainKey(c.raw) && isSecureApiKey(blob) && c.sealed?.data === blob.data && c.sealed.key !== null
  const version = storedVersion(c.raw)
  if (version > SETTINGS_VERSION) return
  const plan = keyFormPlan(c, version)
  if (plan) applyKeyForm(c, version, plan)
  scrubCopiesOnce(c, openedFromEarlierStart)
}

/**
 * Called once in whenReady before initIpc (safeStorage is usable after `ready`); before that the status is
 * `pending`. Tests pass a fake.
 */
export function installApiKeyCrypto(crypto: ApiKeyCrypto | null): void {
  keyCrypto = crypto
  if (cache && crypto) settleKeyForm(cache)
}

/** Memory only. Never opens the store. */
export function getApiKeyStatus(): ApiKeyStatus {
  const c = cache
  if (!c || !keyCrypto) return 'pending'
  const key = c.view.apiKey
  if (!key) return c.raw.secureApiKey !== undefined ? 'unreadable' : 'none'
  const check = c.keyCheck?.key === key ? c.keyCheck.result : null
  if (check === 'rejected') return 'rejected'
  if (storedPlainKey(c.raw)) return 'plain'
  return check === 'ok' ? 'ok' : 'unverified'
}

/** The result of a Civitai `/me` check for this key value; other outcomes (429, network) leave the status as is. */
export function recordApiKeyCheck(apiKey: string, outcome: ApiKeyCheckOutcome): void {
  const c = cache
  if (!c || !apiKey || c.view.apiKey !== apiKey) return
  if (outcome !== 'ok' && outcome !== 'rejected') return
  const before = getApiKeyStatus()
  c.keyCheck = { key: apiKey, result: outcome }
  if (getApiKeyStatus() !== before) c.revision++
}

/** Remove key: blob, plain key, username and tier deleted in one write. */
export function removeApiKey(): { settings: AppSettings; notSaved: SettingsNotSavedError | null } {
  try {
    commit((raw) => {
      const { secureApiKey: _removed, ...rest } = raw
      const settings: Record<string, unknown> = isPlainObject(raw.settings) ? { ...raw.settings } : {}
      setOwn(settings, 'apiKey', '')
      delete settings.civitaiUsername
      delete settings.civitaiUserTier
      return { ...rest, settings }
    }, 'throw')
  } catch (error) {
    if (!(error instanceof SettingsNotSavedError)) throw error
    return { settings: getSettings(), notSaved: error }
  }
  const c = current()
  c.keyCheck = null
  c.sealed = null
  return { settings: getSettings(), notSaved: null }
}

const sameValue = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b)

/** Patches only the keys that differ between `before` and `next` onto the stored settings object. */
function commitSettings(before: AppSettings, next: AppSettings, onNotSaved: OnNotSaved): void {
  const a = before as unknown as Record<string, unknown>
  const b = next as unknown as Record<string, unknown>
  const changed = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => !sameValue(a[key], b[key]))
  if (changed.length === 0) return
  commit((raw) => {
    const settings: Record<string, unknown> = isPlainObject(raw.settings) ? { ...raw.settings } : {}
    for (const key of changed) {
      if (b[key] === undefined) delete settings[key]
      else setOwn(settings, key, cloneData(b[key]))
    }
    return { ...raw, settings }
  }, onNotSaved)
}

export function getSettings(): AppSettings {
  return cloneData(current().view)
}

/**
 * The stored key for log redaction. Never opens the store (a log line during the startup repair must not read a
 * damaged file): before the first load nothing holds the key, so there is nothing to redact.
 */
export function peekApiKeyForRedaction(): string {
  const key = cache?.view.apiKey
  return typeof key === 'string' ? key : ''
}

interface SettingsStorageState {
  readOnly: boolean
  pendingMigration: boolean
  lastWarning: SettingsStorageWarning | null
  revision: number
}

/**
 * Bootstrap reports the startup repair outcome before anything opens the store. Only `missing`
 * (no settings file and no repair) lets the first load that finds no file mark the first run (`firstRunPending`);
 * `restored`, `defaults` (a reset file of an existing profile), `unreadable` and `ok` never do. Does not open the store.
 */
export function noteSettingsRepairOutcome(outcome: string): void {
  firstRunAllowed = outcome === 'missing'
}

/** For the save contract: whether saves reach the file. Does not open the store. */
export function getSettingsStorageState(): SettingsStorageState {
  return {
    readOnly: cache?.readOnly ?? false,
    pendingMigration: cache?.pendingMigration ?? false,
    lastWarning: cache?.lastWarning ?? null,
    revision: cache?.revision ?? 0
  }
}

/** Test-only: a restart without a new process. */
export const settingsStoreTestHooks = {
  reset(): void {
    cache = null
    writer = null
    epoch = newEpoch()
    now = () => Date.now()
    stats.loads = 0
    stats.normalizations = 0
    stats.migrations = 0
    stats.writes = 0
    loggedTableIssues = false
    keyCrypto = null
    keyStorage = API_KEY_STORAGE
    keyLog.plain = false
    keyLog.sealFailed = false
    scrubDone = false
    keyReport.scrubbed = []
    keyReport.failed = []
    keyReport.legacyHoldsKey = null
    firstRunAllowed = false
  },
  setClock(clock: (() => number) | null): void {
    now = clock ?? (() => Date.now())
  },
  /** The key storage switch (`API_KEY_STORAGE`) for one test run. */
  setApiKeyStorage(mode: ApiKeyStorageMode): void {
    keyStorage = mode
  },
  /** The copy scrub result of this start: relative file names and yes/no only. */
  apiKeyReport: (): typeof keyReport => ({ ...keyReport, scrubbed: [...keyReport.scrubbed], failed: [...keyReport.failed] }),
  stats: (): typeof stats => ({ ...stats }),
  status: (): SettingsStorageState => getSettingsStorageState()
}

/** Ban list wins over pause for the same tag (both lists already normalized by the schema). */
function applyBanOverPause(next: AppSettings): void {
  next.bannedTags = normalizeHiddenTags(next.bannedTags ?? [])
  next.hiddenTags = normalizeHiddenTags(next.hiddenTags ?? []).filter(
    (h) => !next.bannedTags.some((b) => b.toLowerCase() === h.toLowerCase())
  )
}

/**
 * Main-process save: renderer and main keys, values through the schema; only changed keys written.
 * When the file cannot take it, the change holds in memory for this session only (never throws).
 */
export function saveSettings(partial: Partial<AppSettings>): AppSettings {
  const before = getSettings()
  const { patch } = sanitizeSettingsPatch(partial, 'main')
  const next = { ...before, ...patch, domain: 'red' as const }
  applyBanOverPause(next)
  commitSettings(before, next, 'memory')
  return getSettings()
}

export function getAppearanceBootstrap(): AppearanceBootstrap {
  return appearanceFromSettings(getSettings())
}

export function toPublicSettings(settings: AppSettings): AppSettingsPublic {
  const migrated = migrateOutputFolderSettings(settings)
  const { apiKey: _key, defaultOutputFolder: _legacyRoot, ...rest } = migrated
  const legacy = migrated as AppSettings & { includeNsfw?: boolean }
  const contentFilter: ContentFilter =
    migrated.contentFilter === 'all' || migrated.contentFilter === 'sfw' || migrated.contentFilter === 'nsfw'
      ? migrated.contentFilter
      : legacy.includeNsfw
        ? 'all'
        : 'all'
  const loraOutputFolder = migrated.loraOutputFolder.trim()
  const checkpointOutputFolder = migrated.checkpointOutputFolder.trim()
  return {
    ...rest,
    contentFilter,
    backfillCatalog: migrated.backfillCatalog !== false,
    loraOutputFolder,
    checkpointOutputFolder,
    loraFolder: loraOutputFolder,
    checkpointFolder: checkpointOutputFolder,
    hasApiKey: Boolean(migrated.apiKey),
    civitaiUsername: migrated.civitaiUsername,
    civitaiUserTier: migrated.civitaiUserTier,
    // Memory only, from the cache state at the time of the call; never opens the store.
    settingsRevision: cache?.revision ?? 0,
    settingsEpoch: epoch,
    settingsReadOnly: cache?.readOnly ?? false,
    apiKeyStatus: getApiKeyStatus(),
    apiKeyStorage: keyStorage
  }
}

function migrateOutputFolderSettings(raw: AppSettings): AppSettings {
  let loraOutputFolder = raw.loraOutputFolder ?? ''
  let checkpointOutputFolder = raw.checkpointOutputFolder ?? ''
  if (!loraOutputFolder.trim() && !checkpointOutputFolder.trim() && raw.defaultOutputFolder?.trim()) {
    loraOutputFolder = getLoraFolder(raw.defaultOutputFolder)
    checkpointOutputFolder = getCheckpointFolder(raw.defaultOutputFolder)
  }
  return { ...raw, loraOutputFolder, checkpointOutputFolder }
}

export function outputFoldersConfigured(): boolean {
  const s = migrateOutputFolderSettings(getSettings())
  return hasAllOutputFolders(s.loraOutputFolder, s.checkpointOutputFolder)
}

function migrateContentFilter(raw: Record<string, unknown>): ContentFilter {
  if (raw.contentFilter === 'all' || raw.contentFilter === 'sfw' || raw.contentFilter === 'nsfw') {
    return raw.contentFilter
  }
  return 'all'
}

/** A stored (or imported) Browse rule -> a WatchRule, as every read normalizes it. */
export function migrateWatchRule(raw: Record<string, unknown>): WatchRule {
  const modelIdRaw = raw.modelId
  const modelId =
    typeof modelIdRaw === 'number' && modelIdRaw > 0
      ? modelIdRaw
      : typeof modelIdRaw === 'string' && /^\d+$/.test(modelIdRaw)
        ? Number(modelIdRaw)
        : undefined
  return {
    id: String(raw.id ?? ''),
    name: String(raw.name ?? 'Rule'),
    enabled: raw.enabled !== false,
    query: String(raw.query ?? ''),
    baseModels: String(raw.baseModels ?? raw.baseModel ?? ''),
    modelType: (raw.modelType as WatchRule['modelType']) ?? 'LORA',
    contentFilter: migrateContentFilter(raw),
    autoDownloadNew: false,
    modelId,
    username: raw.username ? String(raw.username) : undefined,
    sort:
      raw.sort === 'Most Downloaded' || raw.sort === 'Highest Rated' || raw.sort === 'Newest'
        ? raw.sort
        : undefined,
    period:
      raw.period === 'Year' || raw.period === 'Month' || raw.period === 'AllTime'
        ? raw.period
        : undefined,
    checkpointType:
      raw.checkpointType === 'Standard' ||
      raw.checkpointType === 'Trained' ||
      raw.checkpointType === 'Merge'
        ? raw.checkpointType
        : undefined
  }
}

/**
 * Save from renderer; empty/missing apiKey keeps the stored key. Only changed keys are written. Throws
 * `SettingsNotSavedError` when the file cannot take the change (read-only session, unreadable, write failed).
 */
export function saveSettingsFromUi(partial: AppSettingsSave): AppSettings {
  const outcome = saveSettingsFromUiResult(partial)
  if (outcome.notSaved) throw outcome.notSaved
  applyLaunchAtLogin(outcome.settings.launchAtLogin)
  return outcome.settings
}

/** What a renderer save did; the IPC handler turns it into `{ settings, warnings }` and the effects. */
interface SettingsUiSaveOutcome {
  previous: AppSettings
  /** The settings after the save (the unchanged cache when `notSaved`). */
  settings: AppSettings
  /** Keys whose value differs between `previous` and `settings`; empty for a no-op or a refused save. */
  changedKeys: (keyof AppSettings)[]
  /** Schema issues of the patch (key and code, never the value). */
  issues: SettingIssue[]
  /** Set when the change did not reach the file; nothing changed in memory either. */
  notSaved: SettingsNotSavedError | null
}

function changedSettingKeys(a: AppSettings, b: AppSettings): (keyof AppSettings)[] {
  const x = a as unknown as Record<string, unknown>
  const y = b as unknown as Record<string, unknown>
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((key) => !sameValue(x[key], y[key])) as (keyof AppSettings)[]
}

/**
 * Renderer save without the throw and without effects (the handler runs them, key-gated): empty/missing apiKey
 * keeps the stored key, only changed keys are written.
 */
export function saveSettingsFromUiResult(partial: AppSettingsSave): SettingsUiSaveOutcome {
  const previous = getSettings()
  const { apiKey, ...rest } = partial ?? {}
  // Whitelist: only renderer keys; derived, legacy, main-only, file-only and unknown keys are dropped,
  // numbers are clamped by the schema (downloadConcurrency 1-6 as the Settings slider).
  const { patch, issues } = sanitizeSettingsPatch(rest, 'renderer')
  const next: AppSettings = { ...previous, ...patch, domain: 'red' }
  if (typeof apiKey === 'string' && apiKey.trim()) {
    next.apiKey = apiKey.trim()
  }
  // nightDownloadAll is legacy; switching Night mode on still sets it, as App.setNightMode did.
  if (patch.nightMode === true && previous.nightMode !== true) {
    next.nightDownloadAll = true
  }
  applyBanOverPause(next)
  try {
    commitSettings(previous, next, 'throw')
  } catch (error) {
    if (!(error instanceof SettingsNotSavedError)) throw error
    return { previous, settings: getSettings(), changedKeys: [], issues, notSaved: error }
  }
  const settings = getSettings()
  return { previous, settings, changedKeys: changedSettingKeys(previous, settings), issues, notSaved: null }
}

export function getTagRules(): TagFolderRule[] {
  return cloneData(current().tagRules)
}

export function saveTagRules(rules: TagFolderRule[]): TagFolderRule[] {
  commit((raw) => ({ ...raw, tagRules: cloneData(rules) }), 'throw')
  return rules
}

/** `saveTagRules` without the throw; on a refusal `rules` are the stored (unchanged) ones. */
export function saveTagRulesResult(rules: TagFolderRule[]): { rules: TagFolderRule[]; notSaved: SettingsStorageWarning | null } {
  try {
    return { rules: saveTagRules(rules), notSaved: null }
  } catch (error) {
    if (!(error instanceof SettingsNotSavedError)) throw error
    return { rules: getTagRules(), notSaved: error.code }
  }
}

export function getWatchRules(): WatchRule[] {
  return cloneData(current().watchRules)
}

/** Whether crawl / scheduled scan may auto-start the download queue. Manual Start always works. */
export function shouldCrawlAutoDownload(): boolean {
  return getSettings().crawlAutoDownload !== false
}

/** Whether crawl/scan may auto-add models to the download queue. */
export function shouldAutoQueue(): boolean {
  return getSettings().manualQueueMode !== true
}

/** Options for pause/ban checks — high-priority Tag Folders bypass when enabled. */
export function getTagPolicyOptions(): TagPolicyOptions {
  const s = getSettings()
  return {
    highPriorityBypass: s.allowHighPriorityTagBypass === true,
    tagRules: getTagRules()
  }
}

/**
 * Whether newer versions of owned models may auto-enter the download queue.
 * Off → New Versions tab for manual approve / Ban / Dismiss.
 */
export function shouldAutoDownloadNewVersions(): boolean {
  return getSettings().autoDownloadNewVersions === true
}

/**
 * Legacy flag: Harvest used to skip models without a library/Tags “used” tag.
 * Always false now — every Browse match is eligible for the download queue
 * (blocked/hidden tags still skipped). Folder routing is separate from queueing.
 */
export function crawlRequireTagMatch(): boolean {
  return false
}

export function saveWatchRules(rules: WatchRule[]): WatchRule[] {
  commit((raw) => ({ ...raw, watchRules: cloneData(rules) }), 'throw')
  return rules
}

/** `saveWatchRules` without the throw; on a refusal `rules` are the stored (unchanged) ones. */
export function saveWatchRulesResult(rules: WatchRule[]): { rules: WatchRule[]; notSaved: SettingsStorageWarning | null } {
  try {
    return { rules: saveWatchRules(rules), notSaved: null }
  } catch (error) {
    if (!(error instanceof SettingsNotSavedError)) throw error
    return { rules: getWatchRules(), notSaved: error.code }
  }
}

/** The top-level `maintenanceState` (hash verify cursor). Not a setting; an invalid value reads as none. */
export function getMaintenanceState(): MaintenanceState {
  const raw = current().raw.maintenanceState
  if (!raw || typeof raw !== 'object') return {}
  const hash = (raw as Record<string, unknown>).hashVerify as Record<string, unknown> | undefined
  const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0
  if (!hash || typeof hash !== 'object' || !count(hash.afterVersionId) || !count(hash.checked) || !count(hash.total) ||
    typeof hash.updatedAt !== 'string') return {}
  return { hashVerify: { afterVersionId: hash.afterVersionId, checked: hash.checked, total: hash.total, updatedAt: hash.updatedAt } }
}

/** Kept in memory for the session when the file cannot take it (the cursor is not worth a failed action). */
export function saveMaintenanceState(state: MaintenanceState): void {
  commit((raw) => ({ ...raw, maintenanceState: cloneData(state) }), 'memory')
}

/**
 * The top-level `tagDisplayNames` next to `tagRules`. `null` = never stored, so the renderer may
 * import its old localStorage map once; an invalid stored value reads as an empty map (no second import).
 */
export function getTagDisplayNames(): TagDisplayNames | null {
  const raw = current().raw
  if (!Object.prototype.hasOwnProperty.call(raw, 'tagDisplayNames')) return null
  return normalizeTagDisplayNames(raw.tagDisplayNames)
}

/** Renderer saves (like Tag Folders): on a refusal `names` are the stored (unchanged) ones. */
export function saveTagDisplayNamesResult(names: unknown): { names: TagDisplayNames; notSaved: SettingsStorageWarning | null } {
  const next = normalizeTagDisplayNames(names)
  try {
    commit((raw) => ({ ...raw, tagDisplayNames: next }), 'throw')
    return { names: cloneData(next), notSaved: null }
  } catch (error) {
    if (!(error instanceof SettingsNotSavedError)) throw error
    return { names: getTagDisplayNames() ?? {}, notSaved: error.code }
  }
}

/**
 * The top-level `viewPrefs` (Library, Browse, Missing, Updates), read once at boot. With the flag off
 * a stored value is ignored and removed here (`memory`: a refused removal is retried at the next load).
 */
export function getViewPrefs(persist: boolean = PERSIST_VIEW_PREFS): StoredViewPrefs | null {
  const raw = current().raw
  if (!persist) {
    if (Object.prototype.hasOwnProperty.call(raw, 'viewPrefs')) {
      commit((r) => {
        const { viewPrefs: _drop, ...rest } = r
        return rest
      }, 'memory')
    }
    return null
  }
  return normalizeStoredViewPrefs(raw.viewPrefs)
}

/** View prefs are not worth a failed action: a refused write keeps them in memory for the session. */
export function saveViewPrefs(prefs: unknown, persist: boolean = PERSIST_VIEW_PREFS): void {
  if (!persist) return
  const next = normalizeStoredViewPrefs(prefs)
  if (!next) return
  if (JSON.stringify(next) === JSON.stringify(normalizeStoredViewPrefs(current().raw.viewPrefs))) return
  commit((raw) => ({ ...raw, viewPrefs: next }), 'memory')
}

export function getDataDir(): string {
  return app.getPath('userData')
}
