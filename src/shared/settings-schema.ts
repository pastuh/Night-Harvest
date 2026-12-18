// One table defines every AppSettings key — default, type, range, writer and the
// UI metadata. Main normalizes stored settings and whitelists saves through it. Pure: no electron, no store.
import type { AppSettings } from './types' // type-only: no runtime cycle with types.ts
import { DEFAULT_ACTIVITY_LOG_VERBOSITY } from './activity-log-policy'
import { normalizeLocale } from './locale'
import { clampGridSizePx, DEFAULT_GALLERY_GRID_MIN_PX, DEFAULT_QUEUE_GRID_MIN_PX } from './grid-size'
import { normalizeHiddenTags } from './tag-routing'
import { getCheckpointFolder, getLoraFolder } from './utils'
import { normalizeResultsDisplayMode, normalizeResultsPageSize } from './results-display'

export type SettingSection = 'general' | 'account' | 'storage' | 'harvest' | 'browseLibrary'
  | 'system' | 'maintenance' | 'optimization' | 'none'
export type SettingApplies = 'live' | 'nextScan' | 'newDownloads' | 'nextStart' | 'none'
/** renderer: settings:save may write it; main: main-process code only; file: hand edit only */
type SettingWriter = 'renderer' | 'main' | 'file'

interface SpecMeta {
  section: SettingSection
  order: number
  /** i18n key; none = no generic Settings row */
  labelKey?: string
  /** i18n key; row in the Help reference */
  helpKey?: string
  applies: SettingApplies
  writer: SettingWriter
  exportable: boolean
  resettable: boolean
  /** never logged, exported or sent to the renderer */
  secret?: true
  /** Legacy row, kept: not writable from the renderer, not exported, no row */
  legacy?: true
  /** Read by the scheduler or its start check although `applies` is not 'nextScan' (SETTINGS_EFFECTS) */
  scheduler?: true
}

type NormalizeIssue = 'type' | 'range' | 'enum'
type Normalized<V> = { value: V; issue?: NormalizeIssue }

type BooleanKind = { type: 'boolean' }
type IntKind = { type: 'int'; min: number; max: number; belowMin: 'clamp' | 'default' }
type EnumKind<V> = { type: 'enum'; values: readonly V[] }
type StringKind = { type: 'string'; trim: boolean }
type TagsKind = { type: 'tags' }
type IdsKind = { type: 'ids' }
type CustomKind<V> = { type: 'custom'; normalize: (raw: unknown) => Normalized<V> }

/** Ties the row `type` to the AppSettings value type. `C`: what a custom normalizer may return. */
type KindFor<V, C> = [V] extends [boolean] ? BooleanKind | CustomKind<C>
  : [V] extends [number] ? (number extends V ? IntKind : never) | CustomKind<C>
  : [V] extends [string] ? (string extends V ? StringKind : EnumKind<V>) | CustomKind<C>
  : [V] extends [readonly string[]] ? TagsKind | CustomKind<C>
  : [V] extends [readonly number[]] ? IdsKind | CustomKind<C>
  : CustomKind<C>

/** Optional AppSettings keys have no default (absent stays absent). Array defaults are readonly and cloned. */
type DefaultFor<V, Optional extends boolean> = Optional extends true
  ? { optional: true; default?: never }
  : { optional?: never; default: V extends readonly (infer E)[] ? readonly E[] : V }

export type SettingSpec<V, Optional extends boolean = false> =
  SpecMeta & KindFor<V, Optional extends true ? V | undefined : V> & DefaultFor<V, Optional>
type IsOptional<K extends keyof AppSettings> = object extends Pick<AppSettings, K> ? true : false

/** `-?`: adding a key to AppSettings without a row is a compile error. */
export type SettingsSchema = {
  [K in keyof AppSettings]-?: SettingSpec<NonNullable<AppSettings[K]>, IsOptional<K>>
}

/** Values of AppSettings[K] that an enum row does not list (never = complete). */
export type EnumGaps<S> = {
  [K in keyof S & keyof AppSettings]: S[K] extends { type: 'enum'; values: readonly (infer U)[] }
    ? Exclude<NonNullable<AppSettings[K]>, U>
    : never
}[keyof S & keyof AppSettings]
/** `true` only when every enum row covers its whole union; otherwise the missing values. */
export type NoEnumGaps<S> = [EnumGaps<S>] extends [never] ? true : EnumGaps<S>

