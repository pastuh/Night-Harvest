import type { TagCount, TagFolderRule } from '../../../shared/types'
import { compareTagNames, parseTagRuleNames } from '../../../shared/tag-routing'

/** Browse card menu "assign tag" picks: tag folder names and subfolders, then the visible result tags, sorted. */
export function buildBaseFolderTagSuggestions(
  tagRules: readonly Pick<TagFolderRule, 'tagName' | 'subfolderName'>[],
  tagsInResults: readonly Pick<TagCount, 'name'>[] | undefined,
  visibility: { isHidden: (tag: string) => boolean }
): string[] {
  const names = new Set<string>()
  for (const rule of tagRules) {
    for (const n of parseTagRuleNames(rule.tagName)) {
      const t = n.trim()
      if (t) names.add(t)
    }
    const sub = rule.subfolderName?.trim()
    if (sub) names.add(sub)
  }
  for (const tag of tagsInResults ?? []) {
    if (tag.name.trim() && !visibility.isHidden(tag.name)) names.add(tag.name.trim())
  }
  return [...names].sort(compareTagNames)
}
