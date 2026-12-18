// The Settings layout is data. Sections and the order of the rows
// come from the settings table (`section`, `order`); blocks that are not one stored key (actions, summaries) are listed
// here. A different layout changes only this data and the table, not SettingsTab.
import { SETTINGS_SCHEMA, type SettingApplies, type SettingSection } from '../../../../shared/settings-schema'
import type { MessageKey } from '../../i18n/context'

export type SettingsSectionId = Exclude<SettingSection, 'none'>

interface SettingsSectionSpec {
  id: SettingsSectionId
  titleKey: MessageKey
  /** Behind the "?" next to the heading; not filter text. */
  noteKey?: MessageKey
}

/** Default layout: eight sections plus a filter box. */
export const SETTINGS_SECTIONS: readonly SettingsSectionSpec[] = [
  { id: 'general', titleKey: 'settings.sections.general' },
  { id: 'account', titleKey: 'settings.sections.account' },
  { id: 'storage', titleKey: 'settings.sections.storage' },
  { id: 'harvest', titleKey: 'settings.sections.harvest' },
  { id: 'browseLibrary', titleKey: 'settings.sections.browseLibrary' },
  { id: 'system', titleKey: 'settings.sections.system' },
  { id: 'maintenance', titleKey: 'settings.sections.maintenance', noteKey: 'settings.maintenance.lead' },
  { id: 'optimization', titleKey: 'settings.sections.optimization', noteKey: 'settings.optimization.lead' }
]

type Schema = typeof SETTINGS_SCHEMA
/** Table keys with a generic Settings row (`labelKey`); each renders exactly once. */
export type LabeledSettingKey = {
  [K in keyof Schema]: Schema[K] extends { labelKey: string } ? K : never
}[keyof Schema]

interface SettingsBlockSpec {
  section: SettingsSectionId
  order: number
  labelKey: MessageKey
  /** Row in the Help settings reference. */
  helpKey?: MessageKey
  /** When the keys behind the block take effect (Help note). */
  applies?: SettingApplies
}

/** Rows that are not one stored key. Ids must not be setting keys. */
export const SETTINGS_BLOCKS = {
  blockedTags: {
    section: 'harvest',
    order: 80,
    labelKey: 'settings.blockedTags.title',
    helpKey: 'settings.blockedTags.note',
    applies: 'nextScan'
  },
  logFiles: { section: 'system', order: 40, labelKey: 'settings.fields.logFiles', helpKey: 'settings.notes.fileLogHint' },
  maintenanceSync: {
    section: 'maintenance',
    order: 10,
    labelKey: 'settings.maintenance.syncTitle',
    helpKey: 'settings.notes.diskSyncHint'
  },
  maintenanceRename: {
    section: 'maintenance',
    order: 20,
    labelKey: 'settings.maintenance.renameTitle',
    helpKey: 'help.settingsRef.renameFiles'
  },
  hashVerify: { section: 'maintenance', order: 30, labelKey: 'settings.fields.hashVerify', helpKey: 'help.settingsRef.hashVerify' },
  videoPreviewSync: {
    section: 'maintenance',
    order: 40,
    labelKey: 'settings.fields.videoPreviewSync',
    helpKey: 'settings.notes.videoPreviewSync'
  },
  // Settings export and import (main reads and writes the file; the renderer shows a preview first).
  settingsTransfer: {
    section: 'maintenance',
    order: 50,
    labelKey: 'settings.transfer.title',
    helpKey: 'help.settingsRef.settingsTransfer'
  },
  optimizationScore: {
    section: 'optimization',
    order: 10,
    labelKey: 'settings.optimization.scoreLabel',
    helpKey: 'settings.optimization.lead'
  }
} as const satisfies Record<string, SettingsBlockSpec>

export type SettingsBlockId = keyof typeof SETTINGS_BLOCKS
export type SettingsRowId = LabeledSettingKey | SettingsBlockId

/** The notes shown under a row; with the table `helpKey` they are the row's filter text (besides its label). */
const ROW_NOTES: Partial<Record<SettingsRowId, readonly MessageKey[]>> = {
  queueGridMinPx: ['settings.notes.gridSizeRange'],
  blurVideoPreviews: ['settings.notes.blurVideoPreviews'],
  downloadStripVisibility: ['settings.notes.downloadStripVisibility'],
  reduceAnimations: ['settings.notes.reduceAnimations'],
  apiKey: ['settings.nsfwCallout'],
  checkpointOutputFolder: ['settings.notes.outputFolders'],
  mediaCacheFolder: ['settings.notes.mediaCacheFolder'],
  slugFormat: ['settings.notes.slugFormat'],
  onDiskVerifyMode: ['settings.notes.onDiskVerifyMode'],
  nightMode: ['settings.notes.harvest'],
  crawlAutoDownload: ['settings.notes.downloadsPaused'],
  manualQueueMode: ['settings.notes.queueMode'],
  allowHighPriorityTagBypass: ['settings.notes.allowHighPriorityTagBypass'],
  updateBrowseOnCrawl: ['settings.notes.updateBrowseOnCrawl'],
  blockedTags: ['settings.blockedTags.note'],
  preserveFilters: ['settings.notes.preserveFilters'],
  banFunctionMode: ['settings.notes.banFunctionMode'],
  fastTagMode: ['settings.notes.fastTagMode'],
  confirmTagFolderMoves: ['settings.notes.confirmTagFolderMoves'],
  showCustomAssignmentSubfolders: ['settings.notes.showCustomAssignmentSubfolders'],
  showTagStats: ['settings.notes.showTagStats'],
  showConcealedTags: ['settings.notes.showConcealedTags'],
  browseSettledToEnd: ['settings.notes.browseSettledToEnd'],
  browseSettledDimPercent: ['settings.notes.browseSettledDimPercent'],
  showTemporaryUpdates: ['settings.notes.showTemporaryUpdates'],
  resultsDisplayMode: ['settings.notes.resultsDisplayMode'],
  resultsPageSize: ['settings.notes.resultsPageSize'],
  browseVideoPreviews: ['settings.notes.browseVideoPreviews'],
  activityLogVerbosity: ['settings.notes.activityLogHint'],
  logFiles: ['settings.notes.fileLogHint', 'settings.notes.fileLogPathsWarn'],
  maintenanceSync: ['settings.notes.diskSyncHint', 'settings.notes.diskSyncInvalidWarn'],
  maintenanceRename: ['settings.maintenance.renameNote'],
  hashVerify: ['help.settingsRef.hashVerify', 'settings.maintenance.hashNeedsKey'],
  videoPreviewSync: ['settings.notes.videoPreviewSync'],
  optimizationScore: ['settings.optimization.lead', 'settings.optimization.comfort', 'settings.optimization.speed']
}

