// Save warnings. Pure: shared by main (builds them) and the renderer (reads them).
import type { SettingIssue } from './settings-schema'
import type { SettingsWarning } from './types'

/** Schema issues of a save patch as result warnings: key and code only, never the value. */
export function settingsWarningsFromIssues(issues: readonly SettingIssue[]): SettingsWarning[] {
  return issues.map((issue) => {
    if (issue.code === 'unknownKey' || issue.code === 'readOnly') return { code: issue.code, key: issue.key }
    const clamped = issue.code === 'range' || issue.action === 'clamp' || issue.action === 'round'
    return { code: clamped ? 'clamped' : 'invalid', key: issue.key }
  })
}

/** The refusal when a save did not reach the settings file, else null (the change is stored). */
export function storageNotSavedCode(
  warnings: readonly SettingsWarning[] | undefined
): 'storageReadOnly' | 'storageWriteFailed' | null {
  for (const warning of warnings ?? []) {
    if (warning.code === 'storageReadOnly' || warning.code === 'storageWriteFailed') return warning.code
  }
  return null
}
