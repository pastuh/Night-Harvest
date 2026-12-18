import { memo, useId, useMemo, type MouseEvent } from 'react'
import type {
  DeferredFailureKind,
  DownloadQueueItem,
  TagFolderRule,
  WatchRuleTestModel
} from '../../../shared/types'
import { formatAuthorWithWeight, formatBytes } from '../../../shared/utils'
import { describeNsfwRatingForCard, nsfwRatingCardClass } from '../../../shared/nsfw-rating'
import { formatCompactCount, isModelArchived, isModelTakenDown } from '../../../shared/civitai-meta'
import { checkpointTypeText, modelNameText } from '../utils/civitai-labels'
import { baseModelLabel } from '../../../shared/base-model-label'
import { expandCivitaiTagNames, isPausedOnlyModelTag, isPermanentlyBannedModelTag, resolveModelRoutingTag } from '../../../shared/tag-routing'
import { accessGateBadgeKind } from '../../../shared/early-access'
import { isQueueCheckingAccess } from '../../../shared/browse-access'
import { PreviewThumb } from './PreviewThumb'
import { VersionNameRow } from './VersionNameRow'
import { videoPreviewAvailabilityFor, type ModelCardPreviewOverride } from '../utils/model-card-preview'
import { deferredKindText, downloadReasonText } from '../utils/download-reason'
import { useT, type TranslateFn } from '../i18n/context'
import { shortCardFolderLabel, folderLineIfNotDuplicatingTag, cardTagFolderRole, cardTagFolderRoleClass, sortTagsByFolderRole } from './gallery-card-utils'
import { MoreTagsChip } from './MoreTagsChip'
import { useTagVisibility } from '../tag-visibility'
import { useDownloadQueue } from '../hooks/useDownloadQueue'
import { RatingBadge } from './card/RatingBadge'
import { CardBanButton, CardDetailButton, CardWebButton } from './card/CardTitleActions'
import { CivitaiModeBadge } from './card/CivitaiModeBadge'
import { CardShell } from './card/CardShell'

function videoPreviewUrlFor(model: WatchRuleTestModel): string | undefined {
  if (model.videoPreviewUrls?.length) return model.videoPreviewUrls[0]
  return model.videoPreviewUrl
}

function pct(item: DownloadQueueItem): number {
  if (item.phase === 'preview' || item.phase === 'swarm' || item.phase === 'done') return 100
  if (item.totalBytes > 0) return Math.min(100, Math.round((item.bytesReceived / item.totalBytes) * 100))
  if (item.status === 'done') return 100
  return 0
}

function downloadProgressFoot(item: DownloadQueueItem, t: TranslateFn): string {
  if (item.phase === 'preview') return t('downloadsStrip.progressSavingPreview')
  if (item.phase === 'swarm') return t('downloadsStrip.progressMetadata')
  const parts: string[] = []
  if (item.totalBytes > 0) {
    parts.push(`${pct(item)}%`)
    parts.push(`${formatBytes(item.bytesReceived)} / ${formatBytes(item.totalBytes)}`)
  } else if (item.bytesReceived > 0) {
    parts.push(formatBytes(item.bytesReceived))
  }
  if (item.speedBps > 0) parts.push(`${formatBytes(item.speedBps)}/s`)
  return parts.join(' · ')
}

/** Subscribes to byte progress alone so the gallery grid does not re-render on every tick. */
const LiveCardDownloadProgress = memo(function LiveCardDownloadProgress({
  versionId,
  modelId
}: {
  versionId: number
  modelId: number
}) {
  const t = useT()
  const { items } = useDownloadQueue()
  const item = useMemo(() => {
    const active = items.filter((i) => i.status === 'downloading')
    // Prefer exact version — never paint another version's bar onto sibling cards.
    if (versionId > 0) return active.find((i) => i.versionId === versionId)
    return active.find((i) => i.modelId === modelId && !(i.versionId > 0))
  }, [items, versionId, modelId])
  if (!item) return null
  return (
    <>
      <div className="card-thumb-progress">
        <div className="progress-bar">
          <div
            className="progress-fill"
            style={{ width: `${item.totalBytes > 0 ? pct(item) : 0}%` }}
          />
        </div>
      </div>
      <div className="card-status-foot">{downloadProgressFoot(item, t)}</div>
    </>
  )
})

