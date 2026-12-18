import { useT } from '../../i18n/context'

/**
 * Placeholder cards in the gallery grid while a list's first read is pending, so an empty
 * list is never shown before the data arrived.
 */
export function CardGridSkeleton({ count = 8 }: { count?: number }) {
  const t = useT()
  return (
    <div className="gallery-grid ui-skeleton-grid" role="progressbar" aria-busy="true" aria-label={t('ui.loadingList')}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="ui-skeleton-card" aria-hidden="true">
          <div className="ui-skeleton-thumb" />
          <div className="ui-skeleton-line" />
          <div className="ui-skeleton-line ui-skeleton-line-short" />
        </div>
      ))}
    </div>
  )
}
