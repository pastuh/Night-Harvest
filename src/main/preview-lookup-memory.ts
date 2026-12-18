/**
 * Short-lived memory of preview-cache file lookups (preview-cache-sync.ts). No imports, so the cache
 * writers and the evictor can clear it without pulling in settings or Electron.
 */
const LOOKUP_MEMORY_MS = 5_000
const LOOKUP_MEMORY_MAX = 20_000
const lookupMemory = new Map<string, { path: string | null; at: number }>()

/** The remembered result for a cache file path, or undefined when unknown or older than a few seconds. */
export function rememberedPreviewLookup(path: string, now: number): { path: string | null } | undefined {
  const known = lookupMemory.get(path)
  return known && now - known.at < LOOKUP_MEMORY_MS ? known : undefined
}

export function rememberPreviewLookup(path: string, found: string | null, now: number): void {
  if (lookupMemory.size >= LOOKUP_MEMORY_MAX) lookupMemory.clear()
  lookupMemory.set(path, { path: found, at: now })
}

/**
 * The preview cache folder changed: forget remembered lookups. A write or removal of one file names
 * its cache path and forgets that lookup only; no path (eviction moves many files) clears the whole memory.
 */
export function notePreviewCacheChanged(path?: string): void {
  if (path === undefined) lookupMemory.clear()
  else lookupMemory.delete(path)
}
