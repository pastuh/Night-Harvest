import { useForgetModel } from '../hooks/useForgetModel'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  BannedModel,
  CivitaiDomain,
  CivitaiModelDetail,
  CivitaiModelDetailVersion,
  InventoryRecord,
  MissingLinkStatus,
  MissingModel,
  TagFolderRule,
  WatchRuleTestModel
} from '../../../shared/types'
import { MAX_MISSING_CONFIRM_HITS } from '../../../shared/types'
import { formatCompactCount, isModelArchived, isModelTakenDown } from '../../../shared/civitai-meta'
import { checkpointTypeText, civitaiModeTitle, commercialUseText, modelNameText } from '../utils/civitai-labels'
import { isVersionEarlyAccess } from '../../../shared/early-access'
import { BuzzAccessActions } from './BuzzAccessActions'
import { formatCountdownTo, domainLabel, getSiteBase, isDisplayablePreviewUrl } from '../../../shared/utils'
import { tagsEqual } from '../../../shared/tag-fuzzy'
import { intlLocale } from '../../../shared/locale'
import { isUnsortedRoutingTag, isPermanentlyBannedModelTag, isPausedOnlyModelTag, expandCivitaiTagNames } from '../../../shared/tag-routing'
import { PreviewThumb } from './PreviewThumb'
import { toCachedPreviewSrc } from '../../../shared/preview-cache-url'
import { ConfirmModal } from './ConfirmModal'
import { useNotify } from './ui/notify'
import { Spinner } from './ui/Spinner'
import { FastTagAssignModal } from './FastTagAssignModal'
import {
  cardTagFolderRole,
  cardTagFolderRoleClass,
  shortCardFolderLabel,
  tagFolderRouteLabel
} from './gallery-card-utils'
import { useI18n } from '../i18n/context'
import { useTagVisibility } from '../tag-visibility'
import { ipcErrorText } from '../utils/ipc-error'
import { VersionNameRow } from './VersionNameRow'
import {
  buildVersionPairIndex,
  tierScannableFromDetailVersion
} from '../../../shared/quality-tier-pair'
import { useDownloadQueue } from '../hooks/useDownloadQueue'
import { mapPreviewSrcs, previewSrcSame, toPreviewSrc, toVideoPlaySrc } from '../utils/preview-src'
import { groupPreviewImages, previewImageKey } from '../../../shared/preview-gallery'
import { sanitizeCivitaiHtml } from '../../../shared/sanitize-html'
import { TagAutocompleteInput } from './TagAutocompleteInput'
import { useLayer } from './ui/layer-stack'

export type ModelDetailTarget =
  | {
      kind: 'browse'
      modelId: number
      versionId: number
      name?: string
      previewUrls?: string[]
      previewUrl?: string
      domain?: CivitaiDomain
      /** Open with local data only — Civitai fetch waits for Retry. */
      deferRemote?: boolean
      /** Opened from Early access tab — do not auto-promote deferred rows on detail load. */
      fromAwaitingAccess?: boolean
      /** Folder assigned from Missing Fast tag before the file is in Library. */
      preferredRoutingTag?: string
    }
  | {
      kind: 'library'
      record: InventoryRecord
      domain?: CivitaiDomain
      siblingRecords?: InventoryRecord[]
      /** Open with local data only — Civitai fetch waits for Retry. */
      deferRemote?: boolean
    }

interface Props {
  target: ModelDetailTarget
  onClose: () => void
  onShowInFolder?: (path: string) => void
  onSelectLibraryRecord?: (record: InventoryRecord) => void
  ownedVersionIds?: number[]
  onShowInLibrary?: (modelId: number, modelName: string) => void
  /** Open Tag folders with this Civitai tag prefilled (when Fast tag is off). */
  onOpenTagFolders?: (tag: string) => void
  /** Owned inventory rows for this model (disk preview paths). */
  ownedRecords?: InventoryRecord[]
  onBannedChange?: (
    modelId: number,
    banned: boolean,
    stub?: { name?: string; versionId?: number }
  ) => void
  onInventoryRefresh?: () => void | Promise<void>
  /** Push refreshed likes/downloads into the live Browse grid after API detail load. */
  onSeedBrowseModels?: (models: WatchRuleTestModel[]) => void
  /**
   * App's exclusion list once it is loaded (kept current by exclusions:list). Without it the page
   * reads the whole list over IPC, which rebuilds it in main.
   */
  exclusions?: readonly import('../../../shared/types').ExclusionReviewItem[]
  onQueueRefresh?: () => void | Promise<void>
  /** Fast tag assign (same as Library). */
  inventory?: InventoryRecord[]
  tagRules?: TagFolderRule[]
  tagSuggestions?: string[]
  /** Tags that permanently ban this model (settings.bannedTags) — style chips like the Library card. */
  bannedTags?: string[]
  /** Tags temporarily paused (settings.hiddenTags) — style chips like the Library card. */
  pausedTags?: string[]
  confirmTagFolderMoves?: boolean
  loraFolder?: string
  checkpointFolder?: string
  fastTagMode?: boolean
  onFastTagModeChange?: (enabled: boolean) => void
  onSaveTagRules?: (rules: TagFolderRule[]) => Promise<void>
  /** When true, show a Videos tab for Civitai video previews (Browse setting). */
  browseVideoPreviews?: boolean
  /** Bust Library grid thumbnail cache after saving a new on-disk preview. */
  onLibraryPreviewSaved?: (versionId: number) => void
  /** Version ids in the Awaiting access inventory (not only download-queue deferred rows). */
  awaitingVersionIds?: Set<number>
  /** `{user}`: Civitai username of the API key (settings, from GET /me). */
  civitaiUsername?: string
  onOpenSettings?: () => void
}

type VersionSort = 'default' | 'downloads' | 'likes'
type PreviewMediaTab = 'images' | 'videos' | 'all'

function fallbackPreviewUrls(target: ModelDetailTarget, libraryRecord: InventoryRecord | null): string[] {
  if (target.kind === 'library') {
    const path = libraryRecord?.previewPath ?? target.record.previewPath
    return path ? [path] : []
  }
  if (target.previewUrls?.length) return target.previewUrls
  return target.previewUrl ? [target.previewUrl] : []
}

function licenseBool(value: boolean | undefined, yes: string, no: string): string {
  if (value === true) return yes
  if (value === false) return no
  return '—'
}

function sortVersions(
  versions: CivitaiModelDetailVersion[],
  sort: VersionSort
): CivitaiModelDetailVersion[] {
  if (sort === 'default') return versions
  const list = [...versions]
  if (sort === 'downloads') {
    list.sort(
      (a, b) =>
        (b.downloadCount ?? 0) - (a.downloadCount ?? 0) || a.name.localeCompare(b.name)
    )
  } else {
    list.sort(
      (a, b) =>
        (b.thumbsUpCount ?? 0) - (a.thumbsUpCount ?? 0) || a.name.localeCompare(b.name)
    )
  }
  return list
}

/** Immediate shell from browse/library target while Civitai detail loads. */
function stubDetailFromTarget(
  target: ModelDetailTarget,
  modelId: number
): CivitaiModelDetail | null {
  if (target.kind === 'library') {
    const rows = [
      target.record,
      ...(target.siblingRecords ?? [])
    ].filter((r) => r.versionId > 0)
    const byVersion = new Map<number, InventoryRecord>()
    for (const row of rows) byVersion.set(row.versionId, row)
    if (!byVersion.size) return null
    const primary = byVersion.get(target.record.versionId) ?? target.record
    return {
      modelId,
      versionId: primary.versionId,
      name: primary.modelName,
      versionName: primary.versionName,
      type: primary.modelType || 'LORA',
      baseModel: primary.baseModel,
      creator: primary.author,
      tags: expandCivitaiTagNames(primary.civitaiTags ?? []),
      license: { commercialUse: '—' },
      sourceDomain: primary.civitaiDomain ?? target.domain ?? 'red',
      pageUrl: `${getSiteBase(primary.civitaiDomain ?? target.domain ?? 'red')}/models/${modelId}?modelVersionId=${primary.versionId}`,
      versions: [...byVersion.values()].map((r) => ({
        id: r.versionId,
        name: r.versionName || r.modelName,
        baseModel: r.baseModel || '—',
        downloadCount: r.downloadCount,
        thumbsUpCount: r.thumbsUpCount,
        previewUrl: r.previewPath || undefined,
        previewUrls: r.previewPath ? [r.previewPath] : undefined
      }))
    }
  }
  if (target.versionId <= 0) return null
  const previewUrls = target.previewUrls?.length
    ? target.previewUrls
    : target.previewUrl
      ? [target.previewUrl]
      : undefined
  return {
    modelId,
    versionId: target.versionId,
    name: target.name?.trim() || `Model #${modelId}`,
    versionName: target.name?.trim() || '',
    type: 'LORA',
    baseModel: '',
    tags: [],
    license: { commercialUse: '—' },
    sourceDomain: target.domain ?? 'red',
    pageUrl: `${getSiteBase(target.domain ?? 'red')}/models/${modelId}?modelVersionId=${target.versionId}`,
    versions: [
      {
        id: target.versionId,
        name: target.name?.trim() || `#${target.versionId}`,
        baseModel: '—',
        previewUrl: previewUrls?.[0],
        previewUrls
      }
    ]
  }
}

/** Toast ids of the model detail messages (a new message of a kind replaces the previous one). */
const PREVIEW_TOAST = 'model-detail-preview'
const ASSIGN_TOAST = 'model-detail-assign'
const FAST_TAG_TOAST = 'model-detail-fast-tag'

