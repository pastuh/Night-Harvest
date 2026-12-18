// The settings export format and the per-section reset, from the
// settings table. Pure: no electron, no store. Main reads and writes files; the renderer only shows a preview.
import type { AppSettings, SettingsWarningCode, TagFolderRule, WatchRule } from './types'
import { DEFAULT_SETTINGS, SETTINGS_SCHEMA, type SettingSection } from './settings-schema'

export const SETTINGS_EXPORT_FORMAT = 'civitai-night-harvest-settings'
export const SETTINGS_EXPORT_FORMAT_VERSION = 1
export const SETTINGS_IMPORT_MAX_BYTES = 1024 * 1024

export interface SettingsExportFile {
  format: typeof SETTINGS_EXPORT_FORMAT
  formatVersion: typeof SETTINGS_EXPORT_FORMAT_VERSION
  appVersion: string
  /** ISO time */
  exportedAt: string
  /** Exportable keys only (table `exportable`, never secret or legacy). */
  settings: Partial<AppSettings>
  tagRules: TagFolderRule[]
  watchRules: WatchRule[]
  /** Absent when the profile never stored display names (an import then leaves them as they are). */
  tagDisplayNames?: Record<string, string>
}

export interface SettingsValueChange {
  key: string
  from: unknown
  to: unknown
}

export type SettingsImportError = 'cancelled' | 'tooLarge' | 'readFailed' | 'notJson' | 'wrongFormat' | 'newerFormat'

/** A key of the file that is not imported; never holds the value. */
export interface SettingsImportIgnored {
  key: string
  reason: 'unknown' | 'invalid' | 'notExportable'
}

export interface SettingsImportPreview {
  token: string
  fileName: string
  appVersion: string
  exportedAt: string
  /** Non-folder settings whose normalized value differs from the current one. */
  changes: SettingsValueChange[]
  /** Folder settings whose value differs ("Import without folder paths" keeps the current ones). */
  folders: SettingsValueChange[]
  ignored: SettingsImportIgnored[]
  tagRules: { current: number; incoming: number }
  /**
   * Incoming Tag Folders rules with a non-empty folder path. They are imported with their paths even with
   * "Import without folder paths" (that option drops only the three folder settings).
   */
  tagRulesWithFolderPath: number
  watchRules: { current: number; incoming: number }
  tagDisplayNames: { current: number; incoming: number }
}

export type SettingsImportPreviewReply =
  | { ok: true; preview: SettingsImportPreview }
  | { ok: false; error: SettingsImportError }

export interface SettingsImportApplyOptions {
  token: string
  skipFolders: boolean
}

export type SettingsImportPart = 'settings' | 'tagRules' | 'watchRules' | 'tagDisplayNames'

export interface SettingsImportApplyResult {
  ok: boolean
  /** applyFailed: a save or one of its effects threw; `written` says what reached the file. */
  error?: 'expired' | 'snapshotFailed' | 'storageReadOnly' | 'storageWriteFailed' | 'applyFailed'
  /** Snapshot folder name under userData/backups; kept on a failure after the snapshot. */
  snapshot?: string
  warnings: SettingsWarningCode[]
  /** The parts written (in this order), so the renderer reloads them; [] when nothing was written. */
  written: SettingsImportPart[]
}

export type SettingsExportReply =
  | { saved: true; fileName: string; counts: { settings: number; tagRules: number; watchRules: number } }
  /** No error = the dialog was cancelled. */
  | { saved: false; error?: 'writeFailed' }

interface TransferRow {
  section: SettingSection
  labelKey?: string
  writer: 'renderer' | 'main' | 'file'
  exportable: boolean
  resettable: boolean
  secret?: true
  legacy?: true
  optional?: true
  default?: unknown
  type: string
}
const ROWS = SETTINGS_SCHEMA as unknown as Record<string, TransferRow>

/** Exportable keys in table order: renderer-written, not secret, not legacy (folders and EA favorites included). */
export function exportableSettingKeys(): (keyof AppSettings)[] {
  return Object.keys(ROWS).filter((key) => {
    const row = ROWS[key]
    return row.exportable && row.writer === 'renderer' && !row.secret && !row.legacy
  }) as (keyof AppSettings)[]
}

/** Folder paths: exportable strings that are not resettable (an import can skip them). */
export function folderSettingKeys(): (keyof AppSettings)[] {
  return exportableSettingKeys().filter((key) => ROWS[key].type === 'string' && !ROWS[key].resettable)
}

/**
 * Keys a reset never touches although the table allows it: the header switches (a reset must not start downloads,
 * stop Harvest or switch Auto/Manual without their own handlers) and the language (a reset must not switch the UI
 * to English under the user).
 */
const NEVER_RESET_KEYS: ReadonlySet<string> = new Set(['crawlAutoDownload', 'nightMode', 'manualQueueMode', 'locale'])

/** The visible (labelled), resettable, non-optional rows of a section. */
export function resettableSectionKeys(section: SettingSection): (keyof AppSettings)[] {
  return Object.keys(ROWS).filter((key) => {
    const row = ROWS[key]
    return row.section === section && Boolean(row.labelKey) && row.resettable && row.writer === 'renderer' &&
      !row.optional && !row.secret && !row.legacy && !NEVER_RESET_KEYS.has(key)
  }) as (keyof AppSettings)[]
}

export function sameSettingValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => sameSettingValue(v, b[i]))
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a as object)
    const kb = Object.keys(b as object)
    return ka.length === kb.length &&
      ka.every((k) => sameSettingValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  }
  return false
}

function cloneValue<V>(value: V): V {
  if (Array.isArray(value)) return value.slice() as V
  if (value && typeof value === 'object') return { ...(value as object) } as V
  return value
}

/** The patch that puts a section back to the table defaults, and what changes (old -> new). */
export function resetSectionPatch(
  section: SettingSection,
  current: Partial<AppSettings>
): { changes: SettingsValueChange[]; patch: Partial<AppSettings> } {
  const changes: SettingsValueChange[] = []
  const patch: Record<string, unknown> = {}
  for (const key of resettableSectionKeys(section)) {
    const to = DEFAULT_SETTINGS[key]
    const from = current[key]
    if (sameSettingValue(from, to)) continue
    changes.push({ key, from, to: cloneValue(to) })
    patch[key] = cloneValue(to)
  }
  return { changes, patch: patch as Partial<AppSettings> }
}
