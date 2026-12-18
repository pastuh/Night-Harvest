import { memo, useId, type MouseEvent } from 'react'
import type { InventoryRecord, TagFolderRule } from '../../../shared/types'
import { formatCompactCount, isModelArchived, isModelTakenDown } from '../../../shared/civitai-meta'
import { modelNameText } from '../utils/civitai-labels'
import { formatAuthorWithWeight, getModelPageUrl } from '../../../shared/utils'
import type { CivitaiDomain } from '../../../shared/types'
import { describeNsfwRatingForCard } from '../../../shared/nsfw-rating'
import { baseModelLabel } from '../../../shared/base-model-label'
import { useT } from '../i18n/context'
import {
  folderLabelForRecord,
  folderLineIfNotDuplicatingTag,
  inventoryMetaExtra,
  cardTagFolderRole,
  cardTagFolderRoleClass,
  sortTagsByFolderRole
} from './gallery-card-utils'
import { isUnrecognizedInventoryRecord } from '../../../shared/local-inventory'
import { tagsEqual } from '../../../shared/tag-fuzzy'
import {
  isPermanentlyBannedModelTag,
  isPausedOnlyModelTag,
  expandCivitaiTagNames,
  isUnsortedRoutingTag,
  isManualFolderRouting,
  findRuleForTag
} from '../../../shared/tag-routing'
import { displayVersionNameForPair } from '../../../shared/quality-tier-pair'
import { VersionNameRow } from './VersionNameRow'
import { SplitPairThumbnail } from './SplitPairThumbnail'
import { MoreTagsChip } from './MoreTagsChip'
import { useTagVisibility } from '../tag-visibility'
import {
  libraryCardPreviewSource,
  resolveModelCardThumb,
  type ModelCardPreviewOverride
} from '../utils/model-card-preview'
import { RatingBadge } from './card/RatingBadge'
import { CardBanButton, CardDetailButton, CardFavoriteButton, CardWebButton } from './card/CardTitleActions'
import { CivitaiModeBadge } from './card/CivitaiModeBadge'
import { CardShell } from './card/CardShell'
import { AlwaysUpdateThumbIcon } from './card/AlwaysUpdateThumbIcon'

type LibraryQualityPairCardProps = {
  /** 'roving' (the Library grid): an article named by the title; the grid runs useCardRoving. Default: not focusable. */
  cardFocus?: 'none' | 'roving'
  high: InventoryRecord
  low: InventoryRecord
  selectedHigh: boolean
  selectedLow: boolean
  banned: boolean
  /** Soft placeholder after exclude/delete — dim until leaving Library. */
  temporary?: boolean
  highlight: boolean
  sessionNew: boolean
  alwaysUpdate?: boolean
  hideBaseModelOnCards: boolean
  defaultLinkDomain: CivitaiDomain
  tagRules: TagFolderRule[]
  loraFolder: string
  checkpointFolder: string
  showCustomSubfolders?: boolean
  banFunctionMode?: boolean
  onBanModel?: (modelId: number, modelName: string, versionId?: number) => void
  hideCardTags?: string[]
  hideAssignedTags?: boolean
  blockedTags?: string[]
  pausedTags?: string[]
  onToggleSelect: (versionId: number) => void
  onOpenContextMenu: (
    e: MouseEvent,
    modelId: number,
    modelName: string,
    versionId?: number
  ) => void
  onOpenDetails: (record: InventoryRecord) => void
  onCivitaiTagClick: (tag: string, record: InventoryRecord) => void
  /** Click base-model chip to filter Library by that base model. */
  onBaseModelClick?: (baseModel: string) => void
  eaFavorited?: boolean
  onToggleEaFavorite?: (modelId: number) => void
  previewCacheBust?: Record<number, number>
  browseVideoPreviews?: boolean
  highPreviewOverride?: ModelCardPreviewOverride
  lowPreviewOverride?: ModelCardPreviewOverride
  onQuickAssign?: (record: InventoryRecord) => void
  quickAssignOpen?: boolean
}

