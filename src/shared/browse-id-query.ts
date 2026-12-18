import { getModelPageUrl } from './utils'

/** Which Civitai id a Browse id search asks for: `any` = model id, then version id (a bare number). */
export type BrowseIdKind = 'any' | 'model' | 'version'

export interface BrowseIdQuery {
  kind: BrowseIdKind
  id: number
  /** A pasted Civitai link: its model page (the link's domain and version), for the miss "Open" button. */
  openUrl?: string
}

const BARE = /^\d+$/
const PREFIX = /^([mv])\s*:\s*(\d+)$/i
// civitai.com / civitai.red model page, scheme and www optional: /models/<id>[/slug][/][?query][#hash]
const LINK = /^(?:https?:\/\/)?(?:www\.)?civitai\.(com|red)\/models\/(\d+)(?:\/[^\s/?#]*)?\/?(?:\?([^\s#]*))?(?:#\S*)?$/i

const toId = (digits: string): number | null => {
  const n = Number(digits)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

/**
 * The Browse search id forms. A number can be both a model id and another model's version id,
 * so `m:123` asks only for a model id, `v:123` only for a version id, and a pasted Civitai link only for its
 * model; a bare number keeps the model-then-version order. Anything else is a text search (null).
 */
export function parseBrowseIdQuery(raw: string): BrowseIdQuery | null {
  const q = raw.trim()
  if (!q) return null
  if (BARE.test(q)) {
    const id = toId(q)
    return id ? { kind: 'any', id } : null
  }
  const prefix = PREFIX.exec(q)
  if (prefix) {
    const id = toId(prefix[2]!)
    return id ? { kind: prefix[1]!.toLowerCase() === 'm' ? 'model' : 'version', id } : null
  }
  const link = LINK.exec(q)
  if (link) {
    const id = toId(link[2]!)
    if (!id) return null
    const domain = link[1]!.toLowerCase() === 'com' ? 'com' : 'red'
    const versionDigits = new URLSearchParams(link[3] ?? '').get('modelVersionId') ?? ''
    const versionId = BARE.test(versionDigits) ? toId(versionDigits) : null
    return { kind: 'model', id, openUrl: getModelPageUrl(domain, id, versionId ?? undefined) }
  }
  return null
}

/** Whether a model / version id pair is the one an id form asks for (`any`: either id). */
export function browseIdQueryMatches(query: BrowseIdQuery, modelId: number, versionId: number): boolean {
  if (query.kind === 'model') return modelId === query.id
  if (query.kind === 'version') return versionId === query.id
  return modelId === query.id || versionId === query.id
}

export function normalizeBrowseIdKind(raw: unknown): BrowseIdKind {
  return raw === 'model' || raw === 'version' ? raw : 'any'
}
