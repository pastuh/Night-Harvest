import { PreviewThumb } from './PreviewThumb'
import type { ModelCardPreviewSource, VideoPreviewAvailability } from '../utils/model-card-preview'

type Side = {
  urls: string[]
  videoUrl?: string
  label: 'H' | 'L'
  videoAvailability?: VideoPreviewAvailability
  videoFetch?: ModelCardPreviewSource
  onAllFailed?: () => void
  unavailable?: boolean
  load?: boolean
  previewVersionId?: number
}

interface Props {
  high: Side
  low: Side
  className?: string
  browseVideoPreviews?: boolean
}

export function SplitPairThumbnail({
  high,
  low,
  className,
  browseVideoPreviews = false
}: Props) {
  return (
    <div className={['split-pair-thumb', className].filter(Boolean).join(' ')}>
      <div className="split-pair-thumb-side is-high" data-preview-version={high.previewVersionId}>
        <span className="split-pair-tier-badge is-high" aria-hidden>
          {high.label}
        </span>
        <PreviewThumb
          urls={high.urls}
          videoUrl={high.videoUrl}
          videoPreviews={browseVideoPreviews}
          videoAvailability={high.videoAvailability}
          videoFetch={high.videoFetch}
          onAllFailed={high.onAllFailed}
          unavailable={high.unavailable}
          className="split-pair-thumb-img"
          loading={high.load === undefined ? 'lazy' : 'eager'}
          load={high.load}
        />
      </div>
      <div className="split-pair-thumb-divider" aria-hidden />
      <div className="split-pair-thumb-side is-low" data-preview-version={low.previewVersionId}>
        <span className="split-pair-tier-badge is-low" aria-hidden>
          {low.label}
        </span>
        <PreviewThumb
          urls={low.urls}
          videoUrl={low.videoUrl}
          videoPreviews={browseVideoPreviews}
          videoAvailability={low.videoAvailability}
          videoFetch={low.videoFetch}
          onAllFailed={low.onAllFailed}
          unavailable={low.unavailable}
          className="split-pair-thumb-img"
          loading={low.load === undefined ? 'lazy' : 'eager'}
          load={low.load}
        />
      </div>
    </div>
  )
}