const gridSize = (fallback: number) => (raw: unknown): Normalized<number> => {
  const value = clampGridSizePx((raw ?? fallback) as number)
  return value === raw || raw === undefined ? { value } : { value, issue: typeof raw === 'number' ? 'range' : 'type' }
}

const viaNormalizer = <V>(normalize: (raw: unknown) => V) => (raw: unknown): Normalized<V> => {
  const value = normalize(raw)
  return value === raw || raw === undefined ? { value } : { value, issue: 'enum' }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Per-topic overrides: keep the boolean entries only. */
function normalizeActivityLogTopics(raw: unknown): Normalized<AppSettings['activityLogTopics']> {
  if (!isPlainObject(raw)) return { value: undefined, issue: 'type' }
  const out: Record<string, boolean> = {}
  let dropped = false
  for (const [topic, on] of Object.entries(raw)) {
    if (typeof on === 'boolean') out[topic] = on
    else dropped = true
  }
  return dropped ? { value: out, issue: 'type' } : { value: out }
}

const renderer = { writer: 'renderer', exportable: true, resettable: true } as const
const folder = { writer: 'renderer', exportable: true, resettable: false } as const
const legacy = { legacy: true, section: 'none', order: 0, applies: 'none', exportable: false, resettable: false } as const

export const SETTINGS_SCHEMA = {
  apiKey: { type: 'string', default: '', trim: false, secret: true, section: 'account', order: 10,
    labelKey: 'settings.fields.apiKey', helpKey: 'help.settingsRef.apiKey', applies: 'live',
    writer: 'main', exportable: false, resettable: false },
  domain: { type: 'enum', default: 'red', values: ['com', 'red', 'both'], ...legacy, writer: 'file', scheduler: true },
  scanIntervalMinutes: { type: 'int', default: 0, min: 0, max: 10080, belowMin: 'clamp', section: 'harvest', order: 30,
    labelKey: 'settings.fields.scanInterval', helpKey: 'help.settingsRef.scanInterval', applies: 'nextScan', ...renderer },
  downloadConcurrency: { type: 'int', default: 2, min: 1, max: 6, belowMin: 'default', section: 'harvest', order: 60,
    labelKey: 'settings.fields.parallelDownloads', helpKey: 'help.settingsRef.parallelDownloads',
    applies: 'newDownloads', scheduler: true, ...renderer },
  downloadStreams: { type: 'int', default: 2, min: 1, max: 64, belowMin: 'default', section: 'harvest', order: 70,
    labelKey: 'settings.fields.connectionsPerFile', helpKey: 'help.settingsRef.connections',
    applies: 'newDownloads', ...renderer },
  defaultOutputFolder: { type: 'string', default: '', trim: false, ...legacy, writer: 'file', scheduler: true },
  loraOutputFolder: { type: 'string', default: '', trim: false, section: 'storage', order: 10,
    labelKey: 'settings.fields.loraFolder', helpKey: 'help.settingsRef.loraFolder', applies: 'newDownloads', scheduler: true, ...folder },
  checkpointOutputFolder: { type: 'string', default: '', trim: false, section: 'storage', order: 20,
    labelKey: 'settings.fields.checkpointFolder', helpKey: 'help.settingsRef.checkpointFolder', applies: 'newDownloads', scheduler: true, ...folder },
  scanOnStartup: { type: 'boolean', default: false, section: 'harvest', order: 40,
    labelKey: 'settings.fields.scanOnStartup', helpKey: 'help.settingsRef.scanOnStartup', applies: 'nextStart', ...renderer },
  contentFilter: { type: 'enum', default: 'all', values: ['all', 'sfw', 'nsfw'], section: 'browseLibrary', order: 10,
    labelKey: 'settings.fields.contentFilter', helpKey: 'help.settingsRef.contentFilter', applies: 'live', scheduler: true, ...renderer },
  showBannedInGallery: { type: 'boolean', default: true, ...legacy, writer: 'file' },
  autoRetryDeferred: { type: 'boolean', default: false, section: 'harvest', order: 50,
    labelKey: 'settings.fields.autoRetryDeferred', helpKey: 'help.settingsRef.autoRetryDeferred',
    applies: 'nextScan', ...renderer },
  nightMode: { type: 'boolean', default: false, section: 'harvest', order: 10,
    labelKey: 'settings.fields.nightMode', helpKey: 'help.settingsRef.nightMode', applies: 'live', scheduler: true, ...renderer,
    exportable: false },
  // Main sets it when Night mode is switched on (saveSettingsFromUi).
  nightDownloadAll: { type: 'boolean', default: true, ...legacy, writer: 'main', scheduler: true },
  autoDownloadNewVersions: { type: 'boolean', default: false, section: 'harvest', order: 25,
    labelKey: 'settings.fields.autoDownloadNewVersions', helpKey: 'help.settingsRef.autoDownloadNewVersions',
    applies: 'nextScan', ...renderer },
  crawlAutoDownload: { type: 'boolean', default: true, section: 'harvest', order: 20,
    labelKey: 'settings.fields.downloadsPaused', helpKey: 'help.settingsRef.autoStart', applies: 'live', scheduler: true, ...renderer,
    exportable: false },
  manualQueueMode: { type: 'boolean', default: false, section: 'harvest', order: 22,
    labelKey: 'settings.fields.queueMode', helpKey: 'help.settingsRef.queueMode', applies: 'nextScan', ...renderer,
    // The header switches are session state; an import never switches Harvest, ⏸ or Auto/Manual.
    exportable: false },
  blurPreviews: { type: 'boolean', default: false, section: 'general', order: 40,
    labelKey: 'settings.fields.blurPreviews', helpKey: 'help.settingsRef.blur', applies: 'live', ...renderer },
  blurVideoPreviews: { type: 'boolean', default: false, section: 'general', order: 41,
    labelKey: 'settings.fields.blurVideoPreviews', helpKey: 'settings.notes.blurVideoPreviews', applies: 'live', ...renderer },
  preserveFilters: { type: 'boolean', default: false, section: 'browseLibrary', order: 20,
    labelKey: 'settings.fields.preserveFilters', helpKey: 'help.settingsRef.preserveFilters', applies: 'live', ...renderer },
  banFunctionMode: { type: 'boolean', default: false, section: 'browseLibrary', order: 30,
    labelKey: 'settings.fields.banFunctionMode', helpKey: 'help.settingsRef.banFunctionMode', applies: 'live', ...renderer },
  confirmTagFolderMoves: { type: 'boolean', default: true, section: 'browseLibrary', order: 40,
    labelKey: 'settings.fields.confirmTagFolderMoves', helpKey: 'help.settingsRef.confirmTagFolderMoves',
    applies: 'live', ...renderer },
  showCustomAssignmentSubfolders: { type: 'boolean', default: true, section: 'browseLibrary', order: 45,
    labelKey: 'settings.fields.showCustomAssignmentSubfolders', helpKey: 'help.settingsRef.showCustomAssignmentSubfolders',
    applies: 'live', ...renderer },
  fastTagMode: { type: 'boolean', default: false, section: 'browseLibrary', order: 31,
    labelKey: 'settings.fields.fastTagMode', helpKey: 'help.settingsRef.fastTagMode', applies: 'live', ...renderer },
  hiddenTags: { type: 'tags', default: [], section: 'harvest', order: 80, applies: 'nextScan', ...renderer },
  bannedTags: { type: 'tags', default: [], section: 'harvest', order: 81, applies: 'nextScan', ...renderer },
  allowHighPriorityTagBypass: { type: 'boolean', default: false, section: 'harvest', order: 82,
    labelKey: 'settings.fields.allowHighPriorityTagBypass', helpKey: 'help.settingsRef.allowHighPriorityTagBypass',
    applies: 'nextScan', ...renderer },
  libraryExcludedTags: { type: 'tags', default: [], section: 'browseLibrary', order: 60, applies: 'live', ...renderer },
  launchAtLogin: { type: 'boolean', default: false, section: 'system', order: 10,
    labelKey: 'settings.fields.launchAtLogin', helpKey: 'help.settingsRef.launchAtLogin', applies: 'nextStart', ...renderer },
  keepAwakeWhileRunning: { type: 'boolean', default: true, section: 'system', order: 20,
    labelKey: 'settings.fields.keepAwakeWhileRunning', helpKey: 'help.settingsRef.keepAwakeWhileRunning',
    applies: 'live', ...renderer },
  newestPeekIntervalMinutes: { type: 'int', default: 15, min: 5, max: 1440, belowMin: 'default', section: 'harvest',
    order: 75, labelKey: 'settings.fields.newestPeek', helpKey: 'help.settingsRef.newestPeek', applies: 'nextScan', ...renderer },
  backfillCatalog: { type: 'boolean', default: true, section: 'harvest', order: 35,
    labelKey: 'settings.fields.backfillCatalog', helpKey: 'help.settingsRef.backfill', applies: 'nextScan', ...renderer },
  updateBrowseOnCrawl: { type: 'boolean', default: false, section: 'harvest', order: 90,
    labelKey: 'settings.fields.updateBrowseOnCrawl', helpKey: 'help.settingsRef.updateBrowse', applies: 'live', scheduler: true, ...renderer },
  showTagStats: { type: 'boolean', default: false, section: 'browseLibrary', order: 70,
    labelKey: 'settings.fields.showTagStats', helpKey: 'settings.notes.showTagStats', applies: 'live', ...renderer },
  civitaiUsername: { type: 'string', optional: true, trim: false, section: 'account', order: 20, applies: 'none',
    writer: 'main', exportable: false, resettable: false },
  civitaiUserTier: { type: 'string', optional: true, trim: false, section: 'account', order: 21, applies: 'none',
    writer: 'main', exportable: false, resettable: false },
  uiMode: { type: 'enum', default: 'minimal', values: ['minimal', 'extended'], section: 'general', order: 30,
    labelKey: 'settings.fields.uiMode', helpKey: 'help.settingsRef.uiMode', applies: 'live', ...renderer },
  theme: { type: 'enum', default: 'dark', values: ['dark', 'light', 'gothic', 'candy', 'aroma'], section: 'general',
    order: 20, labelKey: 'settings.fields.theme', helpKey: 'help.settingsRef.theme', applies: 'live', ...renderer },
  locale: { type: 'custom', default: 'en', normalize: viaNormalizer(normalizeLocale), section: 'general', order: 10,
    labelKey: 'settings.fields.language', helpKey: 'help.settingsRef.language', applies: 'live', ...renderer },
  galleryGridMinPx: { type: 'custom', default: DEFAULT_GALLERY_GRID_MIN_PX, normalize: gridSize(DEFAULT_GALLERY_GRID_MIN_PX),
    section: 'general', order: 50, labelKey: 'settings.fields.galleryGridSize', helpKey: 'help.settingsRef.galleryGridSize',
    applies: 'live', ...renderer },
  queueGridMinPx: { type: 'custom', default: DEFAULT_QUEUE_GRID_MIN_PX, normalize: gridSize(DEFAULT_QUEUE_GRID_MIN_PX),
    section: 'general', order: 60, labelKey: 'settings.fields.queueGridSize', helpKey: 'help.settingsRef.queueGridSize',
    applies: 'live', ...renderer },
  downloadStripLayout: { type: 'enum', default: 'minimal', values: ['horizontal', 'grid', 'minimal'], section: 'general',
    order: 70, labelKey: 'settings.fields.downloadStripLayout', helpKey: 'help.settingsRef.downloadStripLayout',
    applies: 'live', ...renderer },
  downloadStripVisibility: { type: 'enum', default: 'off', values: ['off', 'browse', 'browseAndLibrary', 'always'],
    section: 'general', order: 65, labelKey: 'settings.fields.downloadStripVisibility',
    helpKey: 'help.settingsRef.downloadStripVisibility', applies: 'live', ...renderer },
  slugFormat: { type: 'enum', default: 'versionName', values: ['compact', 'versionName', 'modelTitle'], section: 'storage',
    order: 40, labelKey: 'settings.fields.slugFormat', helpKey: 'settings.notes.slugFormat', applies: 'newDownloads', ...renderer },
  onDiskVerifyMode: { type: 'enum', default: 'auto', values: ['auto', 'sha256', 'sidecar'], section: 'storage', order: 50,
    labelKey: 'settings.fields.onDiskVerifyMode', helpKey: 'settings.notes.onDiskVerifyMode', applies: 'newDownloads', ...renderer },
  activityLogVerbosity: { type: 'enum', default: DEFAULT_ACTIVITY_LOG_VERBOSITY,
    values: ['off', 'minimal', 'normal', 'verbose', 'custom'], section: 'system', order: 30,
    labelKey: 'settings.fields.activityLogVerbosity', helpKey: 'settings.notes.activityLogHint', applies: 'live', ...renderer },
  activityLogTopics: { type: 'custom', optional: true, normalize: normalizeActivityLogTopics, section: 'system', order: 31,
    labelKey: 'settings.fields.activityLogTopics', helpKey: 'help.settingsRef.activityLogTopics', applies: 'live', ...renderer },
  browseSettledToEnd: { type: 'boolean', default: false, section: 'browseLibrary', order: 80,
    labelKey: 'settings.fields.browseSettledToEnd', helpKey: 'help.settingsRef.browseSettledToEnd', applies: 'live', ...renderer },
  browseSettledDimPercent: { type: 'int', default: 50, min: 0, max: 100, belowMin: 'clamp', section: 'browseLibrary',
    order: 81, labelKey: 'settings.fields.browseSettledDimPercent', helpKey: 'help.settingsRef.browseSettledDimPercent',
    applies: 'live', ...renderer },
  showTemporaryUpdates: { type: 'boolean', default: true, section: 'browseLibrary', order: 90,
    labelKey: 'settings.fields.showTemporaryUpdates', helpKey: 'help.settingsRef.showTemporaryUpdates',
    applies: 'live', ...renderer },
  resultsDisplayMode: { type: 'custom', default: 'autoAdvance', normalize: viaNormalizer(normalizeResultsDisplayMode),
    section: 'browseLibrary', order: 100, labelKey: 'settings.fields.resultsDisplayMode',
    helpKey: 'help.settingsRef.resultsDisplayMode', applies: 'live', ...renderer },
  resultsPageSize: { type: 'custom', default: 100, normalize: viaNormalizer(normalizeResultsPageSize),
    section: 'browseLibrary', order: 101, labelKey: 'settings.fields.resultsPageSize',
    helpKey: 'help.settingsRef.resultsPageSize', applies: 'live', ...renderer },
  hideAwaitingAccess: { type: 'boolean', default: false, section: 'browseLibrary', order: 110, applies: 'live', ...renderer },
  browseVideoPreviews: { type: 'boolean', default: false, section: 'browseLibrary', order: 120,
    labelKey: 'settings.fields.browseVideoPreviews', helpKey: 'settings.notes.browseVideoPreviews', applies: 'live', ...renderer },
  mediaCacheFolder: { type: 'string', default: '', trim: true, section: 'storage', order: 30,
    labelKey: 'settings.fields.mediaCacheFolder', helpKey: 'settings.notes.mediaCacheFolder', applies: 'live', ...folder },
  eaFavoriteModelIds: { type: 'ids', optional: true, section: 'none', order: 0, applies: 'live',
    writer: 'renderer', exportable: true, resettable: false },
  // Kill switch of the one-request download link resolver, set in the settings file only (types.ts).
  legacyDownloadPath: { type: 'boolean', optional: true, section: 'none', order: 0, applies: 'newDownloads',
    writer: 'file', exportable: false, resettable: false },
  // Main writes true on a clean first start only; the first-run dialog writes false.
  firstRunPending: { type: 'boolean', optional: true, section: 'none', order: 0, applies: 'live',
    writer: 'renderer', exportable: false, resettable: false },
  // Main writes true after the one-time tray hint (never while desktopNotifications is off).
  trayHintShown: { type: 'boolean', optional: true, section: 'none', order: 0, applies: 'none',
    writer: 'main', exportable: false, resettable: false },
  // Tray balloons while the window is hidden; absent = on (existing profiles and DEFAULT_SETTINGS unchanged).
  // Not resettable: a section reset skips optional rows, so the row says so.
  desktopNotifications: { type: 'boolean', optional: true, section: 'system', order: 25,
    labelKey: 'settings.fields.desktopNotifications', helpKey: 'help.settingsRef.desktopNotifications', applies: 'live',
    writer: 'renderer', exportable: true, resettable: false },
  // The × of the quick-start banner writes true (absent = shown; existing profiles and DEFAULT_SETTINGS unchanged).
  quickStartHidden: { type: 'boolean', optional: true, section: 'none', order: 0, applies: 'live',
    writer: 'renderer', exportable: false, resettable: false },
  // Tags hidden from view with the Tag folders × (display only; `hiddenTags` above are the PAUSED tags).
  concealedTags: { type: 'tags', optional: true, section: 'none', order: 0, applies: 'live',
    writer: 'renderer', exportable: true, resettable: false },
  // Draws the hidden tags again (dimmed in Tag folders, where a folder can be assigned to unhide one).
  showConcealedTags: { type: 'boolean', optional: true, section: 'browseLibrary', order: 71,
    labelKey: 'settings.fields.showConcealedTags', helpKey: 'settings.notes.showConcealedTags', applies: 'live',
    writer: 'renderer', exportable: true, resettable: false },
  // html.reduce-motion (absent = off; existing profiles and DEFAULT_SETTINGS unchanged, no migration).
  // Not resettable: a section reset skips optional rows.
  reduceAnimations: { type: 'boolean', optional: true, section: 'general', order: 80,
    labelKey: 'settings.fields.reduceAnimations', helpKey: 'settings.notes.reduceAnimations', applies: 'live',
    writer: 'renderer', exportable: true, resettable: false },
  // The optimization slider's memory (no Settings row, no migration; absent = Minimal / off):
  // the activity log level before a 90+ step turned it Off, and the own Reduce animations before a 60+ step.
  optimizationLogBefore: { type: 'enum', optional: true, values: ['minimal', 'normal', 'verbose', 'custom'], section: 'none',
    order: 0, applies: 'none', writer: 'renderer', exportable: false, resettable: false },
  optimizationOwnReduceAnimations: { type: 'boolean', optional: true, section: 'none', order: 0, applies: 'none',
    writer: 'renderer', exportable: false, resettable: false }
} satisfies SettingsSchema

/** Compile-time check: every enum row lists every member of its union. */
const ENUM_ROWS_COMPLETE: NoEnumGaps<typeof SETTINGS_SCHEMA> = true
void ENUM_ROWS_COMPLETE

/** Public settings fields computed by toPublicSettings; a full-draft save echoes them back (dropped silently). */
export const DERIVED_PUBLIC_KEYS: ReadonlySet<string> = new Set(['hasApiKey', 'loraFolder', 'checkpointFolder'])
/** Memory-only public fields; never stored, dropped silently from an echoed save. */
const MEMORY_PUBLIC_KEYS: ReadonlySet<string> = new Set(['settingsRevision', 'settingsEpoch', 'settingsReadOnly', 'apiKeyStatus', 'apiKeyStorage'])

type AnySpec = SpecMeta & { optional?: true; default?: unknown } & (
  | BooleanKind | IntKind | { type: 'enum'; values: readonly unknown[] } | StringKind | TagsKind | IdsKind
  | { type: 'custom'; normalize: (raw: unknown) => Normalized<unknown> })

const ROWS = SETTINGS_SCHEMA as unknown as Record<string, AnySpec>
const SCHEMA_KEYS = Object.keys(ROWS)

/** Keys whose change restarts the scheduler's settings work (SETTINGS_EFFECTS): `applies: 'nextScan'` or tagged. */
export const SCHEDULER_SETTING_KEYS: readonly (keyof AppSettings)[] = SCHEMA_KEYS.filter(
  (key) => ROWS[key].applies === 'nextScan' || ROWS[key].scheduler === true
) as (keyof AppSettings)[]

export function isSettingKey(key: string): key is keyof AppSettings {
  return Object.prototype.hasOwnProperty.call(ROWS, key)
}

function cloneValue<V>(value: V): V {
  if (Array.isArray(value)) return value.slice() as V
  if (isPlainObject(value)) return { ...value } as V
  return value
}

/** AppSettings defaults in table order (optional keys stay absent); arrays are fresh copies on every call. */
export function defaultsFromSchema(schema: SettingsSchema = SETTINGS_SCHEMA): AppSettings {
  const rows = schema as unknown as Record<string, AnySpec>
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(rows)) {
    if (!rows[key].optional) out[key] = cloneValue(rows[key].default)
  }
  return out as unknown as AppSettings
}

