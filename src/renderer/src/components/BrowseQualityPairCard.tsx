import { memo, useId, type MouseEvent } from 'react'
import { isBrowseAwaitingAccess, isQueueAwaitingAccess, isQueueCheckingAccess, isQueueTransferConfirmed } from '../../../shared/browse-access'
import type { DownloadQueueItem, TagFolderRule, WatchRuleTestModel } from '../../../shared/types'
import { describeNsfwRating } from '../../../shared/nsfw-rating'
import { displayVersionNameForPair } from '../../../shared/quality-tier-pair'
import { useT } from '../i18n/context'
import { modelNameText } from '../utils/civitai-labels'
import { VersionNameRow } from './VersionNameRow'
import { SplitPairThumbnail } from './SplitPairThumbnail'
import { videoPreviewAvailabilityFor, videoPreviewUrlFor } from '../utils/model-card-preview'
import { RatingBadge } from './card/RatingBadge'
import { CardDetailButton } from './card/CardTitleActions'
import { CardShell } from './card/CardShell'

const NO_DEFERRED_IDS = new Set<number>()

type Props = {
  high: WatchRuleTestModel
  low: WatchRuleTestModel
  searchQuery: string
  queueItemFor: (model: WatchRuleTestModel) => DownloadQueueItem | undefined
  queuePaused: boolean
  queuing: boolean
  routingTag: string
  tagRules: TagFolderRule[]
  loraFolder: string
  checkpointFolder: string
  onEnqueuePair: (high: WatchRuleTestModel, low: WatchRuleTestModel) => void
  onViewDetails?: (model: WatchRuleTestModel) => void
  onContextMenu: (e: MouseEvent, model: WatchRuleTestModel) => void
  browseVideoPreviews?: boolean
  resolvePreviewUrls: (model: WatchRuleTestModel) => string[]
  onPreviewBroken: (versionId: number) => void
  unavailablePreviewIds: ReadonlySet<number>
  previewViewportIds: ReadonlySet<number>
  /** 'roving' = role="article" named by the title, one Tab stop per grid (useCardRoving). */
  cardFocus?: 'none' | 'roving'
}

