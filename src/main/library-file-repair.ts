import { randomUUID } from 'node:crypto'
import { renameSync, statSync } from 'node:fs'
import type { InventoryRecord, LibrarySyncProgress, SuspiciousLibraryFile } from '../shared/types'
import { busyAction } from '../shared/busy-action'
import type { MismatchRequeueOutcome } from '../shared/maintenance'
import * as inventory from './inventory'
import { InvalidModelFileError, validateModelFile } from './model-file-validation'
import type { DownloadQueue } from './download-queue'
import { getSettings, getTagPolicyOptions } from './settings-store'
import { queueItemBlockedByPolicyTags } from '../shared/tag-routing'
import { isOutputPathRootReachable } from './output-paths'

/** Explicit full Sync only. Read headers, not multi-GB weights; yield between files. */
export async function repairInvalidModelFiles(
  records: InventoryRecord[],
  onProgress?: (progress: LibrarySyncProgress) => void,
  signal?: AbortSignal
): Promise<{ invalid: SuspiciousLibraryFile[]; unreadable: number; cancelled?: boolean }> {
  const invalid: SuspiciousLibraryFile[] = []
  let unreadable = 0
  for (let i = 0; i < records.length; i++) {
    // Files found invalid so far are still returned, so their re-downloads are queued.
    if (signal?.aborted) return { invalid, unreadable, cancelled: true }
    const record = records[i]
    if (i % 8 === 0) await new Promise<void>(resolve => setImmediate(resolve))
    onProgress?.({ phase: 'checking', current: i + 1, total: records.length,
      modelName: record.modelName, ...busyAction('checkingStructure') })
    if (!/\.(safetensors|sft|ckpt|pt)$/i.test(record.modelPath)) continue
    if (!isOutputPathRootReachable(record.modelPath)) { unreadable++; continue }
    try {
      validateModelFile(record.modelPath)
    } catch (error) {
      // Permission errors and offline storage are not proof of corruption.
      if (!(error instanceof InvalidModelFileError)) { unreadable++; continue }
      const issue: SuspiciousLibraryFile = {
        modelId: record.modelId, versionId: record.versionId, modelName: record.modelName,
        versionName: record.versionName, modelPath: record.modelPath,
        diskBytes: 0, expectedBytes: record.fileSizeBytes, reason: 'invalid_format',
        validationError: error.message
      }
      try { issue.diskBytes = statSync(record.modelPath).size } catch { /* already proven invalid */ }
      // Even if quarantine or re-download fails, invalid bytes must never count as owned.
      inventory.removeVersion(record.versionId)
      try {
        const quarantine = `${record.modelPath}.invalid-${randomUUID()}`
        renameSync(record.modelPath, quarantine)
        issue.quarantinePath = quarantine
      } catch (moveError) {
        issue.repairError = moveError instanceof Error ? moveError.message : String(moveError)
      }
      invalid.push(issue)
    }
  }
  return { invalid, unreadable }
}

/**
 * Re-download of a hash mismatch (the user confirmed it): the file is kept as an `.invalid-*` copy, the version
 * stops counting as owned, and it goes through the normal manual enqueue. Only `enqueue` is used, so a paused queue
 * stays paused. Banned, forgotten (or being forgotten), blocked or Missing-unavailable versions keep their file and
 * row; when the queue still refuses, the file and the row are put back. `expected` is the mismatch as it
 * was found: a file that was moved or replaced since then is not touched.
 */
export function requeueMismatchedFile(
  versionId: number,
  queue: Pick<DownloadQueue, 'enqueue'>,
  expected?: { modelPath: string; actual: string }
): MismatchRequeueOutcome {
  const record = inventory.getVersion(versionId)
  if (!record) return { status: 'gone' }
  if (expected && (record.modelPath !== expected.modelPath ||
    (record.fileHashSha256 && record.fileHashSha256.toUpperCase() !== expected.actual.toUpperCase()))) {
    return { status: 'gone' }
  }
  if (record.modelId <= 0 || record.versionId <= 0) return { status: 'blocked' }
  if (inventory.isVersionBanned(record.versionId) || inventory.isForgetBlocked(record.modelId, record.versionId) ||
    inventory.isModelDownloadBlocked(record.modelId) || inventory.isMissingUnavailable(record.modelId)) return { status: 'blocked' }
  const quarantine = `${record.modelPath}.invalid-${randomUUID()}`
  try {
    renameSync(record.modelPath, quarantine)
  } catch (error) {
    return { status: 'moveFailed', message: error instanceof Error ? error.message : String(error) }
  }
  inventory.removeVersion(record.versionId)
  const id = queue.enqueue({ modelId: record.modelId, versionId: record.versionId,
    sourceDomain: record.civitaiDomain, routingTag: record.routingTag }, {
    manual: true, modelName: record.modelName, versionName: record.versionName,
    modelType: record.modelType, baseModel: record.baseModel, author: record.author,
    civitaiTags: record.civitaiTags, fileSizeBytes: record.fileSizeBytes
  })
  if (id) return { status: 'queued' }
  // Not queued: never leave the version unowned and unqueued.
  try {
    renameSync(quarantine, record.modelPath)
    inventory.addVersion(record)
    return { status: 'notQueued' }
  } catch (error) {
    return { status: 'notQueuedKept', copyPath: quarantine, message: error instanceof Error ? error.message : String(error) }
  }
}

/** Reuse normal access checks and download validation; never bypass Ban/Forget/paused tags. */
export function queueInvalidModelRepairs(
  records: InventoryRecord[], invalid: SuspiciousLibraryFile[], queue: Pick<DownloadQueue, 'enqueue'>
): number {
  const byVersion = new Map(records.map(record => [record.versionId, record]))
  const settings = getSettings()
  const policyOptions = getTagPolicyOptions()
  let queued = 0
  for (const issue of invalid) {
    const record = byVersion.get(issue.versionId)
    if (!record || record.modelId <= 0 || record.versionId <= 0) continue
    if (inventory.isVersionAutoDownloadBlocked(record.versionId)) continue
    if (queueItemBlockedByPolicyTags(record, settings.hiddenTags ?? [], settings.bannedTags ?? [], policyOptions)) continue
    if (queue.enqueue({ modelId: record.modelId, versionId: record.versionId,
      sourceDomain: record.civitaiDomain, routingTag: record.routingTag }, {
      manual: true, modelName: record.modelName, versionName: record.versionName,
      modelType: record.modelType, baseModel: record.baseModel, author: record.author,
      civitaiTags: record.civitaiTags, fileSizeBytes: record.fileSizeBytes
    })) queued++
  }
  return queued
}
