import type { WatchRuleTestModel } from '../../../shared/types'
import { preferBrowseModel } from '../../../shared/utils'

/**
 * The crawl-copy map key — the version id number for a version card, `m:<model id>` otherwise. The same cards
 * share a key as with browseModelDedupeKey, without a new string per version card on every crawl page.
 */
export function browseCardLookupKey(m: WatchRuleTestModel): number | string {
  return m.versionId > 0 ? m.versionId : `m:${m.id}`
}

/** The newest crawl copy of each card by browseCardLookupKey (the last one wins), built in one loop. */
export function currentCardsByLookupKey(
  currentModels: readonly WatchRuleTestModel[] | undefined
): Map<number | string, WatchRuleTestModel> {
  const byKey = new Map<number | string, WatchRuleTestModel>()
  if (!currentModels) return byKey
  for (const card of currentModels) byKey.set(browseCardLookupKey(card), card)
  return byKey
}

/**
 * Browse cards with the newest crawl copy of each card laid over the (possibly deferred) gallery result; the gallery's
 * own preview wins when it has one. A card whose newest copy is the same object stays as it is, and with nothing
 * newer the gallery list itself comes back (no copy of tens of thousands of cards per queue change; memo'd cards keep
 * their props).
 */
export function mergeCurrentBrowseCards(
  sampleModels: WatchRuleTestModel[],
  currentCardsByKey: Map<number | string, WatchRuleTestModel>
): WatchRuleTestModel[] {
  if (!currentCardsByKey.size) return sampleModels
  let changed = false
  const out = sampleModels.map(card => {
    const latest = currentCardsByKey.get(browseCardLookupKey(card))
    if (!latest || latest === card) return card
    changed = true
    return { ...card, ...latest,
      previewUrl: card.previewUrl ?? latest.previewUrl,
      previewUrls: card.previewUrls?.length ? card.previewUrls : latest.previewUrls }
  })
  return changed ? out : sampleModels
}

/**
 * Browse's card list – every card of the lists (in order) through `adjust`, one card per browseCardLookupKey
 * (later copies merged in with preferBrowseModel), in first-seen order. A Map keeps the order its keys were first set,
 * so no second pass with a key set is needed.
 */
export function mergeBrowseCardLists(
  lists: readonly (readonly WatchRuleTestModel[])[],
  adjust: (raw: WatchRuleTestModel) => WatchRuleTestModel
): WatchRuleTestModel[] {
  const byKey = new Map<number | string, WatchRuleTestModel>()
  for (const list of lists) {
    for (const raw of list) {
      const card = adjust(raw)
      const key = browseCardLookupKey(card)
      const existing = byKey.get(key)
      byKey.set(key, existing ? preferBrowseModel(existing, card) : card)
    }
  }
  return [...byKey.values()]
}