function BrowseQualityPairCardInner({
  high,
  low,
  queueItemFor,
  queuePaused,
  queuing,
  onEnqueuePair,
  onViewDetails,
  onContextMenu,
  browseVideoPreviews = false,
  resolvePreviewUrls,
  onPreviewBroken,
  unavailablePreviewIds,
  previewViewportIds,
  cardFocus = 'none'
}: Props) {
  const t = useT()
  const titleId = useId()
  const model = high
  const owned = high.inInventory && low.inInventory
  const highQueue = queueItemFor(high)
  const lowQueue = queueItemFor(low)
  const inQueue =
    highQueue?.status === 'queued' ||
    lowQueue?.status === 'queued' ||
    highQueue?.status === 'downloading' ||
    lowQueue?.status === 'downloading'
  const checking = [highQueue, lowQueue].some(item => item && isQueueCheckingAccess(item, queuePaused))
  const gated = isBrowseAwaitingAccess(high, NO_DEFERRED_IDS) || isBrowseAwaitingAccess(low, NO_DEFERRED_IDS)
  const confirmed = [highQueue, lowQueue].filter(item => item && (isQueueTransferConfirmed(item) ||
    (!isQueueCheckingAccess(item, queuePaused) && !isQueueAwaitingAccess(item) &&
      !isBrowseAwaitingAccess(item.versionId === high.versionId ? high : low, NO_DEFERRED_IDS))))
  const downloading = confirmed.some(item => item?.status === 'downloading')
  const queued = confirmed.some(item => item?.status === 'queued')
  const active = downloading || queued
  const canQueue = !owned && !model.isBanned && (!inQueue || queuePaused)
  const versionLabel =
    displayVersionNameForPair(high.versionName) ||
    displayVersionNameForPair(low.versionName) ||
    high.versionName ||
    low.versionName ||
    ''
  const rating = describeNsfwRating(model.nsfw, model.nsfwLevel)

  return (
    <CardShell
      page="browse"
      focus={cardFocus}
      labelledBy={cardFocus === 'roving' ? titleId : undefined}
      actions={{
        queue: canQueue || inQueue ? () => onEnqueuePair(high, low) : undefined,
        details: onViewDetails ? () => onViewDetails(high) : undefined
      }}
      keyActions={{ queue: canQueue && !inQueue ? () => onEnqueuePair(high, low) : undefined }}
      data-browse-version={`v:${high.versionId}`}
      data-state={owned ? 'owned' : downloading ? 'downloading' : queued ? 'queued-auto' : gated ? 'deferred' : checking ? 'checking' : 'new'}
      className={`gallery-card quality-tier-pair-card browse-quality-pair-card${
        owned ? ' is-owned' : canQueue ? ' clickable can-queue-hint' : ''
      }${queuing ? ' queuing' : ''}${active ? ' in-queue' : ''}`}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onContextMenu(e, high)
      }}
      title={checking && !active ? t('browse.checkingAccess') : owned ? t('browse.badgeOwnedTitle') : t('qualityTierPair.downloadPairHint')}
    >
      <RatingBadge rating={rating} />
      <span className="quality-tier-pair-badge quality-tier-pair-badge-on-thumb" title={t('qualityTierPair.pairHint')}>
        {t('qualityTierPair.pairBadge')}
      </span>
      {owned ? <span className="model-badge badge-owned badge-persistent">{t('browse.badgeOwned')}</span> : null}
      <div className="gallery-thumb-wrap quality-tier-pair-thumb-wrap">
        <SplitPairThumbnail
          high={{
            urls: resolvePreviewUrls(high),
            videoUrl: videoPreviewUrlFor(high),
            videoAvailability: videoPreviewAvailabilityFor({ ...high, modelId: high.id }),
            videoFetch: { ...high, modelId: high.id },
            onAllFailed: () => onPreviewBroken(high.versionId),
            unavailable: unavailablePreviewIds.has(high.versionId),
            load: previewViewportIds.has(high.versionId),
            previewVersionId: high.versionId,
            label: 'H'
          }}
          low={{
            urls: resolvePreviewUrls(low),
            videoUrl: videoPreviewUrlFor(low),
            videoAvailability: videoPreviewAvailabilityFor({ ...low, modelId: low.id }),
            videoFetch: { ...low, modelId: low.id },
            onAllFailed: () => onPreviewBroken(low.versionId),
            unavailable: unavailablePreviewIds.has(low.versionId),
            load: previewViewportIds.has(low.versionId),
            previewVersionId: low.versionId,
            label: 'L'
          }}
          browseVideoPreviews={browseVideoPreviews}
        />
        {checking && !active ? <div className="card-status-foot">{t('browse.checkingAccess')}</div> : null}
      </div>
      <div className="gallery-card-body">
        <div className="gallery-card-title-row">
          <strong id={cardFocus === 'roving' ? titleId : undefined} title={modelNameText(model.name, t)}>{modelNameText(model.name, t)}</strong>
          <div className="gallery-card-title-actions">
            {onViewDetails && (
              <CardDetailButton
                title={t('modelDetail.back')}
                onClick={(e) => {
                  e.stopPropagation()
                  onViewDetails(high)
                }}
              />
            )}
          </div>
        </div>
        {versionLabel ? (
          <VersionNameRow
            name={versionLabel}
            source={{
              modelName: model.name,
              versionName: versionLabel,
              baseModel: model.baseModel || high.baseModel || low.baseModel,
              modelDescription: model.modelDescription,
              versionDescription: model.versionDescription
            }}
            title={versionLabel}
          />
        ) : null}
        <div className="muted">
          {model.type} · {model.baseModel}
        </div>
      </div>
    </CardShell>
  )
}

export const BrowseQualityPairCard = memo(BrowseQualityPairCardInner)
