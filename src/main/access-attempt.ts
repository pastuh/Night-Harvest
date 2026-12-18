import type { AccessAttemptRequest } from '../shared/types'

const TEXT_FIELDS = ['modelName', 'versionName', 'previewUrl', 'routingTag', 'modelType', 'baseModel', 'author'] as const
const NUMBER_FIELDS = ['fileSizeBytes', 'nsfwLevel'] as const

const isPositiveId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

/**
 * The `download:accessAttempt` IPC arguments — exactly one plain object with positive integer
 * ids. Returns null for anything else (rejected as invalid). Only known fields are copied.
 */
export function parseAccessAttempt(args: readonly unknown[]): AccessAttemptRequest | null {
  if (args.length !== 1) return null
  const raw = args[0]
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || 'length' in raw) return null
  const proto = Object.getPrototypeOf(raw)
  if (proto !== Object.prototype && proto !== null) return null
  const value = raw as Record<string, unknown>
  if (!isPositiveId(value.modelId) || !isPositiveId(value.versionId)) return null
  const out: AccessAttemptRequest = { modelId: value.modelId, versionId: value.versionId }
  if (value.sourceDomain !== undefined) {
    if (value.sourceDomain !== 'com' && value.sourceDomain !== 'red') return null
    out.sourceDomain = value.sourceDomain
  }
  for (const key of TEXT_FIELDS) {
    const field = value[key]
    if (field === undefined) continue
    if (typeof field !== 'string') return null
    out[key] = field
  }
  for (const key of NUMBER_FIELDS) {
    const field = value[key]
    if (field === undefined) continue
    if (typeof field !== 'number' || !Number.isFinite(field)) return null
    out[key] = field
  }
  if (value.nsfw !== undefined) {
    if (typeof value.nsfw !== 'boolean') return null
    out.nsfw = value.nsfw
  }
  if (value.civitaiTags !== undefined) {
    if (!Array.isArray(value.civitaiTags) || !value.civitaiTags.every((tag) => typeof tag === 'string')) return null
    out.civitaiTags = [...value.civitaiTags]
  }
  return out
}
