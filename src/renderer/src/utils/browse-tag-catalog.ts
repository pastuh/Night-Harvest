import type { WatchRuleTestModel } from '../../../shared/types'
import { preferBrowseModel } from '../../../shared/utils'

/** Browse tag sidebar catalog: one merged card per version id, kept across crawl pages. */
export type TagCatalog = {
  cards: Map<number, WatchRuleTestModel>
  /** The card object last merged into each entry, while merging it again would change nothing. */
  merged: Map<number, WatchRuleTestModel>
}

export function createTagCatalog(): TagCatalog {
  return { cards: new Map(), merged: new Map() }
}

/**
 * Merges crawl cards into the catalog; true when an entry changed. A crawl page keeps most card objects, so a card
 * object that was the last one merged into its entry is skipped (merging it again cannot change the entry). A card only
 * inserted is merged once more on its next pass (that pass can still tidy its tags / nsfw level).
 */
export function mergeIntoTagCatalog(catalog: TagCatalog, models: readonly WatchRuleTestModel[]): boolean {
  const { cards, merged } = catalog
  let changed = false
  for (const m of models) {
    const key = m.versionId
    if (merged.get(key) === m) continue
    const prev = cards.get(key)
    if (!prev) {
      cards.set(key, m)
      merged.delete(key)
      changed = true
      continue
    }
    const next = preferBrowseModel(prev, m)
    merged.set(key, m)
    // preferBrowseModel always allocates — only bump the catalog when tags/flags actually move.
    if (
      next.tags.length === prev.tags.length &&
      next.inInventory === prev.inInventory &&
      next.isBanned === prev.isBanned &&
      next.nsfw === prev.nsfw &&
      next.nsfwLevel === prev.nsfwLevel
    ) {
      continue
    }
    cards.set(key, next)
    changed = true
  }
  return changed
}
