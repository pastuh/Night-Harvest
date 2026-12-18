import { createContext, useContext, useMemo, type ReactNode } from 'react'

// Tags hidden from view with the Tag folders × (`concealedTags`). Display only: routing, bans, pause and
// downloads still see every tag, so filter what is drawn, never the tags fed to that logic. "Show hidden tags"
// (`showConcealedTags`) draws them again.

export function concealedTagKey(tag: string): string {
  return tag.trim().toLowerCase()
}

export interface TagVisibility {
  /** True when the tag is on the hidden list (also while the switch shows it). */
  isConcealed: (tag: string) => boolean
  /** True when the tag must not be drawn now. */
  isHidden: (tag: string) => boolean
  showConcealed: boolean
}

export function makeTagVisibility(concealedTags: readonly string[] | undefined, showConcealed: boolean): TagVisibility {
  const keys = new Set((concealedTags ?? []).map(concealedTagKey).filter(Boolean))
  const isConcealed = (tag: string) => keys.size > 0 && keys.has(concealedTagKey(tag))
  return {
    isConcealed,
    isHidden: (tag) => !showConcealed && isConcealed(tag),
    showConcealed
  }
}

const NONE = makeTagVisibility([], false)
const TagVisibilityContext = createContext<TagVisibility>(NONE)

export function TagVisibilityProvider({
  concealedTags,
  showConcealedTags,
  children
}: {
  concealedTags: readonly string[] | undefined
  showConcealedTags: boolean
  children: ReactNode
}) {
  const key = (concealedTags ?? []).join('\u0000')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const value = useMemo(() => makeTagVisibility(concealedTags, showConcealedTags), [key, showConcealedTags])
  return <TagVisibilityContext.Provider value={value}>{children}</TagVisibilityContext.Provider>
}

export function useTagVisibility(): TagVisibility {
  return useContext(TagVisibilityContext)
}

/** Tags to draw: hidden ones removed (the list itself is never changed). */
export function visibleTags<T extends string>(tags: readonly T[], visibility: TagVisibility): T[] {
  return tags.filter((tag) => !visibility.isHidden(tag))
}
