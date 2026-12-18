import type { ForgetSelection, ForgetOptions, ForgetResponse, NoRecycleBinFile } from '../shared/model-actions'
import { app } from 'electron'
import { stat } from 'fs/promises'
import { join } from 'path'
import type { InventoryRecord } from '../shared/types'
import * as inventory from './inventory'
import { type FileRemoval, defaultFileRemoval, filesWithoutRecycleBin, protectedVersionPaths, removeFiles,
  versionPathsToRemove } from './model-delete'
import { beginForget } from './forget-in-progress'
import { captureForgottenDetails, FORGOTTEN_PREVIEWS_FOLDER, type ForgottenDetails } from './forget-capture'
import { getMediaAllowedRoots, previewCacheDirPath } from './media-cache-path'
import { previewCachePathForUrl } from './preview-cache-sync'
import { ipcError } from '../shared/ipc-errors'
import type { AutoUpdateTurnedOff } from './auto-update-off'

export async function forgetSelection(
  selection: ForgetSelection,
  services: { queue: { forgetSelection(modelId: number, versionId?: number): void };
    scheduler: { forgetSelection(modelId: number, versionId?: number): void }; files?: FileRemoval;
    /** The Forget left no library version and turned Always update off for this model. */
    onAutoUpdateOff?: (off: AutoUpdateTurnedOff) => void },
  options: ForgetOptions = {}
): Promise<ForgetResponse> {
  const { modelId, versionId } = selection
  if (!Number.isSafeInteger(modelId) || (versionId == null ? modelId <= 0 : !Number.isSafeInteger(versionId) || versionId === 0)) {
    throw new Error(ipcError('forgetSelectionRequired'))
  }
  const record = versionId != null ? inventory.getVersion(versionId) : null
  if (record && record.modelId !== modelId) throw new Error(ipcError('versionOtherModel'))
  const records = versionId == null ? inventory.getVersionsForModel(modelId) : record ? [record] : []
  const protectedPaths = protectedVersionPaths(inventory.getAllVersions().filter(row =>
    row.modelId !== modelId || (versionId != null && row.versionId !== versionId)))
  const removal = services.files ?? defaultFileRemoval
  const allowPermanentDelete = options.allowPermanentDelete === true
  const end = beginForget(modelId, versionId)
  try {
    const fileLists = records.map(row => versionPathsToRemove(row, protectedPaths))
    // Ask before changing anything when a file is known to have no Recycle Bin.
    if (!allowPermanentDelete) {
      const blocked = filesWithoutRecycleBin(fileLists.flat(), removal)
      if (blocked.length) return { ...selection, permanentDeleteRequired: blocked, trashedFiles: 0 }
    }
    // Keep the names and one local preview for the Forgotten card before any file (the Library preview too) is
    // trashed. A retry after a stopped attempt reuses the first copy.
    const details = await captureDetails(modelId, versionId, records)
    services.queue.forgetSelection(modelId, versionId)
    let trashedFiles = 0, deletedFiles = 0
    const noRecycleBin: NoRecycleBinFile[] = []
    // Keep DB records if any file cannot be removed so failures remain visible.
    for (const paths of fileLists) {
      const outcome = await removeFiles(paths, { allowPermanentDelete, removal })
      trashedFiles += outcome.trashed
      deletedFiles += outcome.deleted
      noRecycleBin.push(...outcome.noRecycleBin)
    }
    if (noRecycleBin.length) return { ...selection, permanentDeleteRequired: noRecycleBin, trashedFiles }
    const autoUpdateOff = inventory.forgetModelData(modelId, versionId, details)
    // Reported before the scheduler step, so a throw there cannot hide a committed turn-off.
    if (autoUpdateOff) services.onAutoUpdateOff?.(autoUpdateOff)
    services.scheduler.forgetSelection(modelId, versionId)
    return { ...selection, removedVersionIds: records.map(row => row.versionId), trashedFiles, deletedFiles }
  } finally { end() }
}

/** The preview cache file of a remote link, by stat only: no fetch, no LRU touch, no folder created. */
async function cachedPreviewFile(url: string): Promise<string | null> {
  const path = previewCachePathForUrl(url, previewCacheDirPath())
  try {
    return (await stat(path)).size >= 128 ? path : null
  } catch {
    return null
  }
}

/** Names and one local preview copy for the Forgotten card; local data only, never throws. */
async function captureDetails(modelId: number, versionId: number | undefined, records: InventoryRecord[]): Promise<ForgottenDetails> {
  try {
    const newest = [...records].sort((a, b) => String(b.downloadedAt ?? '').localeCompare(String(a.downloadedAt ?? '')))
    return await captureForgottenDetails({
      modelId,
      versionId,
      records: newest,
      local: inventory.getForgetLocalDetails(modelId, versionId),
      previewDir: join(app.getPath('userData'), FORGOTTEN_PREVIEWS_FOLDER),
      allowedRoots: getMediaAllowedRoots(),
      cachedPreview: cachedPreviewFile
    })
  } catch {
    return {}
  }
}