function LibraryQualityPairCardInner({
  cardFocus = 'none',
  high,
  low,
  selectedHigh,
  selectedLow,
  banned,
  temporary = false,
  highlight,
  sessionNew,
  alwaysUpdate = false,
  hideBaseModelOnCards,
  defaultLinkDomain,
  tagRules,
  loraFolder,
  checkpointFolder,
  showCustomSubfolders = true,
  banFunctionMode = false,
  onBanModel,
  hideCardTags,
  hideAssignedTags = false,
  blockedTags = [],
  pausedTags = [],
  onToggleSelect,
  onOpenContextMenu,
  onOpenDetails,
  onCivitaiTagClick,
  onBaseModelClick,
  eaFavorited = false,
  onToggleEaFavorite,
  previewCacheBust,
  browseVideoPreviews = false,
  highPreviewOverride,
  lowPreviewOverride,
  onQuickAssign,
  quickAssignOpen = false
}: LibraryQualityPairCardProps) {
  const t = useT()
  const titleId = useId()
  const record = high
  const selected = selectedHigh || selectedLow
  const versionLabel =
    displayVersionNameForPair(high.versionName) ||
    displayVersionNameForPair(low.versionName) ||
    high.versionName ||
    low.versionName

  const highPreviewPath =
    high.previewPath && previewCacheBust?.[high.versionId]
      ? `${high.previewPath}?v=${previewCacheBust[high.versionId]}`
      : high.previewPath
  const lowPreviewPath =
    low.previewPath && previewCacheBust?.[low.versionId]
      ? `${low.previewPath}?v=${previewCacheBust[low.versionId]}`
      : low.previewPath

  const highSource = {
    ...libraryCardPreviewSource(high),
    previewUrl: highPreviewPath || high.previewPath?.trim() || undefined
  }
  const lowSource = {
    ...libraryCardPreviewSource(low),
    previewUrl: lowPreviewPath || low.previewPath?.trim() || undefined
  }
  const highThumb = resolveModelCardThumb(highSource, highPreviewOverride, undefined, highPreviewPath)
  const lowThumb = resolveModelCardThumb(lowSource, lowPreviewOverride, undefined, lowPreviewPath)
  const metaExtra = inventoryMetaExtra(high) || inventoryMetaExtra(low)
  const ratingInfo = describeNsfwRatingForCard(
    high.isNsfw ?? low.isNsfw,
    high.nsfwLevel ?? low.nsfwLevel
  )
  const modeBadgeLabel = isModelTakenDown(record.civitaiMode)
    ? t('browse.badgeTakenDown')
    : isModelArchived(record.civitaiMode)
      ? t('browse.badgeArchived')
      : null
  const baseModelDisplay = (high.baseModel || low.baseModel)?.trim()
    ? baseModelLabel(high.baseModel || low.baseModel || '')
    : ''
  const folderLabel = folderLabelForRecord(record, tagRules, loraFolder, checkpointFolder, {
    showCustomSubfolders
  })
  const folderLine = folderLineIfNotDuplicatingTag(folderLabel, record.civitaiTags)
  const unrecognized = isUnrecognizedInventoryRecord(high) || isUnrecognizedInventoryRecord(low)
  const canOpenCivitai = !unrecognized && record.modelId > 0 && record.versionId > 0

  const hideTagSet =
    hideCardTags && hideCardTags.length
      ? new Set(hideCardTags.map((x) => x.toLowerCase()))
      : null
  const allTags = [
    ...expandCivitaiTagNames(high.civitaiTags),
    ...expandCivitaiTagNames(low.civitaiTags)
  ].filter((tag, idx, arr) => arr.findIndex((x) => x.toLowerCase() === tag.toLowerCase()) === idx)
  const tagVisibility = useTagVisibility()
  const visibleTags = allTags.filter((tag) => {
    if (hideTagSet?.has(tag.trim().toLowerCase())) return false
    if (tagVisibility.isHidden(tag)) return false
    if (hideAssignedTags) {
      const role = cardTagFolderRole(tag, {
        routingTag: record.routingTag,
        folderLabel,
        tagRules
      })
      if (role !== 'unmapped') return false
    }
    return true
  })
  const shownTags = visibleTags.slice(0, 6)
  const overflowTags = visibleTags.slice(6)
  const extraTagCount = overflowTags.length
  const tagRoleOpts = {
    routingTag: record.routingTag,
    folderLabel,
    tagRules
  }
  const singleTag = allTags.length === 1 ? allTags[0]! : null
  const routingTagClean = (record.routingTag || '').trim()
  const folderAssignmentLabel =
    (folderLabel?.trim() ||
      (routingTagClean && !isUnsortedRoutingTag(routingTagClean) ? routingTagClean : '') ||
      '').trim() || null
  const isManualAssignment = isManualFolderRouting(record, tagRules)
  const hasTagFolderRoute =
    Boolean(routingTagClean) &&
    !isUnsortedRoutingTag(routingTagClean) &&
    Boolean(findRuleForTag(routingTagClean, tagRules))
  const assignedLeadLabel = (() => {
    if (!isManualAssignment && !hasTagFolderRoute) return null
    return (folderAssignmentLabel || routingTagClean || singleTag || '').trim() || null
  })()
  const showMoonLead = Boolean(onQuickAssign) && !assignedLeadLabel && !temporary
  const tagsForRow = sortTagsByFolderRole(
    assignedLeadLabel
      ? shownTags.filter((tag) => {
          if (cardTagFolderRole(tag, tagRoleOpts) === 'final') return false
          if (tagsEqual(tag, assignedLeadLabel)) return false
          return true
        })
      : shownTags,
    tagRoleOpts
  )

  const assignedLeadHint = assignedLeadLabel
    ? isManualAssignment
      ? t('gallery.manualFolderHint', { folder: assignedLeadLabel })
      : t('gallery.folderAssignedTitle', { folder: assignedLeadLabel })
    : t('gallery.assignFolderByTag')

  const leadAssignChipClass = assignedLeadLabel
    ? isManualAssignment
      ? ' library-assign-chip-locked'
      : ' library-assign-chip-route'
    : ''

  const leadAssignChip =
    assignedLeadLabel || showMoonLead ? (
      <button
        type="button"
        className={`tag-chip library-assign-chip${leadAssignChipClass}${
          quickAssignOpen ? ' is-open' : ''
        }`}
        disabled={!onQuickAssign || temporary}
        title={assignedLeadHint}
        aria-label={assignedLeadHint}
        aria-expanded={quickAssignOpen}
        onClick={(e) => {
          e.stopPropagation()
          onQuickAssign?.(record)
        }}
      >
        {assignedLeadLabel ? (
          assignedLeadLabel
        ) : (
          <span className="moon-flip" aria-hidden>
            🌙
          </span>
        )}
      </button>
    ) : null

  const toggleBoth = () => {
    if (selected) {
      if (selectedHigh) onToggleSelect(high.versionId)
      if (selectedLow) onToggleSelect(low.versionId)
      return
    }
    if (!selectedHigh) onToggleSelect(high.versionId)
    if (!selectedLow) onToggleSelect(low.versionId)
  }

  return (
    <CardShell
      page="library"
      focus={cardFocus}
      labelledBy={cardFocus === 'roving' ? titleId : undefined}
      actions={{ select: temporary ? undefined : toggleBoth, details: () => onOpenDetails(high) }}
      className={`gallery-card library-card quality-tier-pair-card ${selected ? 'selected' : ''} ${banned ? 'banned' : ''} ${temporary ? 'pending-card-temporary' : ''} ${highlight ? 'highlight' : ''} ${sessionNew ? 'session-new' : ''} ${unrecognized ? 'library-unrecognized' : ''}`}
      onContextMenu={
        temporary
          ? undefined
          : (e) => onOpenContextMenu(e, record.modelId, record.modelName, record.versionId)
      }
    >
      {temporary ? (
        <span className="status-card-skipped-badge library-temporary-badge">
          {t('pending.temporaryBadge')}
        </span>
      ) : null}
      <RatingBadge rating={ratingInfo} className="gallery-card-rating" />
      <input
        type="checkbox"
        checked={selected}
        disabled={temporary}
        onChange={toggleBoth}
        onClick={(e) => e.stopPropagation()}
        className="gallery-check"
      />
      {modeBadgeLabel && (
        <CivitaiModeBadge takenDown={isModelTakenDown(record.civitaiMode)} label={modeBadgeLabel} />
      )}
      <div className="gallery-thumb-wrap quality-tier-pair-thumb-wrap" aria-hidden="true">
        {alwaysUpdate ? <AlwaysUpdateThumbIcon hint={t('gallery.alwaysUpdateBadgeHint')} /> : null}
        <span className="quality-tier-pair-badge" title={t('qualityTierPair.pairHint')}>
          {t('qualityTierPair.pairBadge')}
        </span>
        <SplitPairThumbnail
          high={{ urls: highThumb.urls, videoUrl: highThumb.videoUrl, videoFetch: highSource, label: 'H' }}
          low={{ urls: lowThumb.urls, videoUrl: lowThumb.videoUrl, videoFetch: lowSource, label: 'L' }}
          browseVideoPreviews={browseVideoPreviews}
        />
      </div>
      <div className="gallery-card-body">
        <div className="gallery-card-title-row">
          <strong id={cardFocus === 'roving' ? titleId : undefined} title={modelNameText(record.modelName, t)}>{modelNameText(record.modelName, t)}</strong>
          {eaFavorited && onToggleEaFavorite ? (
            <CardFavoriteButton
              on
              title={t('deferredTab.favoriteOnHint')}
              onClick={(e) => {
                e.stopPropagation()
                onToggleEaFavorite(record.modelId)
              }}
            />
          ) : null}
          <div className="gallery-card-title-actions">
            <CardDetailButton
              title={t('modelDetail.back')}
              onClick={(e) => {
                e.stopPropagation()
                onOpenDetails(high)
              }}
            />
            {canOpenCivitai && (
              <CardWebButton
                title={t('gallery.openOnCivitai')}
                onClick={(e) => {
                  e.stopPropagation()
                  void window.api.openExternal(
                    getModelPageUrl(
                      record.civitaiDomain || defaultLinkDomain,
                      record.modelId,
                      record.versionId
                    )
                  )
                }}
              />
            )}
            {banFunctionMode && !banned && !temporary && onBanModel && (
              <CardBanButton
                className="electron-no-drag"
                title={t('gallery.excludeBan')}
                onClick={(e) => {
                  e.stopPropagation()
                  onBanModel(record.modelId, record.modelName, record.versionId)
                }}
              />
            )}
          </div>
        </div>
        <VersionNameRow
          name={versionLabel}
          source={{
            modelName: record.modelName,
            versionName: versionLabel,
            baseModel: high.baseModel || low.baseModel || record.baseModel,
            modalityText: high.modalityText || low.modalityText
          }}
          title={versionLabel}
        />
        {alwaysUpdate ? <span className="pending-always-update-sr">{t('gallery.alwaysUpdateBadgeHint')}</span> : null}
        {!hideBaseModelOnCards && baseModelDisplay && (
          <div className="library-base-model-line">
            {onBaseModelClick ? (
              <button
                type="button"
                className="base-model-filter-chip"
                title={baseModelDisplay}
                onClick={(e) => {
                  e.stopPropagation()
                  onBaseModelClick(baseModelDisplay)
                }}
              >
                {baseModelDisplay}
              </button>
            ) : (
              <span>{baseModelDisplay}</span>
            )}
          </div>
        )}
        {(record.downloadCount != null || record.thumbsUpCount != null) && (
          <div className="model-stats-line muted">
            {record.downloadCount != null && (
              <span title={t('gallery.statDownloads')}>
                ↓ {formatCompactCount(record.downloadCount)}
              </span>
            )}
            {record.thumbsUpCount != null && (
              <span title={t('gallery.statThumbsUp')}>
                👍 {formatCompactCount(record.thumbsUpCount)}
              </span>
            )}
          </div>
        )}
        {(record.author || (record.fileSizeBytes != null && record.fileSizeBytes > 0)) && (
          <div className="muted">{formatAuthorWithWeight(record.author, record.fileSizeBytes)}</div>
        )}
        {metaExtra && <div className="gallery-meta-line muted">{metaExtra}</div>}
        {folderLine || record.routingLocked ? (
          !assignedLeadLabel ? (
            <div
              className={`gallery-folder-line ${folderLine ? 'is-assigned' : ''} ${record.routingLocked ? 'is-manual' : ''}`}
            >
              {folderLine ? <span className="gallery-folder-path">{folderLine}</span> : null}
            </div>
          ) : null
        ) : null}
        {(tagsForRow.length > 0 || leadAssignChip || extraTagCount > 0) && (
          <div className="tag-row library-card-tags">
            {leadAssignChip}
            {tagsForRow.map((tag) => {
              const role = cardTagFolderRole(tag, {
                routingTag: record.routingTag,
                folderLabel,
                tagRules
              })
              const bannedTag = isPermanentlyBannedModelTag(tag, blockedTags)
              const paused = isPausedOnlyModelTag(tag, pausedTags, blockedTags)
              return (
                <button
                  key={tag}
                  type="button"
                  className={`tag-chip ${cardTagFolderRoleClass(role)}${
                    bannedTag ? ' is-blocked-tag' : paused ? ' is-paused-tag' : ''
                  }`}
                  onClick={(e) => {
                    e.stopPropagation()
                    onCivitaiTagClick(tag, record)
                  }}
                >
                  {tag}
                </button>
              )
            })}
            {extraTagCount > 0 ? (
              <MoreTagsChip
                tags={overflowTags}
                routingTag={record.routingTag}
                folderLabel={folderLabel}
                tagRules={tagRules}
                bannedTags={blockedTags}
                pausedTags={pausedTags}
                onTagClick={(tag) => onCivitaiTagClick(tag, record)}
              />
            ) : null}
          </div>
        )}
      </div>
    </CardShell>
  )
}

export const LibraryQualityPairCard = memo(LibraryQualityPairCardInner)
