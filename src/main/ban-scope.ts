import type { CivitaiClientPool } from '../shared/civitai-client-pool'
import type { BanScopeRequest, BanScopeResult, BanScopeVersion } from '../shared/ban-scope'
import { banScopeFromVersions } from '../shared/ban-scope'
import * as inventory from './inventory'

// Only queried on a Ban action/menu, never during startup or for every gallery card.
const cache = new WeakMap<CivitaiClientPool, Map<string, { until: number; promise: Promise<BanScopeVersion[]> }>>()

export async function resolveModelBanScope(pool: CivitaiClientPool, request: BanScopeRequest): Promise<BanScopeResult> {
  if (!Number.isSafeInteger(request.modelId) || request.modelId <= 0) throw new Error('A Civitai model id is required')
  const owned = inventory.getVersionsForModel(request.modelId)
  const card = request.versionId ? inventory.getBrowseCardCache([request.versionId]).get(request.versionId) : undefined
  const local: BanScopeVersion[] = [
    ...owned.map(row => ({ id: row.versionId, name: row.versionName, baseModel: row.baseModel })),
    ...(request.knownVersions ?? [])
  ]
  if (card?.id === request.modelId) local.push({ id: card.versionId, name: card.versionName, baseModel: card.baseModel })
  const hinted = banScopeFromVersions(request, local)
  if (hinted.hasOtherVersions) return hinted

  const domain = request.sourceDomain ?? card?.sourceDomain ?? owned[0]?.civitaiDomain ?? pool.primary().getDomain()
  let entries = cache.get(pool)
  if (!entries) { entries = new Map(); cache.set(pool, entries) }
  const key = `${domain}:${request.modelId}`
  let entry = entries.get(key)
  if (!entry || entry.until <= Date.now()) {
    const promise = (async () => {
      for (const source of [domain, domain === 'red' ? 'com' : 'red'] as const) {
        try {
          const model = await pool.forDomain(source).getModel(request.modelId, { pace: 'interactive' })
          if (model.id !== request.modelId) continue
          if (model.modelVersions?.length) return model.modelVersions.map(row => ({ id: row.id, name: row.name, baseModel: row.baseModel }))
        } catch { /* Offline/deleted: keep the known version scope; never infer a model-wide ban. */ }
      }
      return []
    })()
    entry = { until: Date.now() + 60_000, promise }
    entries.set(key, entry)
    if (entries.size > 200) entries.delete(entries.keys().next().value!)
  }
  return banScopeFromVersions(request, [...local, ...await entry.promise])
}