export const DEFAULT_SETTINGS: AppSettings = defaultsFromSchema()

export type SettingIssueCode = NormalizeIssue | 'unknownKey' | 'readOnly'
/** Never holds the value (the key may be a secret). */
export interface SettingIssue {
  key: string
  code: SettingIssueCode
  /** default: table default used; clamp: moved into range; round: non-integer rounded; filter: bad items dropped;
   * drop: value ignored (save) or optional key left absent (load) */
  action: 'default' | 'clamp' | 'round' | 'filter' | 'drop'
}

type ValueResult = { present: false; issue?: SettingIssue } | { present: true; value: unknown; issue?: SettingIssue }

function fallback(key: string, spec: AnySpec, code: NormalizeIssue): ValueResult {
  if (spec.optional) return { present: false, issue: { key, code, action: 'drop' } }
  return { present: true, value: cloneValue(spec.default), issue: { key, code, action: 'default' } }
}

/** One value through its row. `raw === undefined` means missing: the default (or absent), no issue. */
function normalizeValue(key: string, spec: AnySpec, raw: unknown): ValueResult {
  if (raw === undefined) return spec.optional ? { present: false } : { present: true, value: cloneValue(spec.default) }
  switch (spec.type) {
    case 'boolean':
      return typeof raw === 'boolean' ? { present: true, value: raw } : fallback(key, spec, 'type')
    case 'int': {
      if (typeof raw !== 'number' || Number.isNaN(raw)) return fallback(key, spec, 'type')
      let value = raw
      let issue: SettingIssue | undefined
      if (Number.isFinite(value) && !Number.isInteger(value)) {
        value = Math.round(value)
        issue = { key, code: 'type', action: 'round' }
      }
      if (value < spec.min) {
        if (spec.belowMin === 'default') return fallback(key, spec, 'range')
        return { present: true, value: spec.min, issue: { key, code: 'range', action: 'clamp' } }
      }
      if (value > spec.max) return { present: true, value: spec.max, issue: { key, code: 'range', action: 'clamp' } }
      return { present: true, value, issue }
    }
    case 'enum':
      return spec.values.includes(raw) ? { present: true, value: raw } : fallback(key, spec, 'enum')
    case 'string':
      if (typeof raw !== 'string') return fallback(key, spec, 'type')
      return { present: true, value: spec.trim ? raw.trim() : raw }
    case 'tags': {
      if (!Array.isArray(raw)) return fallback(key, spec, 'type')
      const strings = raw.filter((t): t is string => typeof t === 'string')
      const value = normalizeHiddenTags(strings)
      return strings.length === raw.length
        ? { present: true, value }
        : { present: true, value, issue: { key, code: 'type', action: 'filter' } }
    }
    case 'ids': {
      if (!Array.isArray(raw)) return fallback(key, spec, 'type')
      const value = raw.filter((n): n is number => Number.isSafeInteger(n) && (n as number) > 0)
      return value.length === raw.length
        ? { present: true, value }
        : { present: true, value, issue: { key, code: 'type', action: 'filter' } }
    }
    case 'custom': {
      const result = spec.normalize(raw)
      if (result.value === undefined) {
        return spec.optional ? { present: false, issue: { key, code: result.issue ?? 'type', action: 'drop' } }
          : { present: true, value: cloneValue(spec.default), issue: { key, code: result.issue ?? 'type', action: 'default' } }
      }
      const action = result.issue === 'range' ? 'clamp' : result.issue === 'type' && isPlainObject(raw) ? 'filter' : 'default'
      return { present: true, value: result.value, issue: result.issue ? { key, code: result.issue, action } : undefined }
    }
  }
}

