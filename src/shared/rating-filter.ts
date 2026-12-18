/** Civitai browsing-level bitmask: PG=1, PG-13=2, R=4, X=8, XXX=16 */
const NSFW_LEVEL = {
  PG: 1,
  PG13: 2,
  R: 4,
  X: 8,
  XXX: 16
} as const

export type RatingFilter =
  | 'all'
  | 'sfw'
  | 'nsfw'
  | 'pg'
  | 'pg-13'
  | 'r'
  | 'x'
  | 'xxx'
  | 'unrated'

export const RATING_FILTER_OPTIONS: RatingFilter[] = [
  'all',
  'sfw',
  'nsfw',
  'pg',
  'pg-13',
  'r',
  'x',
  'xxx',
  'unrated'
]

interface RatingFields {
  nsfw?: boolean
  nsfwLevel?: number
}

/** Highest tier shown on cards — same order as describeNsfwRating(). */
function effectiveRatingFilter(fields: RatingFields): RatingFilter {
  const level = fields.nsfwLevel ?? 0
  if (level > 0) {
    if (level & NSFW_LEVEL.XXX) return 'xxx'
    if (level & NSFW_LEVEL.X) return 'x'
    if (level & NSFW_LEVEL.R) return 'r'
    if (level & NSFW_LEVEL.PG13) return 'pg-13'
    if (level & NSFW_LEVEL.PG) return 'pg'
  }
  if (fields.nsfw === true) return 'nsfw'
  if (fields.nsfw === false) return 'sfw'
  return 'unrated'
}

export function matchesRatingFilter(fields: RatingFields, filter: RatingFilter): boolean {
  if (filter === 'all') return true
  return effectiveMatchesRatingFilter(effectiveRatingFilter(fields), filter)
}

function effectiveMatchesRatingFilter(effective: RatingFilter, filter: RatingFilter): boolean {
  if (filter === 'all') return true

  if (filter === 'unrated') return effective === 'unrated'

  if (filter === 'sfw') {
    return effective === 'sfw' || effective === 'pg'
  }

  if (filter === 'nsfw') {
    return effective === 'nsfw' || effective === 'r' || effective === 'x' || effective === 'xxx'
  }

  return effective === filter
}

export function countModelsByRatingFilter(
  models: RatingFields[],
  options: RatingFilter[] = RATING_FILTER_OPTIONS
): Record<RatingFilter, number> {
  const counts = {} as Record<RatingFilter, number>
  for (const opt of options) counts[opt] = 0
  // Each card's rating is worked out once, then each option takes the cards it matches.
  const byEffective = new Map<RatingFilter, number>()
  for (const m of models) {
    const effective = effectiveRatingFilter(m)
    byEffective.set(effective, (byEffective.get(effective) ?? 0) + 1)
  }
  for (const opt of options) {
    for (const [effective, n] of byEffective) {
      if (effectiveMatchesRatingFilter(effective, opt)) counts[opt] += n
    }
  }
  return counts
}

/** Map UI rating filter to Civitai API content param for browse crawl. */
export function ratingFilterToApiContent(filter: RatingFilter): 'all' | 'sfw' | 'nsfw' {
  if (filter === 'sfw' || filter === 'pg') return 'sfw'
  if (filter === 'nsfw' || filter === 'r' || filter === 'x' || filter === 'xxx') return 'nsfw'
  return 'all'
}

export function patchForRatingLevel(level: number): { nsfwLevel: number; isNsfw: boolean } {
  const isExplicit = (level & (NSFW_LEVEL.R | NSFW_LEVEL.X | NSFW_LEVEL.XXX)) !== 0
  return { nsfwLevel: level, isNsfw: isExplicit || level > NSFW_LEVEL.PG13 }
}
