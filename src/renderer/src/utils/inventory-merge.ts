import type { InventoryDeltaResult, InventoryRecord } from '../../../shared/types'

function sameInventoryRecord(a: InventoryRecord, b: InventoryRecord): boolean {
  return (
    a.versionId === b.versionId &&
    a.modelId === b.modelId &&
    a.modelName === b.modelName &&
    a.versionName === b.versionName &&
    a.baseModel === b.baseModel &&
    a.routingTag === b.routingTag &&
    a.outputFolder === b.outputFolder &&
    a.modelPath === b.modelPath &&
    a.swarmPath === b.swarmPath &&
    a.slug === b.slug &&
    a.modelType === b.modelType &&
    a.routingLocked === b.routingLocked &&
    a.ignored === b.ignored &&
    a.previewPath === b.previewPath &&
    a.downloadedAt === b.downloadedAt &&
    a.downloadCount === b.downloadCount &&
    a.thumbsUpCount === b.thumbsUpCount &&
    a.isNsfw === b.isNsfw &&
    a.nsfwLevel === b.nsfwLevel &&
    a.civitaiMode === b.civitaiMode &&
    a.civitaiDomain === b.civitaiDomain &&
    a.author === b.author &&
    a.fileSizeBytes === b.fileSizeBytes &&
    a.checkpointType === b.checkpointType &&
    a.awaitingSince === b.awaitingSince &&
    a.trainingResolution === b.trainingResolution &&
    a.fileFp === b.fileFp &&
    a.fileVariant === b.fileVariant &&
    (a.civitaiTags ?? []).join('\0') === (b.civitaiTags ?? []).join('\0') &&
    a.origin === b.origin &&
    a.duplicateOfVersionId === b.duplicateOfVersionId &&
    a.fileHashSha256 === b.fileHashSha256 &&
    a.modalityText === b.modalityText &&
    a.primaryFileName === b.primaryFileName
  )
}

/**
 * Keep previous object identity for unchanged inventory rows so memoized
 * Library cards skip re-render after refresh / sync.
 */
export function mergeInventoryPreserveIdentity(
  prev: InventoryRecord[],
  next: InventoryRecord[]
): InventoryRecord[] {
  if (prev === next) return prev
  if (!prev.length) return next
  if (!next.length) return next

  const prevById = new Map(prev.map((r) => [r.versionId, r]))
  let anyChange = prev.length !== next.length
  const out = next.map((row, index) => {
    const old = prevById.get(row.versionId)
    if (old !== prev[index]) anyChange = true
    if (old && sameInventoryRecord(old, row)) return old
    anyChange = true
    return row
  })
  return anyChange ? out : prev
}

/** `downloadedAt` DESC, like `ORDER BY downloaded_at DESC`; stable for equal times. */
function newerFirst(a: InventoryRecord, b: InventoryRecord): number {
  return a.downloadedAt < b.downloadedAt ? 1 : a.downloadedAt > b.downloadedAt ? -1 : 0
}

/**
 * Apply an inventory:getDelta result to a list sorted by `downloadedAt` DESC. Removed ids are dropped,
 * changed rows with the same `downloadedAt` are replaced in place (identity kept when equal), new or moved rows
 * are inserted in order. Nothing changed → `prev`.
 */
export function mergeInventoryDelta(prev: InventoryRecord[], delta: InventoryDeltaResult): InventoryRecord[] {
  if (!delta.upserted.length && !delta.removedIds.length) return prev
  const removed = new Set(delta.removedIds)
  const pending = new Map(delta.upserted.map((r) => [r.versionId, r]))
  let anyChange = false
  const kept: InventoryRecord[] = []
  for (const row of prev) {
    const next = pending.get(row.versionId)
    if (!next) {
      if (removed.has(row.versionId)) anyChange = true
      else kept.push(row)
      continue
    }
    anyChange = anyChange || !sameInventoryRecord(row, next)
    if (next.downloadedAt !== row.downloadedAt) continue
    pending.delete(row.versionId)
    kept.push(sameInventoryRecord(row, next) ? row : next)
  }
  if (!pending.size) return anyChange ? kept : prev
  const inserts = [...pending.values()].sort(newerFirst)
  const out: InventoryRecord[] = []
  let k = 0
  for (const row of inserts) {
    // Existing rows with the same time stay first.
    while (k < kept.length && newerFirst(kept[k], row) <= 0) out.push(kept[k++])
    out.push(row)
  }
  while (k < kept.length) out.push(kept[k++])
  return out
}

/**
 * 'apply' only when the state's base is this epoch and not older than the delta's `since`. A state holding
 * offline-masked previews reloads in full, so the previews come back once the drive is reachable.
 */
export function planInventoryDelta(
  state: { epoch: string; revision: number; previewsMasked?: boolean } | null,
  delta: InventoryDeltaResult
): 'apply' | 'full' {
  if (!state || state.previewsMasked || delta.full || delta.epoch !== state.epoch || delta.since > state.revision) return 'full'
  return 'apply'
}
