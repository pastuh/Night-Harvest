/**
 * Browse (SearchBrowsePanel) is memo'd on what it shows. The crawl progress / page meta objects are new on every
 * crawl tick, mostly with only the detail text or counters changed, which Browse does not show. These are the fields
 * it reads; a field Browse starts to read must be listed here too.
 */
export const BROWSE_CRAWL_PROGRESS_FIELDS = ['phase', 'galleryStats', 'apiModelsOnPage'] as const
export const BROWSE_CRAWL_PAGE_META_FIELDS = ['catalogComplete', 'hasMorePages', 'galleryStats'] as const

function sameFields(a: unknown, b: unknown, fields: readonly string[]): boolean {
  if (Object.is(a, b)) return true
  if (a == null || b == null || typeof a !== 'object' || typeof b !== 'object') return false
  const ao = a as Record<string, unknown>
  const bo = b as Record<string, unknown>
  return fields.every((field) => Object.is(ao[field], bo[field]))
}

/** memo comparator: crawlProgress / crawlPageMeta on the fields Browse reads, every other prop by identity. */
export function browsePanelPropsEqual<P extends object>(prev: P, next: P): boolean {
  const a = prev as Record<string, unknown>
  const b = next as Record<string, unknown>
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const key of keys) {
    if (key === 'crawlProgress') {
      if (!sameFields(a[key], b[key], BROWSE_CRAWL_PROGRESS_FIELDS)) return false
    } else if (key === 'crawlPageMeta') {
      if (!sameFields(a[key], b[key], BROWSE_CRAWL_PAGE_META_FIELDS)) return false
    } else if (!Object.is(a[key], b[key])) {
      return false
    }
  }
  return true
}
