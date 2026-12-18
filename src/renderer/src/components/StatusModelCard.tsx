import type { MouseEvent, PointerEvent, ReactNode } from 'react'
import { memo, useId } from 'react'
import { CardShell } from './card/CardShell'
import { cardClickHandler, type CardActionHandlers, type CardPage } from './card/card-contract'
import { PreviewThumb } from './PreviewThumb'
import { mapPreviewSrcs } from '../utils/preview-src'
import { modelNameText } from '../utils/civitai-labels'
import { useT } from '../i18n/context'
import { useOffscreenPause } from '../hooks/useOffscreenPause'

import type { ModelCardPreviewSource, VideoPreviewAvailability } from '../utils/model-card-preview'

interface Props {
  title: string
  meta?: ReactNode
  badges?: ReactNode
  details?: ReactNode
  previewUrl?: string
  previewUrls?: string[]
  videoUrl?: string
  videoPreviews?: boolean
  videoAvailability?: VideoPreviewAvailability
  videoFetch?: ModelCardPreviewSource
  /** Overlay label on the preview (e.g. queued · paused) — same placement as Browse. */
  statusFoot?: string
  /** Badges inside the thumb (e.g. EA Wait/Buzz bottom-right). */
  thumbBadges?: ReactNode
  /** Full-thumb shimmer while Incomplete Recheck probes this card. */
  thumbChecking?: boolean
  /** Extra controls next to the title (e.g. Ban ×). Clicks do not open the card. */
  titleActions?: ReactNode
  /** The page whose card contract (CARD_ACTIONS) routes the card click and keys. */
  cardPage: CardPage
  /** The handler per page: Missing details, Updates seen in Mark-seen mode; none = not clickable. */
  cardActions?: CardActionHandlers
  /** 'roving': an article named by the title; the grid runs useCardRoving. Default = today. */
  cardFocus?: 'button' | 'roving'
  onContextMenu?: (e: MouseEvent) => void
  /** Action buttons under the card body. Omit when title actions cover everything. */
  actions?: ReactNode
  className?: string
  /** Keep a reviewed placeholder from shrinking and moving the following grid rows. */
  preserveHeight?: boolean
  /** When set, Missing tab may mark this ban as seen (full card + pointer). */
  dataBanSeenPending?: number
  onPointerEnter?: (e: PointerEvent<HTMLDivElement>) => void
  onPointerLeave?: (e: PointerEvent<HTMLDivElement>) => void
  /** Re-fetch preview when every thumbnail candidate fails to load. */
  onPreviewAllFailed?: () => void
  previewUnavailable?: boolean
  /** Lazy by default so offscreen cards do not compete with visible previews. */
  previewLoading?: 'lazy' | 'eager'
  /** Lets the page prefer preview fetches for cards actually on screen. */
  previewVersionId?: number
  /** The Updates Always update view (one card per model) names the model on the card. */
  dataModelId?: number
}

export const StatusModelCard = memo(function StatusModelCard({
  title,
  meta,
  badges,
  details,
  previewUrl,
  previewUrls,
  videoUrl,
  videoPreviews = false,
  videoAvailability,
  videoFetch,
  statusFoot,
  thumbBadges,
  thumbChecking = false,
  actions,
  titleActions,
  cardPage,
  cardActions,
  cardFocus = 'button',
  onContextMenu,
  className,
  preserveHeight,
  dataBanSeenPending,
  onPointerEnter,
  onPointerLeave,
  onPreviewAllFailed,
  previewUnavailable,
  previewLoading = 'lazy',
  previewVersionId,
  dataModelId
}: Props) {
  const t = useT()
  const pauseOffscreen = useOffscreenPause()
  const clickable = cardClickHandler(cardPage, cardActions) != null
  const titleId = useId()
  const roving = cardFocus === 'roving'
  const thumbUrls = mapPreviewSrcs(
    previewUrls?.length ? previewUrls : previewUrl ? [previewUrl] : []
  )

  return (
    <CardShell
      page={cardPage}
      actions={cardActions}
      focus={cardFocus}
      labelledBy={roving ? titleId : undefined}
      preserveHeight={preserveHeight}
      className={`gallery-card status-gallery-card${clickable ? ' status-model-card-clickable' : ''}${className ? ` ${className}` : ''}`}
      data-preview-version={
        previewVersionId != null && previewVersionId !== 0 ? String(previewVersionId) : undefined
      }
      data-model-id={dataModelId != null && dataModelId > 0 ? String(dataModelId) : undefined}
      data-ban-seen-pending={
        dataBanSeenPending != null && dataBanSeenPending > 0
          ? String(dataBanSeenPending)
          : undefined
      }
      onContextMenu={onContextMenu}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      {/* Overlay on photo — must be outside .gallery-card-body (that box is position:relative). */}
      {badges}
      <div className="gallery-thumb-wrap" aria-hidden="true">
        <PreviewThumb
          urls={thumbUrls}
          videoUrl={videoUrl}
          videoPreviews={videoPreviews}
          videoAvailability={videoAvailability}
          videoFetch={videoFetch}
          className="gallery-thumb"
          loading={previewLoading}
          onAllFailed={onPreviewAllFailed}
          unavailable={previewUnavailable}
        />
        {thumbBadges}
        {thumbChecking ? (
          <span className="preview-thumb-shimmer incomplete-recheck-shimmer" aria-hidden ref={pauseOffscreen} />
        ) : null}
        {statusFoot ? <div className="card-status-foot">{statusFoot}</div> : null}
      </div>
      <div className="gallery-card-body">
        <div className="gallery-card-title-row">
          <strong id={roving ? titleId : undefined} title={modelNameText(title, t)}>{modelNameText(title, t)}</strong>
          {titleActions && (
            <div
              className="gallery-card-title-actions"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
            >
              {titleActions}
            </div>
          )}
        </div>
        {meta && <div className="status-model-card-meta">{meta}</div>}
        {details}
        {actions ? (
          <div className="row status-model-card-actions" onClick={(e) => e.stopPropagation()}>
            {actions}
          </div>
        ) : null}
      </div>
    </CardShell>
  )
})
