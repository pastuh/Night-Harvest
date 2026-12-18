import type { WatchRule, WatchRuleTestModel, WatchRuleTestResult } from './types'
import { aggregateResultTags } from './utils'

/** Stable signature of Browse rule fields that affect API crawl/search. */
export function watchRuleCrawlSignature(rule: WatchRule): string {
  return JSON.stringify({
    enabled: rule.enabled !== false,
    query: (rule.query ?? '').trim(),
    baseModels: (rule.baseModels ?? '').trim(),
    modelType: rule.modelType,
    contentFilter: rule.contentFilter ?? 'all',
    modelId: rule.modelId ?? null,
    sort: rule.sort ?? 'Newest',
    period: rule.period ?? 'AllTime',
    checkpointType: rule.checkpointType ?? '',
    username: (rule.username ?? '').trim()
  })
}

export function watchRulesCrawlChanged(previous: WatchRule[], next: WatchRule[]): boolean {
  const prevById = new Map(previous.map((r) => [r.id, r]))
  const nextIds = new Set(next.map((r) => r.id))

  for (const rule of next) {
    const prev = prevById.get(rule.id)
    if (!prev || watchRuleCrawlSignature(prev) !== watchRuleCrawlSignature(rule)) return true
  }
  for (const prev of previous) {
    if (!nextIds.has(prev.id)) return true
  }
  return false
}

function parseWatchRuleBaseModels(baseModels: string | undefined): Set<string> {
  const bases = new Set<string>()
  for (const part of (baseModels ?? '').split(/[,|]/)) {
    const b = part.trim().toLowerCase()
    if (b) bases.add(b)
  }
  return bases
}

/** Harvest gallery row matches one rule's model type + baseModels filter. */
export function browseModelMatchesWatchRuleHarvest(
  model: Pick<WatchRuleTestModel, 'baseModel' | 'type'>,
  rule: WatchRule
): boolean {
  if (!rule.enabled) return false
  const mt = (model.type || '').toUpperCase()
  const isCheckpoint = mt.includes('CHECKPOINT')
  if (isCheckpoint !== (rule.modelType === 'Checkpoint')) return false
  const ruleBases = parseWatchRuleBaseModels(rule.baseModels)
  if (!ruleBases.size) return true
  const bm = (model.baseModel ?? '').trim().toLowerCase()
  if (!bm) return false
  return ruleBases.has(bm)
}

/**
 * Matches a card against any of the enabled rules, like browseModelMatchesWatchRuleHarvest per rule (the Harvest grid
 * scope runs over every card on each crawl page) — each rule's base list is parsed once and each card type / base model
 * string is normalised once per matcher.
 */
function harvestScopeMatcher(
  enabled: WatchRule[]
): (model: Pick<WatchRuleTestModel, 'baseModel' | 'type'>) => boolean {
  // Per side (not checkpoint / checkpoint): a rule with no base filter takes every card, else the union of the rules' bases.
  const sides = [false, true].map((checkpoint) => {
    const bases = enabled
      .filter((r) => (r.modelType === 'Checkpoint') === checkpoint)
      .map((r) => parseWatchRuleBaseModels(r.baseModels))
    return {
      any: bases.length > 0,
      all: bases.some((b) => b.size === 0),
      bases: new Set(bases.flatMap((b) => [...b]))
    }
  })
  const checkpointByType = new Map<string, boolean>()
  const baseByRaw = new Map<string, string>()
  return (model) => {
    const type = model.type || ''
    let checkpoint = checkpointByType.get(type)
    if (checkpoint === undefined) {
      checkpoint = type.toUpperCase().includes('CHECKPOINT')
      checkpointByType.set(type, checkpoint)
    }
    const side = sides[checkpoint ? 1 : 0]
    if (!side.any) return false
    if (side.all) return true
    const raw = model.baseModel ?? ''
    let bm = baseByRaw.get(raw)
    if (bm === undefined) {
      bm = raw.trim().toLowerCase()
      baseByRaw.set(raw, bm)
    }
    return bm !== '' && side.bases.has(bm)
  }
}

/**
 * Scope live harvest gallery to draft/saved rules visible in the UI.
 * Hides cards from disabled rules or other base models before Save.
 */
export function filterBrowseResultForWatchRules(
  result: WatchRuleTestResult,
  scopeRules: WatchRule[]
): WatchRuleTestResult {
  const enabled = scopeRules.filter((r) => r.enabled)
  if (!enabled.length) {
    return {
      ...result,
      sampleModels: [],
      totalItems: 0,
      tagsInResults: [],
      baseModelsInResults: []
    }
  }
  const matches = harvestScopeMatcher(enabled)
  const models = result.sampleModels
  let i = 0
  while (i < models.length && matches(models[i])) i++
  if (i === models.length) return result
  const filtered = models.slice(0, i)
  for (i++; i < models.length; i++) if (matches(models[i])) filtered.push(models[i])
  return {
    ...result,
    sampleModels: filtered,
    totalItems: filtered.length,
    tagsInResults: aggregateResultTags(filtered),
    baseModelsInResults: [...new Set(filtered.map((m) => m.baseModel).filter(Boolean))]
  }
}