/** Cross-key rules, as the v0 store's getSettings applied them: folder migration, ban over pause, domain. */
function applyCrossKeyRules(s: AppSettings): void {
  if (!s.loraOutputFolder.trim() && !s.checkpointOutputFolder.trim() && s.defaultOutputFolder.trim()) {
    s.loraOutputFolder = getLoraFolder(s.defaultOutputFolder)
    s.checkpointOutputFolder = getCheckpointFolder(s.defaultOutputFolder)
  }
  s.hiddenTags = s.hiddenTags.filter((h) => !s.bannedTags.some((b) => b.toLowerCase() === h.toLowerCase()))
  s.domain = 'red'
}

interface NormalizedSettings {
  /** Every required key, table-valid; optional keys only when valid. Key order: defaults, then stored order. */
  settings: AppSettings
  /** Keys the table does not know, kept unchanged (written back). */
  unknown: Record<string, unknown>
  issues: SettingIssue[]
}

/** Stored settings -> table-valid settings. Never throws; an issue names key, code and action, never the value. */
export function normalizeSettings(raw: unknown): NormalizedSettings {
  const issues: SettingIssue[] = []
  const stored: Record<string, unknown> = isPlainObject(raw) ? raw : {}
  if (raw !== undefined && !isPlainObject(raw)) issues.push({ key: '*', code: 'type', action: 'default' })
  const settings: Record<string, unknown> = {}
  const unknown: Record<string, unknown> = {}
  for (const key of new Set([...SCHEMA_KEYS.filter((k) => !ROWS[k].optional), ...Object.keys(stored)])) {
    if (!isSettingKey(key)) {
      // defineProperty: a hand-edited "__proto__" key stays data, as the old object spread kept it.
      Object.defineProperty(unknown, key, { value: stored[key], enumerable: true, writable: true, configurable: true })
      continue
    }
    const result = normalizeValue(key, ROWS[key], stored[key])
    if (result.issue) issues.push(result.issue)
    if (result.present) settings[key] = result.value
  }
  const out = settings as unknown as AppSettings
  applyCrossKeyRules(out)
  return { settings: out, unknown, issues }
}

