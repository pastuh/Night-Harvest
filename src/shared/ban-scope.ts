import type { CivitaiDomain } from './types'
import { baseModelsMatch } from './base-model-label'

export type BanScopeVersion = { id: number; name?: string; baseModel: string }
export type BanScopeRequest = {
  modelId: number
  versionId?: number
  baseModel?: string
  sourceDomain?: CivitaiDomain
  knownVersions?: BanScopeVersion[]
}
export type BanScopeResult = {
  versionId?: number
  versionName?: string
  baseModel?: string
  hasOtherVersions: boolean
}
export type BanScope = 'version' | 'model'
export type BanScopeTarget = BanScopeRequest & { modelName: string; versionName?: string }

/** Count distinct versions of the selected base, regardless of current page filters. */
export function banScopeFromVersions(request: BanScopeRequest, versions: BanScopeVersion[]): BanScopeResult {
  const byId = new Map(versions.filter(row => row.id > 0).map(row => [row.id, row]))
  const selected = request.versionId && request.versionId > 0
    ? byId.get(request.versionId)
    : [...byId.values()].find(row => !request.baseModel || baseModelsMatch(row.baseModel, request.baseModel))
  const versionId = request.versionId && request.versionId > 0 ? request.versionId : selected?.id
  const baseModel = selected?.baseModel || request.baseModel
  return {
    versionId,
    versionName: selected?.name,
    baseModel,
    hasOtherVersions: Boolean(versionId && baseModel && [...byId.values()].some(row =>
      row.id !== versionId && baseModelsMatch(row.baseModel, baseModel)))
  }
}