export const BrowseModelCard = memo(function BrowseModelCard({
  model,
  showRating,
  queueItem,
  queuePaused = false,
  awaitingAccess = false,
  awaitingConfirm = false,
  updateSkipped = false,
  packExtraFile = false,
  waitAccessVersionIds,
  deferredKeyKind,
  queuing,
  routingTag,
  lockedRoutingTag,
  tagRules = [],
  loraFolder = '',
  checkpointFolder = '',
  tagSkipBlocked = false,
  blockedTags = [],
  pausedTags = [],
  onTagClick,
  onEnqueue,
  onContextMenu,
  onJumpToGallery,
  onViewDetails,
  banFunctionMode = false,
  onBanModel,
  onUnbanModel,
  settledDimOpacity,
  browseVideoPreviews = false,
  videoDbOverride,
  previewUrls,
  previewUnavailable,
  loadPreview,
  onPreviewBroken,
  cardFocus = 'none'
}: {
  model: WatchRuleTestModel
  showRating?: boolean
  settledDimOpacity?: number
  queueItem?: DownloadQueueItem
  queuePaused?: boolean
  awaitingAccess?: boolean
  /** Unowned version of a model you already own (incl. pack siblings) — confirm on Updates. */
  awaitingConfirm?: boolean
  /** Updates version the user skipped (per versionId). */
  updateSkipped?: boolean
  /** Extra pack file when you do not own this model yet (Browse multi-card packs). */
  packExtraFile?: boolean
  waitAccessVersionIds?: Set<number>
  /** This version's deferred row is a key / access problem (401, 403 other). */
  deferredKeyKind?: DeferredFailureKind
  queuing: boolean
  routingTag: string
  /** Manual Assign model to tag — wins over auto-resolve even if tag is not on the card. */
  lockedRoutingTag?: string
  tagRules?: TagFolderRule[]
  loraFolder?: string
  checkpointFolder?: string
  tagSkipBlocked?: boolean
  blockedTags?: string[]
  pausedTags?: string[]
  onTagClick: (tag: string) => void
  onEnqueue: (model: WatchRuleTestModel) => void
  onContextMenu: (e: MouseEvent, model: WatchRuleTestModel) => void
  onJumpToGallery?: (modelId: number, modelName?: string) => void
  onViewDetails?: (model: WatchRuleTestModel) => void
  banFunctionMode?: boolean
  onBanModel?: (modelId: number, modelName: string, versionId?: number) => void
  onUnbanModel?: (modelId: number, modelName: string, versionId?: number) => void
  browseVideoPreviews?: boolean
  videoDbOverride?: ModelCardPreviewOverride
  previewUrls: string[]
  previewUnavailable?: boolean
  loadPreview: boolean
  onPreviewBroken: (versionId: number) => void
  /** 'roving' = role="article" named by the title, one Tab stop per grid (useCardRoving). */
  cardFocus?: 'none' | 'roving'
}) {
  const t = useT()
  const titleId = useId()
  const accessGate = accessGateBadgeKind(model, {
    awaitingAccess,
    waitVersionIds: waitAccessVersionIds,
    keyVersionIds: deferredKeyKind ? new Set([model.versionId]) : undefined
  })
  // Label the card by its deferred row; a key / access row without early access metadata is not "early access".
  const keyRowKind = awaitingAccess && deferredKeyKind && !model.isEarlyAccess ? deferredKeyKind : undefined
  const statusClass = model.isBanned ? 'banned' : model.inInventory ? 'owned' : 'missing'
  const isEarlyAccessCard =
    !model.inInventory && (Boolean(model.isEarlyAccess) || awaitingAccess)
  const isChecking = !model.inInventory && !isEarlyAccessCard && Boolean(model.isAccessChecking ||
    (queueItem && isQueueCheckingAccess(queueItem, queuePaused)))
  const isQueued = queueItem?.status === 'queued' && !model.inInventory && !isEarlyAccessCard && !isChecking
  const showQueuedStyle = isQueued && queueItem?.manual === true
  const isAutoQueued = isQueued && queueItem?.manual !== true
  const isDownloading =
    queueItem?.status === 'downloading' && !model.inInventory && !isEarlyAccessCard && !isChecking
  const isQueuedPaused = showQueuedStyle && queuePaused
  const inQueueActive = isDownloading || isQueued
  const isFailed = queueItem?.status === 'failed' && !model.inInventory
  const isSkipped = queueItem?.status === 'skipped' && !model.inInventory
  const isDeferred =
    (queueItem?.status === 'deferred' && !model.inInventory) || isEarlyAccessCard
  const canQueue =
    !model.inInventory &&
    !model.isBanned &&
    !tagSkipBlocked &&
    !isQueued &&
    !isDownloading &&
    !isFailed &&
    !isSkipped &&
    !isDeferred &&
    !isChecking &&
    !isEarlyAccessCard

  const cardTags = expandCivitaiTagNames(model.tags)
  const tagVisibility = useTagVisibility()
  const resolvedRoute = (
    lockedRoutingTag?.trim() ||
    resolveModelRoutingTag(cardTags, routingTag, tagRules, model.baseModel).routingTag
  ).trim()
  const folderLabel = shortCardFolderLabel(
    resolvedRoute || null,
    model.baseModel,
    tagRules,
    loraFolder,
    checkpointFolder
  )
  const isManualLead = Boolean(lockedRoutingTag?.trim())
  const assignedLeadLabel = (folderLabel || resolvedRoute || '').trim() || null
  const tagRoleOpts = {
    routingTag: resolvedRoute || routingTag,
    folderLabel,
    tagRules
  }
  const visibleTags = sortTagsByFolderRole(
    (assignedLeadLabel
      ? cardTags.filter((tag) => {
          const role = cardTagFolderRole(tag, tagRoleOpts)
          if (role === 'final') return false
          return tag.trim().toLowerCase() !== assignedLeadLabel.toLowerCase()
        })
      : cardTags
    ).filter((tag) => !tagVisibility.isHidden(tag)),
    tagRoleOpts
  )
  const shownTags = visibleTags.slice(0, 6)
  const overflowTags = visibleTags.slice(6)
  const folderLine =
    assignedLeadLabel ? null : folderLineIfNotDuplicatingTag(folderLabel, cardTags)
  const baseModelDisplay = model.baseModel?.trim() ? baseModelLabel(model.baseModel) : ''
  const checkpointType = checkpointTypeText(model.baseModelType, t)

  let badge = ''
  let badgeClass = ''
  let queueStatusFoot = ''

  if (isChecking) {
    queueStatusFoot = t('browse.checkingAccess')
  } else if (isDownloading) {
    queueStatusFoot = ''
  } else if (showQueuedStyle) {
    queueStatusFoot = isQueuedPaused ? t('browse.footQueuedPaused') : t('browse.footQueued')
  } else if (isAutoQueued) {
    queueStatusFoot = queuePaused ? t('browse.footQueuedPaused') : t('browse.footQueued')
  } else if (isFailed) {
    queueStatusFoot = t('browse.footFailed')
  } else if (isSkipped) {
    queueStatusFoot = t('browse.footSkipped')
  } else if (
    !model.isBanned &&
    (isDeferred || isEarlyAccessCard)
  ) {
    queueStatusFoot = keyRowKind ? deferredKindText(t, keyRowKind) : t('browse.footEarlyAccess')
  } else if (tagSkipBlocked && !model.inInventory && !inQueueActive) {
    badge = t('browse.badgeSkipTag')
    badgeClass = 'badge-skipped'
  } else if (model.inInventory) {
    badge = t('browse.badgeOwned')
    badgeClass = 'badge-owned'
  } else if (updateSkipped) {
    badge = t('pending.skippedBadge')
    badgeClass = 'badge-skipped'
  } else if (awaitingConfirm) {
    badge = t('browse.badgeUpdate')
    badgeClass = 'badge-update'
  } else if (packExtraFile) {
    badge = t('browse.badgePack')
    badgeClass = 'badge-pack'
  } else if (model.isBanned && accessGate) {
    badge = accessGate === 'paid' ? t('browse.badgePaid') : t('browse.badgeEarly')
    badgeClass = accessGate === 'paid' ? 'badge-paid' : 'badge-early'
  } else if (isQueued && !showQueuedStyle && !model.isBanned) {
    badge = t('browse.badgeQueuedShort')
    badgeClass = 'badge-queued-pending'
  } else if (!model.isBanned) {
    badge = isEarlyAccessCard ? t('browse.badgeSoon') : t('browse.badgeNew')
    badgeClass = isEarlyAccessCard ? 'badge-soon' : 'badge-new'
  }
  if (
    accessGate &&
    !model.isBanned &&
    !model.inInventory &&
    !queueItem &&
    !queueStatusFoot
  ) {
    const gateLabel = accessGate === 'paid' ? t('browse.badgePaid') : t('browse.badgeEarly')
    badge = badge ? `${badge} · ${gateLabel}` : gateLabel
    badgeClass = badgeClass || (accessGate === 'paid' ? 'badge-paid' : 'badge-early')
  }

  // Live bytes render in LiveCardDownloadProgress — keep structure-only foot here.
  const statusFoot = isDownloading ? null : queueStatusFoot

  const badgePersistent =
    Boolean(badge) &&
    (model.inInventory ||
      badgeClass === 'badge-new' ||
      badgeClass === 'badge-update' ||
      badgeClass === 'badge-pack' ||
      badgeClass === 'badge-queued-pending' ||
      badgeClass === 'badge-soon' ||
      badgeClass === 'badge-early' ||
      badgeClass === 'badge-paid' ||
      tagSkipBlocked ||
      Boolean(badge && !queueStatusFoot && !isDownloading))

  const isInventoryFootBadge =
    badgeClass === 'badge-owned' ||
    badgeClass === 'badge-new' ||
    badgeClass === 'badge-update' ||
    badgeClass === 'badge-pack' ||
    badgeClass === 'badge-queued-pending' ||
    badgeClass === 'badge-soon' ||
    badgeClass === 'badge-skipped'

  const rating = describeNsfwRatingForCard(model.nsfw, model.nsfwLevel)
  const ratingClass = rating ? nsfwRatingCardClass(rating.tier) : ''

  let cardState = 'new'
  if (model.inInventory) cardState = 'owned'
  else if (updateSkipped) cardState = 'skipped'
  else if (awaitingConfirm) cardState = 'awaiting-confirm'
  else if (isEarlyAccessCard || isDeferred) cardState = 'deferred'
  else if (isChecking) cardState = 'checking'
  else if (isDownloading) cardState = 'downloading'
  else if (isQueued) cardState = 'queued-auto'
  else if (isFailed) cardState = 'failed'
  else if (isSkipped || (tagSkipBlocked && !inQueueActive)) cardState = 'skipped'

  const cardClass = [
    'gallery-card',
    statusClass,
    ratingClass,
    model.pageUrl ? 'has-page-link' : '',
    model.isBanned && model.inInventory && onJumpToGallery ? 'has-goto' : '',
    isFailed ? 'download-failed' : '',
    isDownloading ? 'is-downloading' : '',
    isEarlyAccessCard || isDeferred ? 'download-deferred' : '',
    isSkipped ? 'download-skipped' : '',
    inQueueActive ? 'in-queue' : '',
    canQueue ? 'can-queue-hint' : '',
    isQueued || isChecking || canQueue ? 'clickable' : '',
    queuing ? 'queuing' : '',
    settledDimOpacity != null ? 'browse-card-settled-dim' : ''
  ]
    .filter(Boolean)
    .join(' ')

  const cardStyle = settledDimOpacity != null ? { opacity: settledDimOpacity } : undefined

  const queueReason = downloadReasonText(t, queueItem)
  const statusHint = isChecking ? t('browse.checkingAccess') : isDeferred
    ? queueReason || t('browse.cardHintDeferred')
    : isFailed
    ? queueReason || t('browse.cardHintFailed')
    : isSkipped
      ? queueReason || t('browse.cardHintSkipped')
      : isQueued || isDownloading
        ? isDownloading
          ? t('browse.cardHintDownloading')
          : t('browse.cardHintQueued')
        : undefined

  return (
    <CardShell
      page="browse"
      focus={cardFocus}
      labelledBy={cardFocus === 'roving' ? titleId : undefined}
      actions={{
        queue: isQueued || isChecking || canQueue ? () => onEnqueue(model) : undefined,
        details: model.versionId > 0 && onViewDetails ? () => onViewDetails(model) : undefined
      }}
      keyActions={{ queue: canQueue ? () => onEnqueue(model) : undefined }}
      className={cardClass}
      data-state={cardState}
      data-browse-version={model.versionId > 0 ? `v:${model.versionId}` : `m:${model.id}`}
      style={cardStyle}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onContextMenu(e, model)
      }}
      title={statusHint}
    >
      <RatingBadge rating={rating} />
      {(isModelTakenDown(model.civitaiMode) || isModelArchived(model.civitaiMode)) && (
        <CivitaiModeBadge
          takenDown={isModelTakenDown(model.civitaiMode)}
          title={
            isModelTakenDown(model.civitaiMode)
              ? t('browse.badgeTakenDownTitle')
              : t('browse.badgeArchivedTitle')
          }
          label={isModelTakenDown(model.civitaiMode) ? t('browse.badgeTakenDown') : t('browse.badgeArchived')}
        />
      )}
      {badge && !isInventoryFootBadge && (
        <span className={`model-badge ${badgeClass} ${badgePersistent ? 'badge-persistent' : ''}`}>
          {badge}
        </span>
      )}
      {model.isBanned && model.inInventory && onJumpToGallery && (
        <button
          type="button"
          className="gallery-goto-btn"
          title={t('browse.goToInGallery')}
          onClick={(e) => {
            e.stopPropagation()
            onJumpToGallery(model.id, model.name)
          }}
        >
          →
        </button>
      )}
      <div className="gallery-thumb-wrap" data-preview-version={model.versionId}>
        <PreviewThumb
          urls={previewUrls}
          loading="eager"
          load={loadPreview}
          videoUrl={
            videoDbOverride?.videoPreviewUrl ??
            videoDbOverride?.videoPreviewUrls?.[0] ??
            videoPreviewUrlFor(model)
          }
          videoPreviews={browseVideoPreviews}
          videoAvailability={videoPreviewAvailabilityFor(
            {
              modelId: model.id,
              versionId: model.versionId,
              videoPreviewUrl: model.videoPreviewUrl,
              videoPreviewUrls: model.videoPreviewUrls
            },
            videoDbOverride
          )}
          videoFetch={{
            modelId: model.id,
            versionId: model.versionId,
            sourceDomain: model.sourceDomain,
            nsfw: model.nsfw,
            nsfwLevel: model.nsfwLevel
          }}
          onAllFailed={() => onPreviewBroken(model.versionId)}
          unavailable={previewUnavailable}
        />
        {isDownloading ? (
          <LiveCardDownloadProgress versionId={model.versionId} modelId={model.id} />
        ) : null}
        {badge && isInventoryFootBadge && (
          <span
            className={`model-badge badge-card-foot ${badgeClass}`}
            title={
              badgeClass === 'badge-owned'
                ? t('browse.badgeOwnedTitle')
                : badgeClass === 'badge-update'
                  ? t('browse.badgeUpdateTitle')
                  : badgeClass === 'badge-pack'
                    ? t('browse.badgePackTitle')
                    : badgeClass === 'badge-queued-pending'
                      ? t('browse.badgeQueuedTitle')
                      : badgeClass === 'badge-new'
                        ? t('browse.badgeNewTitle')
                        : badgeClass === 'badge-skipped'
                          ? t('browse.badgeSkipTagTitle')
                          : t('browse.badgeSoonTitle')
            }
          >
            {badge}
          </span>
        )}
        {statusFoot && <div className="card-status-foot">{statusFoot}</div>}
      </div>
      {(isFailed || isSkipped || isDeferred) && queueReason && (
        <div className={`card-download-error ${isDeferred ? 'deferred' : ''} muted`}>{queueReason}</div>
      )}
      <div className="gallery-card-body">
        <div className="gallery-card-title-row">
          <strong id={cardFocus === 'roving' ? titleId : undefined} title={modelNameText(model.name, t)}>{modelNameText(model.name, t)}</strong>
          <div className="gallery-card-title-actions">
            {model.versionId > 0 && onViewDetails && (
              <CardDetailButton
                title={t('downloadsStrip.modelDetails')}
                onClick={(e) => {
                  e.stopPropagation()
                  onViewDetails(model)
                }}
              />
            )}
            {model.pageUrl && (
              <CardWebButton
                title={t('downloadsStrip.openCivitai')}
                onClick={(e) => {
                  e.stopPropagation()
                  void window.api.openExternal(model.pageUrl!)
                }}
              />
            )}
            {banFunctionMode &&
              ((model.isBanned && onUnbanModel) || (!model.isBanned && onBanModel)) && (
              <CardBanButton
                className={`electron-no-drag${model.isBanned ? ' is-unban' : ''}`}
                title={
                  model.isBanned ? t('browse.unban') : t('downloadsStrip.excludeBan')
                }
                onClick={(e) => {
                  e.stopPropagation()
                  if (model.isBanned) onUnbanModel?.(model.id, model.name, model.versionId)
                  else onBanModel?.(model.id, model.name, model.versionId)
                }}
              />
            )}
          </div>
        </div>
        {(() => {
          const versionLabel =
            (model.versionName ?? '').trim() ||
            (model.primaryFileName ?? '').trim() ||
            (model.versionId > 0 ? `v${model.versionId}` : '')
          return versionLabel ? (
            <VersionNameRow
              name={versionLabel}
              source={{
                modelName: model.name,
                versionName: model.versionName || versionLabel,
                baseModel: model.baseModel,
                modelDescription: model.modelDescription,
                versionDescription: model.versionDescription
              }}
              title={versionLabel}
            />
          ) : null
        })()}
        {baseModelDisplay || checkpointType ? (
          <div className="library-base-model-line">
            {baseModelDisplay ? <span>{baseModelDisplay}</span> : null}
            {checkpointType ? (
              <span className="checkpoint-badge" title={t('gallery.checkpointType')}>
                {checkpointType}
              </span>
            ) : null}
            {model.type?.trim() ? (
              <span className="model-card-type-chip">{model.type}</span>
            ) : null}
          </div>
        ) : model.type?.trim() ? (
          <div className="library-base-model-line">
            <span className="model-card-type-chip">{model.type}</span>
          </div>
        ) : null}
        {(model.downloadCount != null || model.thumbsUpCount != null) && (
          <div className="model-stats-line muted">
            {model.downloadCount != null && (
              <span title={t('gallery.statDownloads')}>
                ↓ {formatCompactCount(model.downloadCount)}
              </span>
            )}
            {model.thumbsUpCount != null && (
              <span title={t('gallery.statThumbsUp')}>
                👍 {formatCompactCount(model.thumbsUpCount)}
              </span>
            )}
          </div>
        )}
        {(model.creator || (model.fileSizeBytes != null && model.fileSizeBytes > 0)) && (
          <div className="muted">{formatAuthorWithWeight(model.creator, model.fileSizeBytes)}</div>
        )}
        {folderLine ? (
          <div className="gallery-folder-line is-assigned" title={folderLine}>
            {folderLine}
          </div>
        ) : null}
        {(assignedLeadLabel || shownTags.length > 0 || overflowTags.length > 0) && (
        <div className="tag-row library-card-tags">
          {assignedLeadLabel ? (
            <button
              type="button"
              className={`tag-chip library-assign-chip ${
                isManualLead ? 'library-assign-chip-locked' : 'library-assign-chip-route'
              }`}
              title={
                isManualLead
                  ? t('gallery.manualFolderHint', { folder: assignedLeadLabel })
                  : t('gallery.folderAssignedTitle', { folder: assignedLeadLabel })
              }
              onClick={(e) => {
                e.stopPropagation()
                onTagClick(resolvedRoute || assignedLeadLabel)
              }}
            >
              {assignedLeadLabel}
            </button>
          ) : null}
          {shownTags.map((tag) => {
            const role = cardTagFolderRole(tag, tagRoleOpts)
            const banned = isPermanentlyBannedModelTag(tag, blockedTags)
            const paused = isPausedOnlyModelTag(tag, pausedTags, blockedTags)
            const roleTitle =
              role === 'final'
                ? t('gallery.tagRoleFinalHint', { tag })
                : role === 'finalAlias'
                  ? t('gallery.tagRoleFinalAliasHint', { tag })
                  : role === 'mapped'
                  ? t('gallery.tagRoleMappedHint', { tag })
                  : t('browse.tagRoleUnmappedHint', { tag })
            const policyTitle = banned
              ? t('browse.tagBlockedOnCardHint', { tag })
              : paused
                ? t('browse.tagPausedOnCardHint', { tag })
                : null
            return (
              <button
                key={tag}
                type="button"
                className={`tag-chip ${cardTagFolderRoleClass(role)}${
                  banned ? ' is-blocked-tag' : paused ? ' is-paused-tag' : ''
                }`}
                title={policyTitle ? `${policyTitle} · ${roleTitle}` : roleTitle}
                onClick={(e) => {
                  e.stopPropagation()
                  onTagClick(tag)
                }}
              >
                {tag}
              </button>
            )
          })}
          {overflowTags.length > 0 ? (
            <MoreTagsChip
              tags={overflowTags}
              routingTag={resolvedRoute || routingTag}
              folderLabel={folderLabel}
              tagRules={tagRules}
              bannedTags={blockedTags}
              pausedTags={pausedTags}
              onTagClick={onTagClick}
            />
          ) : null}
        </div>
        )}
      </div>
    </CardShell>
  )
})