/**
 * Whitelist for saves. Renderer patches keep only `writer: 'renderer'` keys that are not legacy; main
 * patches may also write `writer: 'main'` keys and clear optional keys with `undefined`. Derived public keys,
 * main-only keys and legacy keys sent by the renderer (the full-draft save echoes them) are dropped silently;
 * unknown keys, file-only keys and invalid values give an issue. Out-of-range numbers are clamped (or set to the
 * default where the row says so), invalid values are dropped so the current value stays.
 */
export function sanitizeSettingsPatch(
  patch: unknown,
  writer: 'renderer' | 'main'
): { patch: Partial<AppSettings>; issues: SettingIssue[] } {
  const out: Record<string, unknown> = {}
  const issues: SettingIssue[] = []
  if (!isPlainObject(patch)) return { patch: out, issues: patch === undefined ? [] : [{ key: '*', code: 'type', action: 'drop' }] }
  for (const [key, value] of Object.entries(patch)) {
    if (!isSettingKey(key)) {
      if (!DERIVED_PUBLIC_KEYS.has(key) && !MEMORY_PUBLIC_KEYS.has(key)) issues.push({ key, code: 'unknownKey', action: 'drop' })
      continue
    }
    const spec = ROWS[key]
    const allowed = writer === 'main' ? spec.writer !== 'file' : spec.writer === 'renderer' && !spec.legacy
    if (!allowed) {
      if (spec.writer === 'file' && !(writer === 'renderer' && spec.legacy)) {
        issues.push({ key, code: 'readOnly', action: 'drop' })
      }
      continue
    }
    if (value === undefined) {
      if (writer === 'main' && spec.optional) out[key] = undefined
      continue
    }
    const result = normalizeValue(key, spec, value)
    if (result.issue) issues.push(result.issue)
    if (!result.present) continue
    if (result.issue && result.issue.action === 'default' && result.issue.code !== 'range') continue
    out[key] = result.value
  }
  return { patch: out as Partial<AppSettings>, issues }
}
