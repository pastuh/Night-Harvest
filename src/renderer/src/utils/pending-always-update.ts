import type { InventoryRecord, PendingVersion } from '../../../shared/types'
import { idMatchesListSearch, textMatchesListSearch } from '../../../shared/list-search'
import type { AutoUpdateModel } from '../hooks/useAutoUpdateModels'

/**
 * Updates tab +N: active offers still waiting for the user. An Always update offer leaves the Updates list only
 * once it is queued / downloading / done (in the strip), and those are not counted; one that
 * is not in the queue (Manual queue mode, Early access, failed) stays on the list and in this count.
 */
export function countPendingBadgeOffers(
  pending: readonly PendingVersion[],
  opts: {
    ownedVersionIds: ReadonlySet<number>
    inPipelineVersionIds: ReadonlySet<number>
    completedVersionIds: ReadonlySet<number>
    bannedModelIds: ReadonlySet<number>
  }
): number {
  let n = 0
  for (const p of pending) {
    if (p.skipped || p.forgotten) continue
    if (opts.ownedVersionIds.has(p.versionId)) continue
    if (opts.inPipelineVersionIds.has(p.versionId)) continue
    if (opts.completedVersionIds.has(p.versionId)) continue
    if (opts.bannedModelIds.has(p.modelId)) continue
    n++
  }
  return n
}

/** Queue states that put an offer in the download strip (an Always update offer then leaves Updates). */
export function isInDownloadPipeline(status: string | undefined): boolean {
  return status === 'queued' || status === 'downloading' || status === 'done'
}

export interface AlwaysUpdateModelRow {
  modelId: number
  modelName: string
  enabledAt: string
  /** Current offers of the model (forgotten ones left out), oldest first. */
  offers: PendingVersion[]
}

/** The Updates "Always update" view — every auto-update model, also one without a current offer. */
export function alwaysUpdateModelRows(
  models: readonly AutoUpdateModel[],
  pending: readonly PendingVersion[],
  search: string
): AlwaysUpdateModelRow[] {
  const offersByModel = new Map<number, PendingVersion[]>()
  for (const p of pending) {
    if (p.forgotten) continue
    const list = offersByModel.get(p.modelId)
    if (list) list.push(p)
    else offersByModel.set(p.modelId, [p])
  }
  const q = search.trim().toLowerCase()
  const rows: AlwaysUpdateModelRow[] = []
  for (const model of models) {
    const offers = offersByModel.get(model.modelId) ?? []
    const modelName = model.modelName.trim() || offers[0]?.modelName || ''
    if (q) {
      const hay = `${modelName} ${offers.map((o) => `${o.versionName} ${o.author ?? ''}`).join(' ')}`.toLowerCase()
      if (!idMatchesListSearch(q, model.modelId, ...offers.map((o) => o.versionId)) && !textMatchesListSearch(hay, q)) continue
    }
    rows.push({ modelId: model.modelId, modelName, enabledAt: model.enabledAt, offers })
  }
  return rows
}

/**
 * Models turned off in the Always update view keep their card (dimmed) until the view is
 * left. They go back to their slot in the table order (newest turned on first, `enabled_at DESC`).
 */
export function withTurnedOffModels(
  models: readonly AutoUpdateModel[],
  turnedOff: ReadonlyMap<number, AutoUpdateModel>
): readonly AutoUpdateModel[] {
  if (!turnedOff.size) return models
  const ids = new Set(models.map((row) => row.modelId))
  const held = [...turnedOff.values()].filter((row) => !ids.has(row.modelId))
  if (!held.length) return models
  const merged = [...models]
  for (const row of held) {
    const at = merged.findIndex((other) => other.enabledAt < row.enabledAt)
    merged.splice(at < 0 ? merged.length : at, 0, row)
  }
  return merged
}

/**
 * The owned version an Always update card without a current offer shows — the newest one
 * (highest version id) in the whole library, not the first record of the model.
 */
export function newestOwnedByModel(
  library: readonly InventoryRecord[],
  modelIds: ReadonlySet<number>
): Map<number, InventoryRecord> {
  const map = new Map<number, InventoryRecord>()
  if (!modelIds.size) return map
  for (const record of library) {
    if (!modelIds.has(record.modelId)) continue
    const best = map.get(record.modelId)
    if (!best || record.versionId > best.versionId) map.set(record.modelId, record)
  }
  return map
}
