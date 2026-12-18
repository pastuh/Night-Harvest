export type ForgetSelection = { modelId: number; versionId?: number }
export type ForgetOptions = { allowPermanentDelete?: boolean }
export type ForgetResult = ForgetSelection & { removedVersionIds: number[]; trashedFiles?: number; deletedFiles?: number }
/** Files that could not go to the Recycle Bin (network or removable drive, Recycle Bin off, or a trash error). */
export type NoRecycleBinFile = { path: string; reason: string }
/** Forget stopped before any record changed: the user must confirm permanent deletion of these files. */
export type ForgetNeedsPermanentDelete = ForgetSelection & { permanentDeleteRequired: NoRecycleBinFile[]; trashedFiles: number }
export type ForgetResponse = ForgetResult | ForgetNeedsPermanentDelete

export function needsPermanentDelete(response: ForgetResponse): response is ForgetNeedsPermanentDelete {
  return Array.isArray((response as ForgetNeedsPermanentDelete).permanentDeleteRequired)
}

export function matchesSelection(selection: ForgetSelection, modelId: number, versionId?: number): boolean {
  return selection.modelId === modelId && (selection.versionId == null || selection.versionId === versionId)
}
