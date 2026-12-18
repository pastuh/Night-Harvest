// The download the renderer can ask for (library preview) goes only
// to https Civitai hosts, every redirect hop included, and stops at a byte limit: the Content-Length first, then the
// bytes actually read.

import { isCivitaiMediaUrl } from '../shared/civitai-media-url'

const MAX_REDIRECTS = 5

export type MediaFetch = (input: string, init: RequestInit) => Promise<Response>

/** GET that follows redirects by hand, so every hop is checked. Null when a hop is not a Civitai media URL. */
export async function fetchCivitaiMedia(
  url: string,
  init: RequestInit,
  fetchImpl: MediaFetch = (input, options) => fetch(input, options)
): Promise<Response | null> {
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isCivitaiMediaUrl(current)) return null
    const res = await fetchImpl(current, { ...init, redirect: 'manual' })
    if (res.status < 300 || res.status >= 400) return res
    const location = res.headers.get('location')
    await res.body?.cancel().catch(() => {})
    if (!location) return null
    try {
      current = new URL(location, current).href
    } catch {
      return null
    }
  }
  return null
}

function declaredLength(res: Response): number | null {
  const raw = res.headers.get('content-length')
  if (raw === null || !/^\d+$/.test(raw.trim())) return null
  return Number(raw)
}

/** The whole body, or null when it is (or turns out) larger than `maxBytes`. */
export async function readLimitedBody(res: Response, maxBytes: number): Promise<Buffer | null> {
  const declared = declaredLength(res)
  if (declared !== null && declared > maxBytes) {
    await res.body?.cancel().catch(() => {})
    return null
  }
  if (!res.body) return Buffer.alloc(0)
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks, total)
}