export function ModelDetailPage({
  target,
  onClose,
  onShowInFolder,
  onSelectLibraryRecord,
  ownedVersionIds,
  onShowInLibrary,
  onOpenTagFolders,
  ownedRecords = [],
  onBannedChange,
  onInventoryRefresh,
  onSeedBrowseModels,
  exclusions,
  onQueueRefresh,
  inventory = [],
  tagRules = [],
  tagSuggestions = [],
  bannedTags = [],
  pausedTags = [],
  confirmTagFolderMoves = true,
  loraFolder = '',
  checkpointFolder = '',
  fastTagMode = false,
  onFastTagModeChange,
  onSaveTagRules,
  browseVideoPreviews = false,
  onLibraryPreviewSaved,
  awaitingVersionIds,
  civitaiUsername,
  onOpenSettings
}: Props) {
  const { t, locale } = useI18n()
  const tagVisibility = useTagVisibility()
  // Preview / tag messages are toasts (one slot per kind; errors stay until dismissed).
  const notify = useNotify()
  const { requestForget, confirmation: forgetConfirmation } = useForgetModel(() => onClose())
  const queue = useDownloadQueue()
  const exclusionsRef = useRef(exclusions)
  exclusionsRef.current = exclusions
  const [detail, setDetail] = useState<CivitaiModelDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [activeVersionId, setActiveVersionId] = useState(
    target.kind === 'library' ? target.record.versionId : target.versionId
  )
  const [libraryRecord, setLibraryRecord] = useState(
    target.kind === 'library' ? target.record : null
  )
  const [versionSort, setVersionSort] = useState<VersionSort>('default')
  const [versionFilter, setVersionFilter] = useState('')
  /** Whole-model ban (banned_models) — blocks every version. */
  const [modelBanned, setModelBanned] = useState(false)
  /** Individual version bans for this model. */
  const [excludedVersionIds, setExcludedVersionIds] = useState<Set<number>>(() => new Set())
  const [banBusy, setBanBusy] = useState(false)
  /** Confirm dialog: this version only, or Ban all (whole model). */
  const [confirmBan, setConfirmBan] = useState<'version' | 'all' | null>(null)
  const [downloadBusyIds, setDownloadBusyIds] = useState<Set<number>>(() => new Set())
  const [previewOverrides, setPreviewOverrides] = useState<Record<number, string[]>>({})
  const [previewSources, setPreviewSources] = useState<Record<string, string[]>>({})
  const [previewIndex, setPreviewIndex] = useState(0)
  /** Original preview indices that failed to load — dropped from the carousel so you can
      navigate freely (no auto-skip trap when a dead URL sits between two valid ones). */
  const [brokenIndexes, setBrokenIndexes] = useState<Set<number>>(() => new Set())
  const [previewFetchBusy, setPreviewFetchBusy] = useState(false)
  const [previewsFetchedVersions, setPreviewsFetchedVersions] = useState<Set<number>>(
    () => new Set()
  )
  const [previewSaveBusy, setPreviewSaveBusy] = useState(false)
  const [previewSaveOk, setPreviewSaveOk] = useState(false)
  const [preferredPreviewByVersion, setPreferredPreviewByVersion] = useState<Record<number, string>>(
    {}
  )
  const [previewEpoch, setPreviewEpoch] = useState(0)
  const [previewMediaTab, setPreviewMediaTab] = useState<PreviewMediaTab>('images')
  const [videoPreviewIndex, setVideoPreviewIndex] = useState(0)
  const [fastTagTarget, setFastTagTarget] = useState<string | null>(null)
  const [assignTagOpen, setAssignTagOpen] = useState(false)
  const [assignTagQuery, setAssignTagQuery] = useState('')
  const [assignTagBusy, setAssignTagBusy] = useState(false)
  const pageRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const backRef = useRef<HTMLButtonElement>(null)
  const assignButtonRef = useRef<HTMLButtonElement>(null)
  const versionFilterRef = useRef<HTMLInputElement>(null)
  const focusAssignButtonRef = useRef(false)
  /** Closing the assign row gives the focus to its Assign button (the field unmounts with the row). */
  const closeAssignRow = useCallback(() => {
    focusAssignButtonRef.current = true
    setAssignTagOpen(false)
    setAssignTagQuery('')
  }, [])
  useEffect(() => {
    if (assignTagOpen || !focusAssignButtonRef.current) return
    focusAssignButtonRef.current = false
    assignButtonRef.current?.focus({ preventScroll: true })
  }, [assignTagOpen])
  // A modal layer without containment, like the reconcile page: focus on the
  // title when it opens, no trap, no aria-modal; App keeps the opener restore. The stack takes Escape before any field
  // (the assign list outside a dialog is no layer), so the page owns its inner state: an open assign row closes first
  // (its list with it), then the page. While an assign runs the row stays (its Cancel is disabled too).
  // The focused version filter with text clears first (the search field's own Escape, which the stack's
  // preventDefault stops).
  useLayer({
    kind: 'modelDetail',
    modal: true,
    contain: false,
    elementRef: pageRef,
    initialFocusRef: titleRef,
    onEscape: () => {
      if (assignTagOpen) {
        if (!assignTagBusy) closeAssignRow()
        return
      }
      if (versionFilterRef.current && document.activeElement === versionFilterRef.current && versionFilterRef.current.value) {
        setVersionFilter('')
        return
      }
      onClose()
    }
  })
  const [showTagRoutes, setShowTagRoutes] = useState(() => {
    try {
      return localStorage.getItem('civitai-model-detail-show-tag-routes') === '1'
    } catch {
      return false
    }
  })
  const [pathsOpen, setPathsOpen] = useState(false)
  const [licenseOpen, setLicenseOpen] = useState(false)
  const [unavailableConfirmed, setUnavailableConfirmed] = useState(false)
  const [missingHitCount, setMissingHitCount] = useState<number | null>(null)
  /** Download link verdict of the Missing row's version (not_found = Civitai does not serve the file). */
  const [missingLink, setMissingLink] = useState<{ versionId: number; status: MissingLinkStatus; checkedAt?: string } | null>(null)
  // The Missing row's version and whether the download link check (missing:checkLink) still runs.
  const [missingVersionId, setMissingVersionId] = useState<number | null>(null)
  const [linkCheckRunning, setLinkCheckRunning] = useState(false)
  const [allowRemote, setAllowRemote] = useState(() => !target.deferRemote)
  const [loadElapsed, setLoadElapsed] = useState(0)

  const modelId = target.kind === 'library' ? target.record.modelId : target.modelId
  // The page's messages belong to this model; they close when another model opens or the page closes.
  useEffect(
    () => () => {
      notify.dismiss(PREVIEW_TOAST)
      notify.dismiss(ASSIGN_TOAST)
      notify.dismiss(FAST_TAG_TOAST)
    },
    [modelId, notify]
  )
  const fetchVersionId =
    target.kind === 'library' ? target.record.versionId : target.versionId

  /** Reset preview/detail state only when opening a different model or version — not on record patches. */
  const targetIdentity = useMemo(() => {
    if (target.kind === 'library') {
      return `library:${target.record.modelId}:${target.record.versionId}`
    }
    return `browse:${target.modelId}:${target.versionId}:${target.deferRemote ? 'defer' : 'live'}`
  }, [
    target.kind,
    target.kind === 'library' ? target.record.modelId : target.modelId,
    target.kind === 'library' ? target.record.versionId : target.versionId,
    target.kind === 'browse' ? target.deferRemote : false
  ])

  const stubDetail = useMemo(
    () => stubDetailFromTarget(target, modelId),
    [target, modelId]
  )
  const displayDetail = detail ?? stubDetail

  const swarmPath =
    libraryRecord?.swarmPath ?? (target.kind === 'library' ? target.record.swarmPath : undefined)
  const domain =
    target.domain ??
    (target.kind === 'library' ? target.record.civitaiDomain : target.domain) ??
    'com'

  const ownedSet = useMemo(() => {
    const ids = new Set<number>(ownedVersionIds ?? [])
    if (target.kind === 'library') {
      ids.add(target.record.versionId)
      for (const s of target.siblingRecords ?? []) ids.add(s.versionId)
    }
    return ids
  }, [ownedVersionIds, target])

  const queuedVersionIds = useMemo(() => {
    const ids = new Set<number>()
    for (const item of queue.items) {
      if (
        item.versionId > 0 &&
        (item.status === 'queued' || item.status === 'downloading')
      ) {
        ids.add(item.versionId)
      }
    }
    return ids
  }, [queue.items])

  const failedQueueByVersionId = useMemo(() => {
    const map = new Map<number, string>()
    for (const item of queue.items) {
      if (item.versionId > 0 && item.status === 'failed') {
        map.set(item.versionId, item.id)
      }
    }
    return map
  }, [queue.items])

  const deferredVersionIds = useMemo(() => {
    const ids = new Set<number>()
    for (const item of queue.items) {
      if (item.versionId > 0 && item.status === 'deferred') ids.add(item.versionId)
    }
    return ids
  }, [queue.items])

  const promoteDeferredVersionIds = useMemo(() => {
    const ids = new Set<number>()
    for (const versionId of awaitingVersionIds ?? []) ids.add(versionId)
    for (const versionId of deferredVersionIds) ids.add(versionId)
    return ids
  }, [awaitingVersionIds, deferredVersionIds])

  /** Once per model detail load — promote deferred versions that Civitai already opened. */
  const unlockedPromoteKeyRef = useRef<string | null>(null)
  const videoBackfillStartedRef = useRef(new Set<number>())

  useEffect(() => {
    unlockedPromoteKeyRef.current = null
  }, [modelId])

  useEffect(() => {
    if (!detail || modelBanned || !allowRemote || loading) return
    if (target.kind === 'browse' && target.fromAwaitingAccess) return
    const key = `${detail.modelId}:${detail.versions.map((v) => `${v.id}:${v.availability ?? ''}:${v.earlyAccessEndsAt ?? ''}`).join('|')}`
    if (unlockedPromoteKeyRef.current === key) return

    const candidates = detail.versions.filter(
      (v) =>
        promoteDeferredVersionIds.has(v.id) &&
        !ownedSet.has(v.id) &&
        !excludedVersionIds.has(v.id) &&
        !isVersionEarlyAccess(v)
    )
    if (!candidates.length) {
      unlockedPromoteKeyRef.current = key
      return
    }

    unlockedPromoteKeyRef.current = key
    let cancelled = false
    void (async () => {
      let any = false
      for (const v of candidates) {
        // No-op when not deferred; promotes when Waiting row is stale vs live Public.
        const { ok } = await window.api.retryDeferred(v.id)
        if (ok) any = true
      }
      if (!cancelled && any) await onQueueRefresh?.()
    })()
    return () => {
      cancelled = true
    }
  }, [
    detail,
    modelBanned,
    excludedVersionIds,
    allowRemote,
    loading,
    ownedSet,
    onQueueRefresh,
    target,
    promoteDeferredVersionIds
  ])

  useEffect(() => {
    setDetail(null)
    setActiveVersionId(target.kind === 'library' ? target.record.versionId : target.versionId)
    if (target.kind === 'library') setLibraryRecord(target.record)
    setVersionSort('default')
    setVersionFilter('')
    setAllowRemote(!target.deferRemote)
    setReloadToken(0)
    setBrokenIndexes(new Set())
    setPreviewOverrides({})
    setPreviewSources({})
    setPreviewsFetchedVersions(new Set())
    setPreferredPreviewByVersion({})
    setPreviewSaveOk(false)
  }, [targetIdentity])

  useEffect(() => {
    if (target.kind !== 'library') return
    setLibraryRecord(target.record)
  }, [
    target.kind,
    target.kind === 'library' ? target.record.versionId : 0,
    target.kind === 'library' ? target.record.previewPath : '',
    target.kind === 'library' ? target.record.modelPath : ''
  ])

  useEffect(() => {
    let cancelled = false
    void window.api.getBannedModels().then((list) => {
      if (!cancelled) setModelBanned(list.some((b: BannedModel) => b.modelId === modelId))
    })
    void (exclusionsRef.current ? Promise.resolve(exclusionsRef.current) : window.api.getExclusions()).then((items) => {
      if (cancelled) return
      const excluded = new Set<number>()
      for (const item of items) {
        if (item.kind === 'excludedVersion' && item.modelId === modelId && item.versionId && item.versionId > 0) {
          excluded.add(item.versionId)
        }
      }
      setExcludedVersionIds(excluded)
    })
    return () => {
      cancelled = true
    }
  }, [modelId])

  // App's exclusion list changes after the open (exclusions:list, ~1 s coalesced); follow it (a cheap
  // filter of one model) so an exclusion made or lifted elsewhere shows here too.
  useEffect(() => {
    if (!exclusions) return
    const excluded = new Set<number>()
    for (const item of exclusions) {
      if (item.kind === 'excludedVersion' && item.modelId === modelId && item.versionId && item.versionId > 0) {
        excluded.add(item.versionId)
      }
    }
    setExcludedVersionIds((prev) =>
      prev.size === excluded.size && [...excluded].every((id) => prev.has(id)) ? prev : excluded
    )
  }, [exclusions, modelId])

  const applyMissingRow = (row: MissingModel | null | undefined) => {
    setUnavailableConfirmed(row?.status === 'unavailable')
    setMissingHitCount(row?.hitCount ?? null)
    setMissingVersionId(row?.versionId ?? null)
    setMissingLink(row?.versionId && row.linkStatus
      ? { versionId: row.versionId, status: row.linkStatus, checkedAt: row.linkCheckedAt }
      : null)
  }
  const isLinkGone = (versionId: number) => missingLink?.status === 'not_found' && missingLink.versionId === versionId

  useEffect(() => {
    let cancelled = false
    setUnavailableConfirmed(false)
    setMissingHitCount(null)
    setMissingVersionId(null)
    setMissingLink(null)
    void window.api.getMissingOne(modelId).then((row) => {
      if (cancelled || !row) return
      applyMissingRow(row)
    })
    return () => {
      cancelled = true
    }
  }, [modelId, reloadToken, allowRemote])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    const localOnly = !allowRemote
    // A Missing row's version says "Checking…" until the link check below answers (no check: the usual Download).
    setLinkCheckRunning(!localOnly && typeof window.api.checkMissingLink === 'function')
    void window.api
      .getModelDetail({
        modelId,
        versionId: fetchVersionId,
        domain,
        swarmPath,
        localOnly,
        modelName:
          target.kind === 'library'
            ? target.record.modelName
            : target.name,
        previewUrl:
          target.kind === 'library'
            ? target.record.previewPath
              ? window.api.toMediaUrl(target.record.previewPath)
              : undefined
            : target.previewUrl ?? target.previewUrls?.[0],
        author: target.kind === 'library' ? target.record.author : undefined,
        baseModel: target.kind === 'library' ? target.record.baseModel : undefined,
        modelType: target.kind === 'library' ? target.record.modelType : undefined
      })
      .then((d) => {
        if (cancelled) return
        setDetail(d)
        if (fetchVersionId <= 0 && d.versionId > 0) setActiveVersionId(d.versionId)
        setError(null)
        if (!localOnly) {
          // Persist already done in main; refresh Library + seed Browse live grid counts.
          void onInventoryRefresh?.()
          if (d.versions?.length) {
            void Promise.all([
              exclusionsRef.current
                ? Promise.resolve(exclusionsRef.current)
                : window.api.getExclusions().catch(() => [] as import('../../../shared/types').ExclusionReviewItem[]),
              window.api.getBannedModels().catch(() => [] as import('../../../shared/types').BannedModel[])
            ]).then(([excl, banned]) => {
              if (cancelled) return
              const excluded = new Set<number>()
              for (const item of excl) {
                if (
                  item.kind === 'excludedVersion' &&
                  item.modelId === d.modelId &&
                  item.versionId &&
                  item.versionId > 0
                ) {
                  excluded.add(item.versionId)
                }
              }
              const wholeBanned = banned.some((b) => b.modelId === d.modelId)
              onSeedBrowseModels?.(
                d.versions.map((v) => ({
                  id: d.modelId,
                  versionId: v.id,
                  name: d.name,
                  versionName: v.name,
                  type: d.type,
                  baseModel: v.baseModel || d.baseModel || '',
                  tags: d.tags ?? [],
                  pageUrl: d.pageUrl ?? '',
                  creator: d.creator,
                  inInventory: false,
                  isBanned: wholeBanned || excluded.has(v.id),
                  downloadCount: v.downloadCount,
                  thumbsUpCount: v.thumbsUpCount,
                  publishedAt: v.publishedAt
                }))
              )
            })
          }
        }
      })
      .catch((err) => {
        if (cancelled) return
        setDetail(null)
        setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (cancelled) return
        setLoading(false)
        void window.api.getMissingOne(modelId).then((row) => {
          if (cancelled) return
          applyMissingRow(row)
          // The API 404 alone does not say whether Civitai still serves the file; main asks the download link.
          if (!row?.versionId || localOnly || typeof window.api.checkMissingLink !== 'function') {
            setLinkCheckRunning(false)
            return
          }
          void window.api.checkMissingLink(modelId).then((checked) => {
            if (!cancelled && checked?.modelId === modelId) applyMissingRow(checked)
          }).catch(() => {}).finally(() => {
            if (!cancelled) setLinkCheckRunning(false)
          })
        }).catch(() => {
          if (!cancelled) setLinkCheckRunning(false)
        })
      })
    return () => {
      cancelled = true
    }
  }, [modelId, fetchVersionId, domain, swarmPath, reloadToken, allowRemote, targetIdentity, onInventoryRefresh, onSeedBrowseModels])

  useEffect(() => {
    if (!loading || !allowRemote) {
      setLoadElapsed(0)
      return
    }
    const started = Date.now()
    setLoadElapsed(0)
    const timer = window.setInterval(() => {
      setLoadElapsed(Math.floor((Date.now() - started) / 1000))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [loading, allowRemote, modelId, reloadToken])

  const retryLoad = useCallback(() => {
    setAllowRemote(true)
    setReloadToken((n) => n + 1)
  }, [])

  const friendlyError = useMemo(() => {
    if (!error) return null
    const msg = ipcErrorText(t, locale, error)
      .replace(/^Error invoking remote method '[^']+':\s*/i, '')
      .replace(/^Error:\s*/i, '')
      .trim()
    return msg || error
  }, [error, t, locale])

  const errorLooksNotFound = Boolean(
    friendlyError && (/\b404\b/.test(friendlyError) || /not found/i.test(friendlyError))
  )

  const hasLicenseInfo = Boolean(
    detail &&
      ((detail.license.commercialUse && detail.license.commercialUse !== '—') ||
        detail.license.derivatives != null ||
        detail.license.noCredit != null ||
        detail.license.differentLicense != null)
  )

  const activeVersionMeta = displayDetail?.versions.find((v) => v.id === activeVersionId)

  const title =
    displayDetail?.name ??
    (target.kind === 'library' ? target.record.modelName : target.name) ??
    `Model #${modelId}`
  const versionLabel =
    activeVersionMeta?.name ??
    displayDetail?.versionName ??
    libraryRecord?.versionName ??
    (target.kind === 'library' ? target.record.versionName : undefined)
  const baseModelLabel =
    activeVersionMeta?.baseModel ||
    displayDetail?.baseModel ||
    libraryRecord?.baseModel ||
    (target.kind === 'library' ? target.record.baseModel : undefined)
  const creatorLabel =
    displayDetail?.creator ||
    (target.kind === 'library' ? target.record.author : undefined) ||
    undefined

  const ownedRecordForActive = useMemo(() => {
    if (libraryRecord && libraryRecord.versionId === activeVersionId) return libraryRecord
    return ownedRecords.find((r) => r.versionId === activeVersionId) ?? null
  }, [libraryRecord, ownedRecords, activeVersionId])

  const previewUrls = useMemo(() => {
    const override = previewOverrides[activeVersionId]
    if (override?.length) return override
    // Prefer on-disk library thumbnail over shared Civitai list images.
    if (ownedRecordForActive?.previewPath) {
      return [ownedRecordForActive.previewPath]
    }
    // For a browsed model, keep the preview the user actually clicked as the first
    // entry, then append Civitai's full set — otherwise a dead first URL from the
    // API would silently replace the visible thumbnail with "No image".
    if (target.kind === 'browse' && (target.previewUrls?.length || target.previewUrl)) {
      const seed = target.previewUrls?.length
        ? target.previewUrls
        : [target.previewUrl as string]
      const meta = activeVersionMeta?.previewUrls?.length
        ? activeVersionMeta.previewUrls
        : activeVersionMeta?.previewUrl
          ? [activeVersionMeta.previewUrl]
          : []
      const merged: string[] = []
      for (const u of [...seed, ...meta]) {
        if (u && !merged.includes(u)) merged.push(u)
      }
      if (merged.length) return merged
    }
    if (activeVersionMeta?.previewUrls?.length) return activeVersionMeta.previewUrls
    if (activeVersionMeta?.previewUrl) return [activeVersionMeta.previewUrl]
    return fallbackPreviewUrls(target, libraryRecord)
  }, [
    previewOverrides,
    activeVersionId,
    activeVersionMeta,
    ownedRecordForActive,
    libraryRecord,
    target
  ])

  useEffect(() => {
    setPreviewIndex(0)
    setVideoPreviewIndex(0)
    setPreviewMediaTab('images')
    setBrokenIndexes(new Set())
  }, [activeVersionId, previewUrls.join('|'), previewEpoch])

  useEffect(() => {
    setPreviewSaveOk(false)
  }, [activeVersionId])

  /** Search/crawl often omits version images[] — fetch gallery covers on open when detail lacks them. */
  useEffect(() => {
    if (!displayDetail || activeVersionId <= 0 || previewFetchBusy || loading) return
    if (previewsFetchedVersions.has(activeVersionId)) return

    const isOwnedLibrary =
      ownedSet.has(activeVersionId) ||
      (target.kind === 'library' &&
        (libraryRecord?.versionId === activeVersionId || target.record.versionId === activeVersionId))

    // Library rows keep the on-disk thumbnail until the user loads the Civitai gallery.
    if (isOwnedLibrary) return

    const meta = displayDetail.versions.find((v) => v.id === activeVersionId)
    const embedded = meta?.previewUrls?.length
      ? meta.previewUrls
      : meta?.previewUrl
        ? [meta.previewUrl]
        : []
    const hasDisplayableImage = embedded.some((u) => isDisplayablePreviewUrl(u))
    const hasVideo = Boolean(meta?.videoPreviewUrls?.length || meta?.videoPreviewUrl)
    if (hasDisplayableImage && (!browseVideoPreviews || hasVideo)) {
      setPreviewsFetchedVersions((prev) => new Set(prev).add(activeVersionId))
      return
    }
    void loadVersionPreviews(activeVersionId)
  }, [
    displayDetail,
    activeVersionId,
    previewFetchBusy,
    loading,
    previewsFetchedVersions,
    ownedSet,
    target,
    libraryRecord,
    browseVideoPreviews
  ])

  useEffect(() => {
    if (activeVersionId <= 0) return
    let cancelled = false

    const remember = (url: string) => {
      if (cancelled || !url.trim()) return
      setPreferredPreviewByVersion((prev) => ({
        ...prev,
        [activeVersionId]: toPreviewSrc(url)
      }))
    }

    if (ownedSet.has(activeVersionId)) {
      const rec =
        ownedRecords.find((r) => r.versionId === activeVersionId) ??
        (libraryRecord?.versionId === activeVersionId ? libraryRecord : null)
      if (rec?.previewPath) remember(rec.previewPath)
      return () => {
        cancelled = true
      }
    }

    void window.api.getPreferredPreviewUrl(activeVersionId).then((url) => {
      if (url) remember(url)
    })
    return () => {
      cancelled = true
    }
  }, [activeVersionId, ownedRecords, libraryRecord, ownedSet])

  const videoPreviewUrls = useMemo(() => {
    const raw =
      activeVersionMeta?.videoPreviewUrls?.length
        ? activeVersionMeta.videoPreviewUrls
        : activeVersionMeta?.videoPreviewUrl
          ? [activeVersionMeta.videoPreviewUrl]
          : []
    return mapPreviewSrcs(raw)
  }, [activeVersionMeta])

  const showVideoTab = browseVideoPreviews && videoPreviewUrls.length > 0
  const safeVideoIndex = Math.min(videoPreviewIndex, Math.max(0, videoPreviewUrls.length - 1))
  // The Videos tab plays the remote Civitai URL itself; nothing is stored on disk.
  const selectedVideoUrl = videoPreviewUrls[safeVideoIndex]
  // A remote video plays only from a Civitai media host; any other gets the no-video placeholder.
  const selectedVideoSrc = selectedVideoUrl ? toVideoPlaySrc(selectedVideoUrl) : ''

  useEffect(() => {
    videoBackfillStartedRef.current.clear()
  }, [activeVersionId])

  /** Versions marked image-complete before video fetch existed — backfill video URLs. */
  useEffect(() => {
    if (!browseVideoPreviews || !displayDetail || activeVersionId <= 0 || loading || previewFetchBusy) {
      return
    }
    const meta = displayDetail.versions.find((v) => v.id === activeVersionId)
    if (meta?.videoPreviewUrls?.length || meta?.videoPreviewUrl) return
    if (videoBackfillStartedRef.current.has(activeVersionId)) return
    videoBackfillStartedRef.current.add(activeVersionId)

    void (async () => {
      try {
        const [resolved] = await window.api.resolvePreviewBatch(
          [
            {
              modelId,
              versionId: activeVersionId,
              sourceDomain: domain,
              nsfw: detail?.nsfw ?? meta?.nsfw,
              nsfwLevel: detail?.nsfwLevel ?? meta?.nsfwLevel,
              strictVersion: true,
              interactive: true
            }
          ],
          'all'
        )
        if (!resolved?.videoPreviewUrl && !resolved?.videoPreviewUrls?.length) return
        setDetail((d) => {
          if (!d) return d
          return {
            ...d,
            versions: d.versions.map((v) =>
              v.id === activeVersionId
                ? {
                    ...v,
                    videoPreviewUrl: resolved.videoPreviewUrl ?? v.videoPreviewUrl,
                    videoPreviewUrls: resolved.videoPreviewUrls ?? v.videoPreviewUrls
                  }
                : v
            )
          }
        })
      } catch {
        videoBackfillStartedRef.current.delete(activeVersionId)
      }
    })()
  }, [
    browseVideoPreviews,
    displayDetail,
    activeVersionId,
    loading,
    previewFetchBusy,
    modelId,
    domain,
    detail?.nsfw,
    detail?.nsfwLevel
  ])

  const formatVersionDate = (iso?: string) => {
    if (!iso) return null
    const ms = Date.parse(iso)
    if (!Number.isFinite(ms)) return null
    const d = new Date(ms)
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    return `${y}-${m}-${day}`
  }

  const canFastTag = Boolean(onSaveTagRules && onInventoryRefresh)
  const onTagClick = useCallback(
    (tag: string) => {
      notify.dismiss(FAST_TAG_TOAST)
      if (fastTagMode && canFastTag) {
        setFastTagTarget(tag)
        return
      }
      onOpenTagFolders?.(tag)
    },
    [fastTagMode, canFastTag, onOpenTagFolders, notify]
  )

  const canAssignModelToTag = Boolean(
    (libraryRecord || ownedRecordForActive) &&
      (libraryRecord?.versionId ?? ownedRecordForActive?.versionId ?? 0) > 0
  )

  const assignModelToTag = useCallback(
    async (rawTag: string) => {
      const tagName = rawTag.trim()
      const versionId = libraryRecord?.versionId ?? ownedRecordForActive?.versionId ?? 0
      if (!tagName || versionId <= 0 || assignTagBusy) return
      setAssignTagBusy(true)
      notify.dismiss(ASSIGN_TOAST)
      try {
        await window.api.assignTag([versionId], tagName)
        notify.success(t('modelDetail.assignModelToTagDone', { tag: tagName }), { id: ASSIGN_TOAST })
        setAssignTagQuery('')
        setAssignTagOpen(false)
        await onInventoryRefresh?.()
      } catch (err) {
        notify.error(err instanceof Error ? err.message : String(err), { id: ASSIGN_TOAST })
      } finally {
        setAssignTagBusy(false)
      }
    },
    [libraryRecord, ownedRecordForActive, assignTagBusy, onInventoryRefresh, t, notify]
  )

  const modelDescriptionText = detail?.modelDescription?.trim() || ''
  const modelDescriptionHtml = detail?.modelDescriptionHtml?.trim() || ''
  const activeVersionDescription = activeVersionMeta?.versionDescription?.trim() || ''
  const activeVersionDescriptionHtml = activeVersionMeta?.versionDescriptionHtml?.trim() || ''
  const swarmDescription = detail?.swarmMeta?.description?.trim() || ''
  const showModelDescription = Boolean(modelDescriptionHtml || modelDescriptionText)
  const showVersionDescription = Boolean(
    (activeVersionDescriptionHtml || activeVersionDescription) &&
      activeVersionDescription !== modelDescriptionText &&
      activeVersionDescriptionHtml !== modelDescriptionHtml
  )
  const showSwarmFallback =
    Boolean(swarmDescription) &&
    !showModelDescription &&
    !showVersionDescription

  const sanitizedModelDescriptionHtml = useMemo(
    () => (modelDescriptionHtml ? sanitizeCivitaiHtml(modelDescriptionHtml) : ''),
    [modelDescriptionHtml]
  )
  const sanitizedVersionDescriptionHtml = useMemo(
    () => (activeVersionDescriptionHtml ? sanitizeCivitaiHtml(activeVersionDescriptionHtml) : ''),
    [activeVersionDescriptionHtml]
  )

  const modalitySource = useMemo(
    () => ({
      modelName: title,
      versionName: versionLabel,
      baseModel: baseModelLabel || undefined,
      modelDescription: modelDescriptionText || undefined,
      versionDescription: activeVersionDescription || undefined
    }),
    [title, versionLabel, baseModelLabel, modelDescriptionText, activeVersionDescription]
  )

  const routingForTags = useMemo(() => {
    const fromLibrary =
      libraryRecord?.routingTag?.trim() ||
      ownedRecordForActive?.routingTag?.trim() ||
      ''
    if (fromLibrary && !isUnsortedRoutingTag(fromLibrary)) return fromLibrary
    const preferred =
      target.kind === 'browse' ? target.preferredRoutingTag?.trim() || '' : ''
    if (preferred && !isUnsortedRoutingTag(preferred)) return preferred
    const q = queue.items.find(
      (i) =>
        i.versionId === activeVersionId &&
        (i.status === 'queued' || i.status === 'downloading' || i.status === 'deferred')
    )
    const fromQueue = q?.routingTag?.trim() || ''
    if (fromQueue && !isUnsortedRoutingTag(fromQueue)) return fromQueue
    return fromLibrary
  }, [
    libraryRecord?.routingTag,
    ownedRecordForActive?.routingTag,
    target,
    queue.items,
    activeVersionId
  ])
  const folderLabelForTags = useMemo(() => {
    if (!routingForTags && !(libraryRecord ?? ownedRecordForActive)) return null
    return shortCardFolderLabel(
      routingForTags || (libraryRecord ?? ownedRecordForActive)?.routingTag,
      (libraryRecord ?? ownedRecordForActive)?.baseModel || baseModelLabel,
      tagRules,
      loraFolder,
      checkpointFolder
    )
  }, [
    routingForTags,
    libraryRecord,
    ownedRecordForActive,
    baseModelLabel,
    tagRules,
    loraFolder,
    checkpointFolder
  ])
  const folderRouteIsManual = Boolean(
    (libraryRecord ?? ownedRecordForActive)?.routingLocked ||
      (target.kind === 'browse' && target.preferredRoutingTag?.trim())
  )

  /** Civitai API tags + Library-saved tags (API list is often incomplete vs card chips). */
  const displayTags = useMemo(() => {
    const seen = new Set<string>()
    const out: string[] = []
    const push = (raw: string | undefined) => {
      const name = raw?.trim()
      if (!name) return
      const key = name.toLowerCase()
      if (seen.has(key)) return
      seen.add(key)
      out.push(name)
    }
    for (const t of expandCivitaiTagNames(detail?.tags)) push(t)
    for (const t of expandCivitaiTagNames(libraryRecord?.civitaiTags)) push(t)
    for (const t of expandCivitaiTagNames(ownedRecordForActive?.civitaiTags)) push(t)
    // Folder route name (e.g. Fast-tag rename) may not be a Civitai tag — still show as final.
    if (routingForTags && !isUnsortedRoutingTag(routingForTags)) {
      if (!out.some((t) => tagsEqual(t, routingForTags))) push(routingForTags)
    }
    // Hidden tags (Tag folders ×) are not drawn here either.
    return out.filter((t) => !tagVisibility.isHidden(t))
  }, [detail?.tags, libraryRecord?.civitaiTags, ownedRecordForActive?.civitaiTags, routingForTags, tagVisibility])

  const sortedVersions = useMemo(
    () => (displayDetail ? sortVersions(displayDetail.versions, versionSort) : []),
    [displayDetail, versionSort]
  )

  const versionPairIndex = useMemo(() => {
    if (!displayDetail?.versions.length) return new Map<number, { tier: 'high' | 'low'; mateVersionId: number }>()
    return buildVersionPairIndex(displayDetail.versions, (v) =>
      tierScannableFromDetailVersion(displayDetail.modelId, v)
    )
  }, [displayDetail])

  const filteredVersions = useMemo(() => {
    const q = versionFilter.trim().toLowerCase()
    if (!q) return sortedVersions
    return sortedVersions.filter((v) => {
      if (v.name.toLowerCase().includes(q)) return true
      if (String(v.id).includes(q)) return true
      const pair = versionPairIndex.get(v.id)
      if (pair && String(pair.mateVersionId).includes(q)) return true
      return false
    })
  }, [sortedVersions, versionFilter, versionPairIndex])

  const versionsHaveMixedBaseModels = useMemo(() => {
    if (!displayDetail || displayDetail.versions.length < 2) return false
    const bases = new Set(
      displayDetail.versions.map((v) => v.baseModel.trim().toLowerCase()).filter(Boolean)
    )
    return bases.size > 1
  }, [displayDetail])

  const ownedCount = useMemo(() => {
    if (!displayDetail) return ownedSet.size
    return displayDetail.versions.filter((v) => ownedSet.has(v.id)).length
  }, [displayDetail, ownedSet])

  const activeVersionExcluded = activeVersionId > 0 && excludedVersionIds.has(activeVersionId)
  /** Active version blocked by whole-model ban or this-version exclude. */
  const activeBlocked = modelBanned || activeVersionExcluded
  const isVersionBlocked = useCallback(
    (versionId: number) => modelBanned || (versionId > 0 && excludedVersionIds.has(versionId)),
    [modelBanned, excludedVersionIds]
  )

  const switchVersion = (versionId: number) => {
    if (versionId === activeVersionId) return
    setActiveVersionId(versionId)
    if (target.kind === 'library') {
      const sib =
        target.siblingRecords?.find((r) => r.versionId === versionId) ??
        ownedRecords.find((r) => r.versionId === versionId) ??
        (target.record.versionId === versionId ? target.record : null)
      if (sib) {
        setLibraryRecord(sib)
        onSelectLibraryRecord?.(sib)
      } else {
        setLibraryRecord(null)
      }
    } else {
      setLibraryRecord(ownedRecords.find((r) => r.versionId === versionId) ?? null)
    }
  }

  const applyVersionPreviews = (versionId: number, urls: string[]) => {
    setPreviewOverrides((prev) => {
      const next = { ...prev }
      if (urls.length) next[versionId] = urls
      else delete next[versionId]
      return next
    })
    if (!urls.length) return
    setDetail((d) => {
      if (!d) return d
      return {
        ...d,
        versions: d.versions.map((v) =>
          v.id === versionId
            ? { ...v, previewUrl: urls[0], previewUrls: urls }
            : v
        )
      }
    })
    if (versionId === activeVersionId) setPreviewIndex(0)
  }

  const loadVersionPreviews = async (versionId: number = activeVersionId) => {
    if (versionId <= 0 || previewFetchBusy) return
    setPreviewFetchBusy(true)
    notify.dismiss(PREVIEW_TOAST)
    try {
      const [resolved] = await window.api.resolvePreviewBatch(
        [
          {
            modelId,
            versionId,
            sourceDomain: domain,
            nsfw: detail?.nsfw ?? displayDetail?.versions.find((v) => v.id === versionId)?.nsfw,
            nsfwLevel:
              detail?.nsfwLevel ??
              displayDetail?.versions.find((v) => v.id === versionId)?.nsfwLevel,
            strictVersion: true,
            interactive: true,
            gallery: true
          }
        ],
        'all'
      )
      const urls =
        resolved?.previewUrls?.length
          ? resolved.previewUrls
          : resolved?.previewUrl
            ? [resolved.previewUrl]
            : []
      // Gallery slides are images, while cache/CDN alternatives stay within a slide.
      const groups = resolved?.previewImages ?? groupPreviewImages(urls)
      const ownedRec =
        ownedSet.has(versionId)
          ? ownedRecords.find((r) => r.versionId === versionId) ??
            (libraryRecord?.versionId === versionId ? libraryRecord : null)
          : null
      const remotePref = await window.api.getPreferredPreviewUrl(versionId)
      const savedPref = remotePref ??
        preferredPreviewByVersion[versionId] ??
        (ownedRec?.previewPath
          ? toPreviewSrc(ownedRec.previewPath)
          : undefined)
      let preferredGroup = -1
      if (savedPref?.trim()) {
        setPreferredPreviewByVersion((prev) => ({
          ...prev,
          [versionId]: toPreviewSrc(savedPref)
        }))
        preferredGroup = groups.findIndex((sources) => sources.some((u) =>
          previewSrcSame(u, savedPref) || previewImageKey(u) === previewImageKey(savedPref)))
      }
      if (preferredGroup > 0) groups.unshift(...groups.splice(preferredGroup, 1))
      const sourcesByImage: Record<string, string[]> = {}
      const ordered = groups.map((sources, index) => {
        const image = sources.find((u) => /^https?:\/\//i.test(u)) ?? sources[0]
        sourcesByImage[image] = index === 0 && preferredGroup >= 0 && ownedRec?.previewPath
          ? [ownedRec.previewPath, ...sources] : sources
        return image
      }).filter(Boolean)
      setPreviewSources((prev) => ({ ...prev, ...sourcesByImage }))
      applyVersionPreviews(versionId, ordered)
      if (resolved?.videoPreviewUrl || resolved?.videoPreviewUrls?.length) {
        setDetail((d) => {
          if (!d) return d
          return {
            ...d,
            versions: d.versions.map((v) =>
              v.id === versionId
                ? {
                    ...v,
                    videoPreviewUrl: resolved.videoPreviewUrl ?? v.videoPreviewUrl,
                    videoPreviewUrls: resolved.videoPreviewUrls ?? v.videoPreviewUrls
                  }
                : v
            )
          }
        })
      }
      setBrokenIndexes(new Set())
      setPreviewEpoch((n) => n + 1)
      if (!groups.length) {
        notify.info(t('modelDetail.noVersionPreviews'), { id: PREVIEW_TOAST })
      }
    } catch (err) {
      notify.error(err instanceof Error ? err.message : String(err), { id: PREVIEW_TOAST })
    } finally {
      if (versionId > 0) {
        setPreviewsFetchedVersions((prev) => new Set(prev).add(versionId))
      }
      setPreviewFetchBusy(false)
    }
  }

  /** Only previews that loaded (or haven't failed yet) — broken URLs are dropped so
      navigation steps between real images instead of getting stuck on a dead one. */
  const validPreviewUrls = useMemo(
    () => (brokenIndexes.size ? previewUrls.filter((_, i) => !brokenIndexes.has(i)) : previewUrls),
    [previewUrls, brokenIndexes]
  )

  /** All image previews across versions (for the All tab grid). */
  const allPreviewGridUrls = useMemo(() => {
    const seen = new Set<string>()
    const out: string[] = []
    const remember = (url?: string) => {
      const trimmed = url?.trim()
      if (!trimmed || seen.has(previewImageKey(trimmed)) || !isDisplayablePreviewUrl(trimmed)) return
      seen.add(previewImageKey(trimmed))
      out.push(trimmed)
    }
    for (const url of validPreviewUrls) remember(url)
    for (const v of displayDetail?.versions ?? []) {
      if (v.previewUrls?.length) {
        for (const url of v.previewUrls) remember(url)
      } else {
        remember(v.previewUrl)
      }
      const override = previewOverrides[v.id]
      if (override?.length) {
        for (const url of override) remember(url)
      }
    }
    return out
  }, [validPreviewUrls, displayDetail?.versions, previewOverrides])

  const previewCount = validPreviewUrls.length
  const safeIndex = Math.min(previewIndex, Math.max(0, previewCount - 1))
  const selectedPreviewUrl = validPreviewUrls[safeIndex]
  const canSavePreview = Boolean(selectedPreviewUrl)
  const versionGalleryLoaded = previewsFetchedVersions.has(activeVersionId)
  const civitaiGalleryLoaded = Boolean(previewOverrides[activeVersionId]?.length)
  const showLoadPreviews =
    (previewMediaTab === 'images' || previewMediaTab === 'all') &&
    activeVersionId > 0 &&
    !previewFetchBusy &&
    // Keep "Load previews" until a full Civitai gallery fetch has run (not just a search stub).
    !civitaiGalleryLoaded
  const showPreviewCounter =
    previewMediaTab === 'images' &&
    previewCount >= 1 &&
    (versionGalleryLoaded || civitaiGalleryLoaded)
  const savePreviewLabel =
    !ownedSet.has(activeVersionId)
      ? t('modelDetail.useAsPreview')
      : previewCount > 1 && safeIndex > 0
        ? t('modelDetail.useAsPreview')
        : t('modelDetail.savePreview')
  const savePreviewHint =
    !ownedSet.has(activeVersionId)
      ? t('modelDetail.useAsPreviewBrowseHint')
      : previewCount > 1
        ? t('modelDetail.useAsPreviewHint')
        : t('modelDetail.savePreviewHint')
  const savedPreferredUrl = preferredPreviewByVersion[activeVersionId]
  const isCurrentPreviewPreferred = Boolean(
    savedPreferredUrl && selectedPreviewUrl && previewSrcSame(selectedPreviewUrl, savedPreferredUrl)
  )
  const showSavePreviewButton =
    previewCount > 0 && !isCurrentPreviewPreferred && (versionGalleryLoaded || civitaiGalleryLoaded || Boolean(selectedPreviewUrl))

  useEffect(() => {
    if (!isCurrentPreviewPreferred) setPreviewSaveOk(false)
  }, [isCurrentPreviewPreferred])

  /** A preview URL failed to load — drop it from the carousel. The next valid image
      shifts into the current slot, so we keep showing something instead of "No image". */
  const handlePreviewError = useCallback(() => {
    let origIdx = -1
    let seen = 0
    for (let i = 0; i < previewUrls.length; i++) {
      if (brokenIndexes.has(i)) continue
      if (seen === safeIndex) {
        origIdx = i
        break
      }
      seen++
    }
    if (origIdx >= 0) {
      setBrokenIndexes((prev) => {
        const next = new Set(prev)
        next.add(origIdx)
        return next
      })
    }
    setPreviewIndex((i) => Math.min(i, Math.max(0, previewCount - 2)))
  }, [previewUrls, brokenIndexes, safeIndex, previewCount])

  const saveSelectedPreview = async () => {
    if (!canSavePreview || previewSaveBusy) return
    setPreviewSaveBusy(true)
    notify.dismiss(PREVIEW_TOAST)
    setPreviewSaveOk(false)
    try {
      const result = await window.api.setPreviewFromUrl(
        activeVersionId,
        selectedPreviewUrl as string,
        modelId
      )
      if (result.savedToLibrary && result.record) {
        const record = result.record
        setLibraryRecord(result.record)
        onSelectLibraryRecord?.(result.record)
        const diskSrc = result.record.previewPath
          ? window.api.toMediaUrl(result.record.previewPath)
          : (selectedPreviewUrl as string)
        if (result.record.previewPath) {
          setPreferredPreviewByVersion((prev) => ({
            ...prev,
            [activeVersionId]: selectedPreviewUrl as string
          }))
        }
        const all = validPreviewUrls.length
          ? [...validPreviewUrls]
          : [selectedPreviewUrl as string]
        setPreviewSources((prev) => ({ ...prev,
          [selectedPreviewUrl as string]: [diskSrc, ...(prev[selectedPreviewUrl as string] ?? [selectedPreviewUrl as string])]
        }))
        const reordered = [
          selectedPreviewUrl as string,
          ...all.filter(
            (u) => !previewSrcSame(u, selectedPreviewUrl as string) && !previewSrcSame(u, diskSrc)
          )
        ]
        applyVersionPreviews(activeVersionId, reordered)
        setPreviewIndex(0)
        setPreviewSaveOk(true)
        notify.success(t('modelDetail.previewSaved'), { id: PREVIEW_TOAST })
        onLibraryPreviewSaved?.(activeVersionId)
      } else {
        const all = validPreviewUrls.length
          ? [...validPreviewUrls]
          : [selectedPreviewUrl as string]
        const reordered = [
          selectedPreviewUrl as string,
          ...all.filter((u) => u !== selectedPreviewUrl)
        ]
        applyVersionPreviews(activeVersionId, reordered)
        setPreferredPreviewByVersion((prev) => ({
          ...prev,
          [activeVersionId]: toPreviewSrc(selectedPreviewUrl as string)
        }))
        setPreviewIndex(0)
        setPreviewSaveOk(true)
        notify.success(t('modelDetail.previewPreferenceSaved'), { id: PREVIEW_TOAST })
      }
    } catch (err) {
      notify.error(ipcErrorText(t, locale, err), { id: PREVIEW_TOAST })
    } finally {
      setPreviewSaveBusy(false)
    }
    void onInventoryRefresh?.()
  }

  const markDownloadBusy = (versionId: number, busy: boolean) => {
    setDownloadBusyIds((prev) => {
      const next = new Set(prev)
      if (busy) next.add(versionId)
      else next.delete(versionId)
      return next
    })
  }

  /** Lift version exclude / whole-model ban for one version so Download can proceed. */
  const allowVersionForDownload = async (versionId: number) => {
    if (!isVersionBlocked(versionId) || modelId <= 0 || versionId <= 0) return
    const siblings = (displayDetail?.versions ?? [])
      .filter((row) => row.id > 0 && row.id !== versionId)
      .map((row) => ({
        versionId: row.id,
        modelName: title,
        versionName: row.name,
        baseModel: row.baseModel,
        author: creatorLabel,
        previewUrl: row.previewUrl,
        modelType: detail?.type,
        tags: detail?.tags
      }))
    if (typeof window.api.allowVersion === 'function') {
      await window.api.allowVersion({ modelId, versionId, siblings })
    } else if (modelBanned) {
      await window.api.unbanModel(modelId)
    }
    if (modelBanned) {
      setModelBanned(false)
      // allowVersion keeps siblings excluded when lifting a whole-model ban.
      const keptExcluded = new Set(
        siblings.map((s) => s.versionId).filter((id) => id > 0 && id !== versionId)
      )
      setExcludedVersionIds(keptExcluded)
      onBannedChange?.(modelId, false, { name: title, versionId })
    } else {
      setExcludedVersionIds((prev) => {
        const next = new Set(prev)
        next.delete(versionId)
        return next
      })
      onBannedChange?.(modelId, false, { name: title, versionId })
    }
  }

  const downloadVersion = async (v: CivitaiModelDetailVersion) => {
    if (ownedSet.has(v.id) || downloadBusyIds.has(v.id)) {
      return
    }
    // Live API still gated — leave on Awaiting access.
    if (isVersionEarlyAccess(v)) return
    // A Missing-listed model (API 404) still gets Download: the download link may serve the file. For a model
    // confirmed unavailable, main reopens its Missing row on this manual enqueue.
    // Not when the download link itself answered 404 on every host.
    if (isLinkGone(v.id)) return

    const queuedItem = queue.items.find(
      (item) => item.versionId === v.id && item.status === 'queued'
    )
    if (queuedItem) {
      if (queue.paused) {
        markDownloadBusy(v.id, true)
        try {
          await window.api.runDownloadNow(queuedItem.id)
          await onQueueRefresh?.()
        } finally {
          markDownloadBusy(v.id, false)
        }
      }
      return
    }
    if (queuedVersionIds.has(v.id)) return

    const failedId = failedQueueByVersionId.get(v.id)
    if (failedId) {
      markDownloadBusy(v.id, true)
      try {
        if (queue.paused) await window.api.runDownloadNow(failedId)
        else await window.api.retryFailedDownload(failedId)
        await onQueueRefresh?.()
      } finally {
        markDownloadBusy(v.id, false)
      }
      return
    }

    markDownloadBusy(v.id, true)
    try {
      // Excluded / banned version — Download means allow this version again, then queue.
      if (isVersionBlocked(v.id)) {
        await allowVersionForDownload(v.id)
      }
      // Stale deferred row (creator ended EA early) — promote to real queue.
      if (deferredVersionIds.has(v.id)) {
        const { ok, queue: nextQueue } = await window.api.retryDeferred(v.id)
        if (ok) {
          if (queue.paused) {
            const item = nextQueue.items.find(
              (row) => row.versionId === v.id && row.status === 'queued'
            )
            if (item) await window.api.runDownloadNow(item.id)
          }
          await onQueueRefresh?.()
          return
        }
      }
      await window.api.enqueueDownload(
        {
          modelId,
          versionId: v.id,
          modelName: title,
          modelType: detail?.type,
          author: creatorLabel,
          sourceDomain: domain,
          previewUrl: v.previewUrl
        },
        {
          modelName: title,
          previewUrl: v.previewUrl,
          modelType: detail?.type,
          author: creatorLabel,
          manual: true,
          startNow: queue.paused
        }
      )
      await onQueueRefresh?.()
    } finally {
      markDownloadBusy(v.id, false)
    }
  }

  const runBanVersion = useCallback(async () => {
    if (banBusy || modelId <= 0 || activeVersionId <= 0) return
    setBanBusy(true)
    setConfirmBan(null)
    try {
      if (typeof window.api.excludeVersion === 'function') {
        await window.api.excludeVersion({
          modelId,
          versionId: activeVersionId,
          modelName: title,
          versionName: versionLabel,
          previewUrl:
            activeVersionMeta?.previewUrl ??
            detail?.versions?.[0]?.previewUrl ??
            libraryRecord?.previewPath,
          author: creatorLabel || undefined,
          baseModel: baseModelLabel,
          modelType: detail?.type,
          sourceDomain: domain,
          tags: detail?.tags
        })
        setExcludedVersionIds((prev) => new Set(prev).add(activeVersionId))
        onBannedChange?.(modelId, true, { name: title, versionId: activeVersionId })
      } else {
        // Older preload — fall back to whole-model ban.
        await window.api.banModel(modelId, title, {
          modelName: title,
          versionId: activeVersionId,
          previewUrl:
            activeVersionMeta?.previewUrl ??
            detail?.versions?.[0]?.previewUrl ??
            libraryRecord?.previewPath,
          author: creatorLabel || undefined,
          baseModel: baseModelLabel,
          modelType: detail?.type,
          sourceDomain: domain,
          tags: detail?.tags,
          downloadCount: detail?.downloadCount ?? libraryRecord?.downloadCount,
          thumbsUpCount: detail?.thumbsUpCount ?? libraryRecord?.thumbsUpCount
        })
        setModelBanned(true)
        onBannedChange?.(modelId, true)
      }
      await onInventoryRefresh?.()
    } finally {
      setBanBusy(false)
    }
  }, [
    banBusy,
    modelId,
    activeVersionId,
    title,
    versionLabel,
    detail,
    activeVersionMeta,
    libraryRecord,
    creatorLabel,
    baseModelLabel,
    domain,
    onBannedChange,
    onInventoryRefresh
  ])

  const runBanAll = useCallback(async () => {
    if (banBusy || modelId <= 0) return
    setBanBusy(true)
    setConfirmBan(null)
    try {
      await window.api.banModel(modelId, title, {
        modelName: title,
        versionId: activeVersionId > 0 ? activeVersionId : undefined,
        previewUrl:
          activeVersionMeta?.previewUrl ?? detail?.versions?.[0]?.previewUrl ?? libraryRecord?.previewPath,
        author: creatorLabel || undefined,
        baseModel: baseModelLabel,
        modelType: detail?.type,
        sourceDomain: domain,
        tags: detail?.tags,
        downloadCount: detail?.downloadCount ?? libraryRecord?.downloadCount,
        thumbsUpCount: detail?.thumbsUpCount ?? libraryRecord?.thumbsUpCount
      })
      setModelBanned(true)
      onBannedChange?.(modelId, true)
      await onInventoryRefresh?.()
    } finally {
      setBanBusy(false)
    }
  }, [
    banBusy,
    modelId,
    title,
    activeVersionId,
    detail,
    activeVersionMeta,
    libraryRecord,
    creatorLabel,
    baseModelLabel,
    domain,
    onBannedChange,
    onInventoryRefresh
  ])

  const runUnban = useCallback(async () => {
    if (banBusy || modelId <= 0) return
    setBanBusy(true)
    try {
      if (modelBanned) {
        await window.api.unbanModel(modelId)
        setModelBanned(false)
        onBannedChange?.(modelId, false)
      } else if (activeVersionId > 0 && excludedVersionIds.has(activeVersionId)) {
        const siblings = (displayDetail?.versions ?? [])
          .filter((v) => v.id > 0 && v.id !== activeVersionId)
          .map((v) => ({
            versionId: v.id,
            modelName: title,
            versionName: v.name,
            baseModel: v.baseModel,
            author: creatorLabel,
            previewUrl: v.previewUrl,
            modelType: detail?.type,
            tags: detail?.tags
          }))
        if (typeof window.api.allowVersion === 'function') {
          await window.api.allowVersion({
            modelId,
            versionId: activeVersionId,
            siblings
          })
        } else {
          await window.api.unbanModel(modelId)
        }
        setExcludedVersionIds((prev) => {
          const next = new Set(prev)
          next.delete(activeVersionId)
          return next
        })
        onBannedChange?.(modelId, false, { name: title, versionId: activeVersionId })
      }
    } finally {
      setBanBusy(false)
    }
  }, [
    banBusy,
    modelId,
    modelBanned,
    activeVersionId,
    excludedVersionIds,
    displayDetail,
    title,
    creatorLabel,
    detail,
    onBannedChange
  ])

  const displayTarget: ModelDetailTarget =
    target.kind === 'library' && libraryRecord
      ? { ...target, record: libraryRecord }
      : target

  return (
    <div ref={pageRef} className="model-detail-page">
      <div className="model-detail-page-toolbar">
        <div className="model-detail-page-toolbar-start">
          <button ref={backRef} type="button" className="btn-sm model-detail-back-btn" onClick={onClose}>
            ← {t('modelDetail.back')}
          </button>
          <div className="model-detail-page-toolbar-title">
            {/* The focus target on open (not a Tab stop); Tab from it goes to Back, which comes first. */}
            <h2
              ref={titleRef}
              tabIndex={-1}
              title={modelNameText(title, t)}
              onKeyDown={(e) => {
                if (e.key !== 'Tab' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || !backRef.current) return
                e.preventDefault()
                backRef.current.focus()
              }}
            >
              {modelNameText(title, t)}
            </h2>
            {modelBanned && <span className="model-detail-banned-badge">{t('modelDetail.banned')}</span>}
            {activeVersionExcluded && !modelBanned && (
              <span className="model-detail-banned-badge">{t('modelDetail.versionExcluded')}</span>
            )}
            {missingLink?.status === 'not_found' && missingLink.versionId === activeVersionId ? (
              <span
                className="model-detail-unavailable-badge"
                title={t('modelDetail.linkNotFoundHint', { date: formatVersionDate(missingLink.checkedAt) ?? '—' })}
              >
                {t('modelDetail.linkNotFound')}
              </span>
            ) : missingLink?.status === 'available' && missingLink.versionId === activeVersionId ? (
              <span
                className="model-detail-unavailable-badge"
                title={t('modelDetail.linkAvailableHint', { date: formatVersionDate(missingLink.checkedAt) ?? '—' })}
              >
                {t('modelDetail.onMissingList')}
              </span>
            ) : unavailableConfirmed ? (
              <span
                className="model-detail-unavailable-badge"
                title={t('modelDetail.unavailableHint')}
              >
                {t('modelDetail.unavailable')}
              </span>
            ) : missingHitCount != null ? (
              <span
                className="model-detail-unavailable-badge"
                title={t('modelDetail.onMissingListHint')}
              >
                {t('modelDetail.onMissingList')}
              </span>
            ) : null}
          </div>
        </div>
        <div className="model-detail-page-toolbar-actions">
          {detail?.pageUrl && (
            <button type="button" className="btn-sm" onClick={() => void window.api.openExternal(detail.pageUrl)}>
              {t('modelDetail.civitaiPage')}
            </button>
          )}
          {onShowInLibrary && modelId > 0 && (
            <button
              type="button"
              className="btn-sm"
              onClick={() => {
                onShowInLibrary(modelId, title)
                onClose()
              }}
            >
              {t('pending.openInLibrary')}
            </button>
          )}
          {displayTarget.kind === 'library' && libraryRecord && onShowInFolder && (
            <button
              type="button"
              className="btn-sm primary"
              onClick={() => onShowInFolder(libraryRecord.modelPath)}
            >
              {t('modelDetail.openInExplorer')}
            </button>
          )}
          {modelId > 0 &&
            (activeBlocked ? (
              <button type="button" className="btn-sm" disabled={banBusy} onClick={() => void runUnban()}>
                {t('modelDetail.unban')}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn-sm danger-btn"
                  disabled={banBusy || activeVersionId <= 0}
                  title={t('modelDetail.banHint')}
                  onClick={() => setConfirmBan('version')}
                >
                  {t('modelDetail.ban')}
                </button>
                <button
                  type="button"
                  className="btn-sm danger-btn"
                  disabled={banBusy}
                  title={t('modelDetail.banAllHint')}
                  onClick={() => setConfirmBan('all')}
                >
                  {t('modelDetail.banAll')}
                </button>
              </>
            ))}
          {activeVersionId !== 0 && (
            <button type="button" className="btn-sm danger-btn" onClick={() => requestForget({
              modelId, versionId: activeVersionId, modelName: title, versionName: versionLabel
            })}>{t('modelActions.forgetVersion')}</button>
          )}
          {modelId > 0 && (
            <button type="button" className="btn-sm danger-btn" onClick={() => requestForget({ modelId, modelName: title })}>
              {t('modelActions.forgetModel')}</button>
          )}
        </div>
      </div>

      {loading && allowRemote && (
        <div className="model-detail-remote-load-banner" role="status" aria-live="polite">
          <span className="app-busy-spinner small" aria-hidden />
          <span>
            {t('modelDetail.loadingRemote', { domain: domainLabel(domain) })}
          </span>
          {loadElapsed > 0 && (
            <span className="muted model-detail-remote-load-elapsed">
              {t('modelDetail.loadingElapsed', { seconds: loadElapsed })}
            </span>
          )}
          {loadElapsed >= 4 && (
            <p className="muted model-detail-remote-load-hint">{t('modelDetail.loadingSlowHint')}</p>
          )}
        </div>
      )}

      <div className="model-detail-page-scroll">
        <div className="model-detail-page-layout">
          <div className="model-detail-page-main">
            <div className="model-detail-page-preview">
              <div className="model-detail-preview-tabs" role="tablist" aria-label={t('modelDetail.previewMediaLabel')}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewMediaTab === 'images'}
                  className={`btn-sm model-detail-preview-tab${previewMediaTab === 'images' ? ' active' : ''}`}
                  onClick={() => setPreviewMediaTab('images')}
                >
                  {t('modelDetail.previewTabImages')}
                </button>
                {showVideoTab ? (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={previewMediaTab === 'videos'}
                    className={`btn-sm model-detail-preview-tab${previewMediaTab === 'videos' ? ' active' : ''}`}
                    onClick={() => setPreviewMediaTab('videos')}
                  >
                    {t('modelDetail.previewTabVideos')}
                  </button>
                ) : null}
                <button
                  type="button"
                  role="tab"
                  aria-selected={previewMediaTab === 'all'}
                  className={`btn-sm model-detail-preview-tab${previewMediaTab === 'all' ? ' active' : ''}`}
                  onClick={() => setPreviewMediaTab('all')}
                >
                  {t('modelDetail.previewTabAll')}
                </button>
              </div>
              <div className="model-detail-preview-wrap">
                {previewMediaTab === 'videos' && showVideoTab ? (
                  selectedVideoSrc ? (
                    <video
                      key={`detail-video-${activeVersionId}-${safeVideoIndex}`}
                      className="preview-modal-img model-detail-preview-img model-detail-preview-video"
                      src={selectedVideoSrc}
                      muted
                      loop
                      playsInline
                      controls
                      preload="metadata"
                    />
                  ) : (
                    <div className="gallery-thumb placeholder preview-empty model-detail-preview-img">
                      <span className="preview-empty-label">{t('modelDetail.noVersionVideos')}</span>
                    </div>
                  )
                ) : previewMediaTab === 'all' ? (
                  allPreviewGridUrls.length > 0 ? (
                    <div className="model-detail-all-previews-grid">
                      {allPreviewGridUrls.map((url) => (
                        <button
                          key={url}
                          type="button"
                          className="model-detail-all-preview-cell"
                          title={url}
                          onClick={() => {
                            const idx = previewUrls.findIndex((u) => previewSrcSame(u, url))
                            if (idx >= 0) {
                              setPreviewIndex(idx)
                              setBrokenIndexes((prev) => {
                                if (!prev.has(idx)) return prev
                                const next = new Set(prev)
                                next.delete(idx)
                                return next
                              })
                            }
                            setPreviewMediaTab('images')
                          }}
                        >
                          <PreviewThumb
                            urls={previewSources[url] ?? [url]}
                            className="model-detail-all-preview-thumb"
                            loading="lazy"
                          />
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="gallery-thumb placeholder preview-empty model-detail-preview-img">
                      <span className="preview-empty-label">{t('modelDetail.noAllPreviews')}</span>
                    </div>
                  )
                ) : (
                  <PreviewThumb
                    key={`detail-preview-${activeVersionId}-${previewEpoch}-${ownedRecordForActive?.previewPath ?? ''}`}
                    urls={previewCount ? previewSources[selectedPreviewUrl as string] ?? [selectedPreviewUrl as string] : []}
                    unavailable={!previewCount && !previewFetchBusy && !loading}
                    className="preview-modal-img model-detail-preview-img"
                    loading="eager"
                    onError={handlePreviewError}
                  />
                )}
              </div>
              <div className="model-detail-preview-controls">
                {previewMediaTab === 'videos' && showVideoTab && videoPreviewUrls.length > 1 && (
                  <div className="model-detail-preview-nav">
                    <button
                      type="button"
                      className="btn-sm"
                      disabled={safeVideoIndex <= 0}
                      onClick={() => setVideoPreviewIndex((i) => Math.max(0, i - 1))}
                    >
                      ←
                    </button>
                    <span className="muted model-detail-preview-count">
                      {t('modelDetail.previewOf', {
                        current: safeVideoIndex + 1,
                        total: videoPreviewUrls.length
                      })}
                    </span>
                    <button
                      type="button"
                      className="btn-sm"
                      disabled={safeVideoIndex >= videoPreviewUrls.length - 1}
                      onClick={() =>
                        setVideoPreviewIndex((i) => Math.min(videoPreviewUrls.length - 1, i + 1))
                      }
                    >
                      →
                    </button>
                  </div>
                )}
                {previewMediaTab === 'images' && showPreviewCounter && (
                  <div className="model-detail-preview-nav">
                    {previewCount > 1 && (
                      <>
                        <button
                          type="button"
                          className="btn-sm"
                          disabled={previewIndex <= 0}
                          onClick={() => {
                            setPreviewIndex((i) => Math.max(0, i - 1))
                          }}
                        >
                          ←
                        </button>
                        <button
                          type="button"
                          className="btn-sm"
                          disabled={previewIndex >= previewCount - 1}
                          onClick={() => {
                            setPreviewIndex((i) => Math.min(previewCount - 1, i + 1))
                          }}
                        >
                          →
                        </button>
                      </>
                    )}
                    <span className="muted model-detail-preview-count">
                      {t('modelDetail.previewOf', {
                        current: safeIndex + 1,
                        total: previewCount
                      })}
                    </span>
                  </div>
                )}
                {previewMediaTab === 'images' && (
                <div className="model-detail-preview-actions">
                  {showLoadPreviews && (
                    <button
                      type="button"
                      className="btn-sm"
                      disabled={previewFetchBusy || activeVersionId <= 0}
                      title={t('modelDetail.loadPreviewsHint')}
                      onClick={() => void loadVersionPreviews(activeVersionId)}
                    >
                      {t('modelDetail.loadPreviews')}
                    </button>
                  )}
                  {previewFetchBusy && (
                    <span className="muted model-detail-preview-loading">
                      {t('modelDetail.loadingPreviews')}
                    </span>
                  )}
                  {showSavePreviewButton && (
                    <button
                      type="button"
                      className={`btn-sm primary${previewSaveOk ? ' model-detail-preview-save-ok' : ''}`}
                      disabled={!canSavePreview || previewSaveBusy}
                      title={savePreviewHint}
                      onClick={() => void saveSelectedPreview()}
                    >
                      {previewSaveBusy
                        ? t('modelDetail.savingPreview')
                        : previewSaveOk
                          ? t('modelDetail.previewSavedOk')
                          : savePreviewLabel}
                    </button>
                  )}
                </div>
                )}
                {previewMediaTab === 'all' && showLoadPreviews ? (
                  <div className="model-detail-preview-actions">
                    <button
                      type="button"
                      className="btn-sm"
                      disabled={previewFetchBusy || activeVersionId <= 0}
                      title={t('modelDetail.loadPreviewsHint')}
                      onClick={() => void loadVersionPreviews(activeVersionId)}
                    >
                      {t('modelDetail.loadPreviews')}
                    </button>
                    {previewFetchBusy && (
                      <Spinner className="muted model-detail-preview-loading" label={t('modelDetail.loadingPreviews')} />
                    )}
                  </div>
                ) : null}
              </div>
              {(displayTags.length > 0 || canAssignModelToTag) && (
                <div className="model-detail-preview-tags">
                  <div className="model-detail-preview-tags-head">
                    <h4>{t('modelDetail.tags')}</h4>
                    <div className="model-detail-preview-tags-actions">
                      {displayTags.length > 0 ? (
                        <button
                          type="button"
                          className={`btn-sm browse-ban-toggle ${showTagRoutes ? 'browse-ban-toggle-on' : 'browse-ban-toggle-off'}`}
                          onClick={() => {
                            setShowTagRoutes((prev) => {
                              const next = !prev
                              try {
                                localStorage.setItem(
                                  'civitai-model-detail-show-tag-routes',
                                  next ? '1' : '0'
                                )
                              } catch {
                                /* ignore */
                              }
                              return next
                            })
                          }}
                          title={t('modelDetail.showTagRoutesTitle')}
                          aria-pressed={showTagRoutes}
                        >
                          {showTagRoutes
                            ? t('modelDetail.showTagRoutesOn')
                            : t('modelDetail.showTagRoutesOff')}
                        </button>
                      ) : null}
                      {onFastTagModeChange && canFastTag && (
                        <button
                          type="button"
                          className={`btn-sm browse-ban-toggle ${fastTagMode ? 'browse-ban-toggle-on' : 'browse-ban-toggle-off'}`}
                          onClick={() => onFastTagModeChange(!fastTagMode)}
                          title={t('gallery.fastTagModeTitle')}
                          aria-pressed={fastTagMode}
                        >
                          {fastTagMode ? t('gallery.fastTagModeOn') : t('gallery.fastTagModeOff')}
                        </button>
                      )}
                    </div>
                  </div>
                  {displayTags.length > 0 ? (
                  <div className="model-detail-preview-tags-list">
                    {displayTags.map((tag) => {
                      const role = cardTagFolderRole(tag, {
                        routingTag: routingForTags,
                        folderLabel: folderLabelForTags,
                        tagRules
                      })
                      const routeLabel =
                        showTagRoutes && role !== 'unmapped'
                          ? tagFolderRouteLabel(tag, tagRules, loraFolder, checkpointFolder)
                          : null
                      const banned = isPermanentlyBannedModelTag(tag, bannedTags)
                      const paused = isPausedOnlyModelTag(tag, pausedTags, bannedTags)
                      const roleTitle =
                        role === 'final'
                          ? t('gallery.tagRoleFinalHint', { tag })
                          : role === 'finalAlias'
                            ? t('gallery.tagRoleFinalAliasHint', { tag })
                            : role === 'mapped'
                            ? routingForTags?.trim()
                              ? t('gallery.tagRoleMappedHint', { tag })
                              : t('gallery.tagRoleMappedPendingHint', { tag })
                            : fastTagMode && canFastTag
                              ? t('modelDetail.fastTagHint', { tag })
                              : onOpenTagFolders
                                ? t('gallery.tagRoleUnmappedHint', { tag })
                                : tag
                      const policyTitle = banned
                        ? t('gallery.tagBlockedOnCardHint', { tag })
                        : paused
                          ? t('gallery.tagPausedOnCardHint', { tag })
                          : null
                      return (
                        <button
                          key={tag}
                          type="button"
                          className={`tag-chip model-detail-tag-btn ${cardTagFolderRoleClass(role)}${
                            banned ? ' is-blocked-tag' : paused ? ' is-paused-tag' : ''
                          }${routeLabel ? ' has-tag-route' : ''}`}
                          title={policyTitle ? `${policyTitle} · ${roleTitle}` : roleTitle}
                          disabled={!canFastTag && !onOpenTagFolders}
                          onClick={() => onTagClick(tag)}
                        >
                          {routeLabel ? (
                            <span className="model-detail-tag-route">
                              <span className="model-detail-tag-route-from">{tag}</span>
                              <span className="model-detail-tag-route-arrow" aria-hidden>
                                →
                              </span>
                              <span className="model-detail-tag-route-to">{routeLabel}</span>
                            </span>
                          ) : (
                            tag
                          )}
                        </button>
                      )
                    })}
                  </div>
                  ) : null}
                  {(folderLabelForTags || folderRouteIsManual) && (
                    <div
                      className={`gallery-folder-line model-detail-folder-line ${folderLabelForTags ? 'is-assigned' : ''} ${folderRouteIsManual ? 'is-manual' : ''}`}
                      title={
                        folderRouteIsManual
                          ? t('gallery.manualFolderHint', {
                              folder: folderLabelForTags || routingForTags || '—'
                            })
                          : folderLabelForTags || undefined
                      }
                    >
                      <span className="muted model-detail-folder-label">{t('modelDetail.folderRoute')}</span>
                      {folderLabelForTags ? (
                        <span className="gallery-folder-path">{folderLabelForTags}</span>
                      ) : (
                        <span className="muted">{t('gallery.defaultFolder')}</span>
                      )}
                      {folderRouteIsManual ? (
                        <span className="gallery-manual-folder-badge">{t('gallery.manualFolder')}</span>
                      ) : null}
                    </div>
                  )}
                  {canAssignModelToTag ? (
                    <div className="model-detail-assign-tag">
                      {!assignTagOpen ? (
                        <button
                          ref={assignButtonRef}
                          type="button"
                          className="btn-sm"
                          disabled={assignTagBusy}
                          title={t('modelDetail.assignModelToTagHint')}
                          onClick={() => {
                            setAssignTagOpen(true)
                            notify.dismiss(ASSIGN_TOAST)
                          }}
                        >
                          {t('modelDetail.assignModelToTag')}
                        </button>
                      ) : (
                        <div className="model-detail-assign-tag-row">
                          <TagAutocompleteInput
                            value={assignTagQuery}
                            onChange={setAssignTagQuery}
                            suggestions={tagSuggestions}
                            singleTag
                            autoFocus
                            matchMode="fuzzy"
                            placeholder={t('modelDetail.assignModelToTagPlaceholder')}
                            confirmLabel={t('gallery.assignFolderConfirm')}
                            confirmText="→"
                            clearable
                            disabled={assignTagBusy}
                            onConfirm={() => void assignModelToTag(assignTagQuery)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && assignTagQuery.trim() && !e.defaultPrevented) {
                                e.preventDefault()
                                void assignModelToTag(assignTagQuery)
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="btn-sm"
                            disabled={assignTagBusy}
                            onClick={closeAssignRow}
                          >
                            {t('common.cancel')}
                          </button>
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              )}
            </div>

            <div className="model-detail-page-info">
              {versionLabel ? (
                <VersionNameRow
                  name={versionLabel}
                  source={modalitySource}
                  variant="detail"
                  className="model-detail-header-version-row"
                />
              ) : null}

              <p className="model-detail-ids muted">
                {`${t('modelDetail.modelIdLabel')} `}<code>#{modelId}</code>
                {activeVersionId > 0 && (
                  <>
                    {' · '}
                    {`${t('modelDetail.versionIdLabel')} `}<code>#{activeVersionId}</code>
                  </>
                )}
                {baseModelLabel ? ` · ${baseModelLabel}` : ''}
                {formatVersionDate(activeVersionMeta?.publishedAt ?? activeVersionMeta?.createdAt) ? (
                  <>
                    {' · '}
                    {formatVersionDate(activeVersionMeta?.publishedAt ?? activeVersionMeta?.createdAt)}
                  </>
                ) : null}
              </p>

              {creatorLabel ? <p className="model-detail-author">{creatorLabel}</p> : null}

              {!loading && (detail?.loadedOffline || (!allowRemote && detail)) ? (
                <div className="model-detail-load-banner is-compact">
                  <span className="muted model-detail-load-banner-text">
                    {missingHitCount != null
                      ? t('modelDetail.missingLocalHits', {
                          count: missingHitCount,
                          max: MAX_MISSING_CONFIRM_HITS
                        })
                      : t('modelDetail.offlineLocalShort')}
                  </span>
                  <button type="button" className="btn-sm" onClick={retryLoad}>
                    {t('modelDetail.retryLoad')}
                  </button>
                </div>
              ) : null}
              {!loading && friendlyError && allowRemote ? (
                <div className="model-detail-load-banner is-compact is-error">
                  <span className="model-detail-error model-detail-load-banner-text">
                    {errorLooksNotFound
                      ? t('modelDetail.loadFailedShort')
                      : `${t('modelDetail.loadFailed')}: ${friendlyError}`}
                    {missingHitCount != null
                      ? ` · ${t('modelDetail.missingHitsOnly', {
                          count: missingHitCount,
                          max: MAX_MISSING_CONFIRM_HITS
                        })}`
                      : ''}
                  </span>
                  <button type="button" className="btn-sm primary" onClick={retryLoad}>
                    {t('modelDetail.retryLoad')}
                  </button>
                </div>
              ) : null}

              {detail && (
                <>
                  {(isModelArchived(detail.mode) || isModelTakenDown(detail.mode)) && (
                    <p
                      className={`model-detail-mode ${isModelTakenDown(detail.mode) ? 'taken-down' : 'archived'}`}
                    >
                      {civitaiModeTitle(detail.mode, t)}
                    </p>
                  )}

                  <div className="model-detail-stats">
                    {detail.downloadCount != null && (
                      <span title={t('gallery.statDownloads')}>
                        ↓ {formatCompactCount(detail.downloadCount)}
                      </span>
                    )}
                    {detail.thumbsUpCount != null && (
                      <span title={t('gallery.statThumbsUp')}>
                        👍 {formatCompactCount(detail.thumbsUpCount)}
                      </span>
                    )}
                    {(() => {
                      const ck = checkpointTypeText(detail.baseModelType, t)
                      return ck ? (
                        <span className="checkpoint-badge" title={t('gallery.checkpointType')}>
                          {ck}
                        </span>
                      ) : null
                    })()}
                    {detail.versions.length > 0 && (
                      <span className="muted">
                        {t('pending.versionsCount', {
                          owned: ownedCount,
                          total: detail.versions.length
                        })}
                      </span>
                    )}
                  </div>

                  {detail.type ? <p className="muted model-detail-type-line">{detail.type}</p> : null}

                  {detail.trainedWords && detail.trainedWords.length > 0 && (
                    <section className="model-detail-section">
                      <h4>
                        {t('modelDetail.triggerWords')}
                        {detail.trainedWordsSource === 'swarm' && (
                          <span className="muted model-detail-source"> {t('modelDetail.fromSwarm')}</span>
                        )}
                      </h4>
                      <p className="muted model-detail-trigger-note">{t('modelDetail.triggerWordsNote')}</p>
                      <div className="model-detail-triggers">
                        {detail.trainedWords.map((w) => (
                          <span key={w} className="model-detail-trigger-chip">
                            {w}
                          </span>
                        ))}
                      </div>
                    </section>
                  )}
                </>
              )}

              {displayTarget.kind === 'library' && libraryRecord && (
                <p className="muted" style={{ fontSize: 12, marginTop: 12 }}>
                  {t('modelDetail.downloadedAt', {
                    when: new Date(libraryRecord.downloadedAt).toLocaleString(intlLocale(locale, undefined))
                  })}
                </p>
              )}
            </div>
          </div>

          {displayDetail && displayDetail.versions.length > 0 && (
            <aside className="model-detail-versions-panel">
              <div className="model-detail-versions-head">
                <h3>
                  {t('modelDetail.versionsHeading', { count: displayDetail.versions.length })}
                  {loading && !detail ? (
                    <span className="muted model-detail-versions-loading">
                      {' '}
                      {t('modelDetail.versionsLoadingMore')}
                    </span>
                  ) : null}
                </h3>
                <label className="model-detail-version-sort">
                  {t('modelDetail.sort')}
                  <select
                    value={versionSort}
                    onChange={(e) => setVersionSort(e.target.value as VersionSort)}
                  >
                    <option value="default">{t('modelDetail.sortDefault')}</option>
                    <option value="downloads">{t('modelDetail.sortDownloads')}</option>
                    <option value="likes">{t('modelDetail.sortLikes')}</option>
                  </select>
                </label>
              </div>
              <div className="model-detail-version-toolbar">
                <input
                  ref={versionFilterRef}
                  type="search"
                  className="model-detail-version-filter"
                  value={versionFilter}
                  onChange={(e) => setVersionFilter(e.target.value)}
                  placeholder={t('modelDetail.versionFilterPlaceholder')}
                  aria-label={t('modelDetail.versionFilterPlaceholder')}
                />
                {versionFilter.trim() ? (
                  <span className="muted model-detail-version-filter-count">
                    {t('modelDetail.versionFilterCount', {
                      shown: filteredVersions.length,
                      total: displayDetail.versions.length
                    })}
                  </span>
                ) : null}
              </div>
              <div className="model-detail-version-table">
                {filteredVersions.length === 0 ? (
                  <p className="muted model-detail-version-empty">{t('modelDetail.versionFilterEmpty')}</p>
                ) : (
                  filteredVersions.map((v) => {
                  const owned = ownedSet.has(v.id)
                  const active = v.id === activeVersionId
                  const ea = isVersionEarlyAccess(v)
                  const onMissingList = missingHitCount != null
                  const inQueue = queuedVersionIds.has(v.id)
                  const isDownloading = queue.items.some(
                    (item) => item.versionId === v.id && item.status === 'downloading'
                  )
                  const isQueuedOnly = inQueue && !isDownloading
                  const queuedPaused = isQueuedOnly && queue.paused
                  const isFailed = failedQueueByVersionId.has(v.id)
                  // Trust live Civitai fields from model detail — not a stale deferred queue flag.
                  const awaiting = ea
                  const busy = downloadBusyIds.has(v.id)
                  const blocked = isVersionBlocked(v.id)
                  const created = formatVersionDate(v.publishedAt ?? v.createdAt)
                  const pairInfo = versionPairIndex.get(v.id)
                  const showBaseOnRow =
                    versionsHaveMixedBaseModels && Boolean(v.baseModel?.trim())
                  const unlockHint =
                    ea && v.earlyAccessEndsAt && new Date(v.earlyAccessEndsAt).getTime() > Date.now()
                      ? formatCountdownTo(v.earlyAccessEndsAt)
                      : null
                  const thumbRaw =
                    previewOverrides[v.id]?.[0] ?? v.previewUrls?.[0] ?? v.previewUrl
                  const thumbSrc = thumbRaw ? toPreviewSrc(thumbRaw) : ''
                  // One-version Buzz actions; Missing / unavailable / banned rows keep their own button.
                  const showBuzz = !owned && ea && !unavailableConfirmed && !onMissingList && !blocked
                  // A version already queued, downloading or failed keeps its queue button.
                  const linkGone = isLinkGone(v.id) && !inQueue && !isDownloading && !isFailed
                  // While the download link is asked, the Missing row's version shows no Download yet.
                  const linkChecking = linkCheckRunning && missingVersionId === v.id && !inQueue && !isDownloading && !isFailed
                  const versionActions = linkChecking ? (
                    <div className="model-detail-version-actions">
                      <span className="muted" title={t('modelDetail.linkCheckingHint')}>
                        {t('modelDetail.linkChecking')}
                      </span>
                    </div>
                  ) : linkGone ? (
                    // Civitai does not serve this file (download link 404 on every host) — no Download.
                    <div className="model-detail-version-actions">
                      <span
                        className="muted"
                        title={t('modelDetail.linkNotFoundHint', { date: formatVersionDate(missingLink?.checkedAt) ?? '—' })}
                      >
                        {t('modelDetail.linkNotFound')}
                      </span>
                    </div>
                  ) : (
                    <div className="model-detail-version-actions">
                      <button
                        type="button"
                        className="btn-sm primary"
                        disabled={
                          busy ||
                          isDownloading ||
                          (isQueuedOnly && !queue.paused) ||
                          awaiting
                        }
                        title={
                          queuedPaused
                            ? t('modelDetail.downloadNowHint')
                            : awaiting
                              ? t('modelDetail.downloadEarlyHint')
                              : blocked
                                ? t('modelDetail.downloadUnbanHint')
                                : isFailed
                                  ? queue.paused
                                    ? t('modelDetail.downloadNowHint')
                                    : t('modelDetail.retryDownloadHint')
                                  : unavailableConfirmed
                                    ? t('modelDetail.unavailableHint')
                                    : onMissingList
                                      ? t('modelDetail.onMissingListHint')
                                      : t('modelDetail.downloadHint')
                        }
                        onClick={() => void downloadVersion(v)}
                      >
                        {queuedPaused
                          ? t('modelDetail.downloadNow')
                          : inQueue
                            ? t('modelDetail.inQueue')
                            : awaiting
                              ? t('modelDetail.awaitingAccess')
                              : blocked
                                ? t('modelDetail.downloadUnban')
                                : isFailed
                                  ? queue.paused
                                    ? t('modelDetail.downloadNow')
                                    : t('modelDetail.retryDownload')
                                  : t('modelDetail.download')}
                      </button>
                    </div>
                  )
                  return (
                    <div
                      key={v.id}
                      className={`model-detail-version-row${active ? ' is-active' : ''}${
                        owned ? ' is-owned' : ' is-missing'
                      }${ea ? ' is-early-access' : ''}${showBuzz ? ' has-buzz' : ''}`}
                    >
                      <button
                        type="button"
                        className="model-detail-version-select"
                        onClick={() => switchVersion(v.id)}
                      >
                        <span className="model-detail-version-thumb" aria-hidden>
                          {thumbSrc ? (
                            <img
                              className="model-detail-version-thumb-img"
                                src={toCachedPreviewSrc(thumbSrc)}
                              alt=""
                              loading="lazy"
                              decoding="async"
                              onError={(e) => {
                                e.currentTarget.style.visibility = 'hidden'
                              }}
                            />
                          ) : (
                            <span className="model-detail-version-thumb-empty" />
                          )}
                        </span>
                        <span className="model-detail-version-select-body">
                        <VersionNameRow
                          name={v.name}
                          source={{
                            modelName: title,
                            versionName: v.name,
                            baseModel: v.baseModel || baseModelLabel || undefined,
                            modelDescription: modelDescriptionText || undefined,
                            versionDescription: v.versionDescription
                          }}
                          variant="detail"
                          className="model-detail-version-name-row"
                        />
                        <span className="model-detail-version-meta muted">
                          <span className="model-detail-version-id">#{v.id}</span>
                          {created ? <span>{created}</span> : null}
                          {showBaseOnRow ? <span>{v.baseModel}</span> : null}
                          {pairInfo ? (
                            <span
                              className={`model-detail-tier-badge is-${pairInfo.tier}`}
                              title={t(
                                pairInfo.tier === 'high'
                                  ? 'modelDetail.pairHigh'
                                  : 'modelDetail.pairLow'
                              )}
                            >
                              {pairInfo.tier === 'high' ? 'H' : 'L'}
                            </span>
                          ) : null}
                          {pairInfo ? (
                            <span className="model-detail-pair-mate muted">
                              {t('modelDetail.pairMate', { id: pairInfo.mateVersionId })}
                            </span>
                          ) : null}
                          {v.downloadCount != null && (
                            <span title={t('gallery.statDownloads')}>
                              ↓ {formatCompactCount(v.downloadCount)}
                            </span>
                          )}
                          {v.thumbsUpCount != null && (
                            <span title={t('gallery.statThumbsUp')}>
                              👍 {formatCompactCount(v.thumbsUpCount)}
                            </span>
                          )}
                        </span>
                        {(ea || unlockHint) && (
                          <span className="model-detail-version-badges">
                            {ea ? (
                              <span className="model-detail-badge is-ea">
                                {unlockHint ? t('modelDetail.earlyAccess') : t('buzz.badgePaid')}
                              </span>
                            ) : null}
                            {unlockHint ? (
                              <span className="muted model-detail-ea-hint">
                                {t('deferredTab.unlocksInShort', { countdown: unlockHint })}
                              </span>
                            ) : null}
                          </span>
                        )}
                        </span>
                      </button>
                      {showBuzz ? (
                        <BuzzAccessActions
                          request={{
                            modelId,
                            versionId: v.id,
                            sourceDomain: domain,
                            modelName: title,
                            versionName: v.name,
                            previewUrl: v.previewUrl,
                            modelType: detail?.type,
                            baseModel: v.baseModel && v.baseModel !== '—' ? v.baseModel : undefined,
                            author: creatorLabel || undefined
                          }}
                          pageUrl={`${getSiteBase(domain)}/models/${modelId}?modelVersionId=${v.id}`}
                          earlyAccessEndsAt={v.earlyAccessEndsAt ?? undefined}
                          civitaiUser={civitaiUsername}
                          onOpenSettings={onOpenSettings}
                          variant="row"
                          fallback={versionActions}
                        />
                      ) : null}
                      {!owned && !showBuzz && versionActions}
                    </div>
                  )
                  })
                )}
              </div>
            </aside>
          )}

          {(showModelDescription || showVersionDescription || showSwarmFallback) && (
            <div className="model-detail-descriptions">
              {showModelDescription ? (
                <section className="model-detail-page-description">
                  <h4>{t('modelDetail.modelDescription')}</h4>
                  {sanitizedModelDescriptionHtml ? (
                    <div
                      className="model-detail-description-body model-detail-description-html"
                      dangerouslySetInnerHTML={{ __html: sanitizedModelDescriptionHtml }}
                    />
                  ) : (
                    <pre className="model-detail-description-body">{modelDescriptionText}</pre>
                  )}
                </section>
              ) : null}
              {showVersionDescription ? (
                <section className="model-detail-page-description">
                  <h4>{t('modelDetail.versionDescription')}</h4>
                  {sanitizedVersionDescriptionHtml ? (
                    <div
                      className="model-detail-description-body model-detail-description-html"
                      dangerouslySetInnerHTML={{ __html: sanitizedVersionDescriptionHtml }}
                    />
                  ) : (
                    <pre className="model-detail-description-body">{activeVersionDescription}</pre>
                  )}
                </section>
              ) : null}
              {showSwarmFallback ? (
                <section className="model-detail-page-description">
                  <h4>
                    {t('modelDetail.swarmDescription')}
                    {detail?.swarmMeta?.source === 'disk' ? (
                      <span className="muted model-detail-source"> {t('modelDetail.swarmMetaDisk')}</span>
                    ) : detail?.swarmMeta ? (
                      <span className="muted model-detail-source">
                        {' '}
                        {t('modelDetail.swarmMetaPreview')}
                      </span>
                    ) : null}
                  </h4>
                  <pre className="model-detail-description-body">{swarmDescription}</pre>
                </section>
              ) : null}
            </div>
          )}

          {(hasLicenseInfo || (displayTarget.kind === 'library' && libraryRecord)) && (
            <div className="model-detail-meta-accordions">
              {hasLicenseInfo && detail ? (
                <details
                  className="model-detail-accordion"
                  open={licenseOpen}
                  onToggle={(e) => setLicenseOpen((e.target as HTMLDetailsElement).open)}
                >
                  <summary>{t('modelDetail.license')}</summary>
                  <dl className="model-detail-dl">
                    <dt>{t('modelDetail.commercialUse')}</dt>
                    <dd>{commercialUseText(detail.license.commercialUse, t)}</dd>
                    <dt>{t('modelDetail.derivatives')}</dt>
                    <dd>
                      {licenseBool(
                        detail.license.derivatives,
                        t('modelDetail.allowed'),
                        t('modelDetail.notAllowed')
                      )}
                    </dd>
                    <dt>{t('modelDetail.creditRequired')}</dt>
                    <dd>
                      {licenseBool(
                        detail.license.noCredit,
                        t('modelDetail.noCreditNeeded'),
                        t('modelDetail.creditNeeded')
                      )}
                    </dd>
                    <dt>{t('modelDetail.differentLicense')}</dt>
                    <dd>
                      {licenseBool(
                        detail.license.differentLicense,
                        t('modelDetail.mustDifferentLicense'),
                        t('modelDetail.sameLicenseOk')
                      )}
                    </dd>
                  </dl>
                </details>
              ) : null}
              {displayTarget.kind === 'library' && libraryRecord ? (
                <details
                  className="model-detail-accordion"
                  open={pathsOpen}
                  onToggle={(e) => setPathsOpen((e.target as HTMLDetailsElement).open)}
                >
                  <summary>{t('modelDetail.filePaths')}</summary>
                  <dl className="preview-paths">
                    <dt>{t('modelDetail.pathModel')}</dt>
                    <dd>{libraryRecord.modelPath}</dd>
                    <dt>{t('modelDetail.pathPreview')}</dt>
                    <dd>{libraryRecord.previewPath || '—'}</dd>
                    <dt>{t('modelDetail.pathSwarm')}</dt>
                    <dd>{libraryRecord.swarmPath}</dd>
                  </dl>
                </details>
              ) : null}
            </div>
          )}
        </div>
      </div>

      {fastTagTarget != null && onSaveTagRules && onInventoryRefresh && (
        <FastTagAssignModal
          tag={fastTagTarget}
          tagRules={tagRules}
          inventory={inventory}
          tagSuggestions={tagSuggestions}
          confirmTagFolderMoves={confirmTagFolderMoves}
          loraFolder={loraFolder}
          checkpointFolder={checkpointFolder}
          onClose={() => setFastTagTarget(null)}
          onSaveTagRules={onSaveTagRules}
          onRefresh={async () => {
            await onInventoryRefresh()
          }}
          onDone={(msg) => {
            notify.success(msg, { id: FAST_TAG_TOAST })
            setFastTagTarget(null)
          }}
        />
      )}

      {forgetConfirmation}
      {confirmBan === 'version' && (
        <ConfirmModal
          title={t('modelDetail.ban')}
          message={t('modelDetail.banConfirm', {
            name: title,
            version: versionLabel || String(activeVersionId)
          })}
          confirmLabel={t('modelDetail.ban')}
          danger
          onConfirm={() => void runBanVersion()}
          onCancel={() => setConfirmBan(null)}
        />
      )}
      {confirmBan === 'all' && (
        <ConfirmModal
          title={t('modelDetail.banAll')}
          message={t('modelDetail.banAllConfirm', {
            name: title,
            count: String(ownedCount)
          })}
          confirmLabel={t('modelDetail.banAll')}
          danger
          onConfirm={() => void runBanAll()}
          onCancel={() => setConfirmBan(null)}
        />
      )}
    </div>
  )
}
