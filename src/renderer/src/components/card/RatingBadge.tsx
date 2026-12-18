import type { NsfwRatingInfo } from '../../../../shared/nsfw-rating'
import { useT } from '../../i18n/context'

/**
 * The content-rating badge of every model card; renders nothing without a rating.
 * `variantClassName` goes before the tier class, `className` after it (the class strings the cards wrote before).
 */
export function RatingBadge({
  rating,
  className,
  variantClassName
}: {
  rating: NsfwRatingInfo | null | undefined
  className?: string
  variantClassName?: string
}) {
  const t = useT()
  if (!rating) return null
  const classes = ['nsfw-rating-badge', variantClassName, `tier-${rating.tier}`, className].filter(Boolean).join(' ')
  return (
    <span className={classes} title={t('common.contentRatingTitle', { label: rating.label })}>
      {rating.label}
    </span>
  )
}