/** Rows shown side by side in one compact line; members are adjacent in table order. */
export const SETTINGS_ROW_GROUPS: readonly (readonly SettingsRowId[])[] = [['locale', 'theme', 'uiMode']]

/** The index of the row's group in SETTINGS_ROW_GROUPS, or -1. */
export function settingsRowGroup(id: SettingsRowId): number {
  return SETTINGS_ROW_GROUPS.findIndex((group) => group.includes(id))
}

interface RowMeta {
  section: SettingSection
  order: number
  labelKey?: string
  helpKey?: string
  applies?: SettingApplies
  legacy?: true
}
const TABLE = SETTINGS_SCHEMA as unknown as Record<string, RowMeta>

function rowMeta(id: SettingsRowId): RowMeta {
  return (SETTINGS_BLOCKS as Record<string, SettingsBlockSpec>)[id] ?? TABLE[id]
}

interface SettingsSectionLayout extends SettingsSectionSpec {
  rows: readonly SettingsRowId[]
}

/** SETTINGS_SECTIONS with their rows in table order (a table key before a block of the same order). */
export function settingsLayout(): readonly SettingsSectionLayout[] {
  const entries: { id: SettingsRowId; section: SettingSection; order: number; block: boolean }[] = []
  for (const [id, spec] of Object.entries(TABLE)) {
    if (spec.labelKey && !spec.legacy && spec.section !== 'none') {
      entries.push({ id: id as SettingsRowId, section: spec.section, order: spec.order, block: false })
    }
  }
  for (const [id, spec] of Object.entries(SETTINGS_BLOCKS)) {
    entries.push({ id: id as SettingsRowId, section: spec.section, order: spec.order, block: true })
  }
  return SETTINGS_SECTIONS.map((section) => ({
    ...section,
    rows: entries
      .filter((e) => e.section === section.id)
      .sort((a, b) => a.order - b.order || Number(a.block) - Number(b.block))
      .map((e) => e.id)
  }))
}

interface SettingsHelpRow {
  id: SettingsRowId
  labelKey: MessageKey
  helpKey: MessageKey
  /** When a change takes effect (table `applies`); none for blocks and `applies: 'none'`. */
  appliesKey?: MessageKey
}

interface SettingsHelpSection extends SettingsSectionSpec {
  rows: readonly SettingsHelpRow[]
}

const APPLIES_KEYS: Record<Exclude<SettingApplies, 'none'>, MessageKey> = {
  live: 'help.applies.live',
  nextScan: 'help.applies.nextScan',
  newDownloads: 'help.applies.newDownloads',
  nextStart: 'help.applies.nextStart'
}

/** The Help settings reference, generated from the layout: every row with a helpKey, by section and order. */
export function settingsHelpReference(): readonly SettingsHelpSection[] {
  return settingsLayout().map((section) => ({
    ...section,
    rows: section.rows.flatMap((id): SettingsHelpRow[] => {
      const meta = rowMeta(id)
      if (!meta.helpKey || !meta.labelKey) return []
      const applies = meta.applies && meta.applies !== 'none' ? APPLIES_KEYS[meta.applies] : undefined
      return [{
        id,
        labelKey: meta.labelKey as MessageKey,
        helpKey: meta.helpKey as MessageKey,
        ...(applies ? { appliesKey: applies } : {})
      }]
    })
  }))
}

/** The i18n keys of a row's filter text: its label, then the table help text and the notes under it. */
export function settingsRowTextKeys(
  id: SettingsRowId,
  overrides?: { label?: MessageKey; notes?: readonly MessageKey[] }
): { label: MessageKey; help: MessageKey[] } {
  const meta = rowMeta(id)
  const notes = overrides?.notes ?? ROW_NOTES[id] ?? []
  const help = [...(meta.helpKey ? [meta.helpKey as MessageKey] : []), ...notes]
  return { label: overrides?.label ?? (meta.labelKey as MessageKey), help: [...new Set(help)] }
}

/** Lower case, no accents (ą → a, ł → l), no markdown marks or `{placeholders}`, single spaces. */
export function normalizeSettingsFilterText(text: string): string {
  return text
    .replace(/\{\{?\w+\}?\}/g, ' ')
    .replace(/[*_`]+/g, ' ')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    // "ł" has no NFD decomposition.
    .replace(/ł/g, 'l')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Every word of the query must occur somewhere in the row's texts (label and help, current locale). */
export function matchesSettingsFilter(query: string, texts: readonly string[]): boolean {
  const words = normalizeSettingsFilterText(query).split(' ').filter(Boolean)
  if (words.length === 0) return true
  const haystack = normalizeSettingsFilterText(texts.join(' \n '))
  return words.every((word) => haystack.includes(word))
}
