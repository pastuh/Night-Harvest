// The model-actions IPC handlers of initIpc; module state through ctx.
import { ipcMain } from 'electron'
import type {
  BanModelStub,
  CivitaiDomain,
  ExclusionKind
} from '../../shared/types'
import * as inventory from '../inventory'
import { emitMissingList, emitExclusionRemoved } from '../missing-models'
import { sendToRenderer } from '../window-notify'
import type { IpcContext } from './context'
import { queueAction } from '../queue-action'
import { activityMessage, type ActivityText } from '../../shared/activity-message'
import { ipcError } from '../../shared/ipc-errors'
import { announceAutoUpdateOff } from '../auto-update-off'

/** Missing-page kinds Mark seen applies to (same as MissingTab canMarkExclusionSeen). */
const BAN_SEEN_KINDS: ReadonlySet<ExclusionKind> = new Set<ExclusionKind>([
  'bannedManual',
  'bannedByTag',
  'pausedByTag',
  'excludedVersion'
])

export function registerModelActionsIpc(ctx: IpcContext): void {
  /** The Activity line of an automatic Always update turn-off. */
  const logAutoUpdateOff = (text: ActivityText, modelId: number): void =>
    ctx.scheduler.log('info', text, undefined, { source: 'system', modelId })
  /** Queue one model as manual so blocked tags cannot re-skip it.
   *  Returns whether the item is actively queued (not merely still deferred/EA-waiting). */
  function tryManualQueueExclusionModel(
    modelId: number,
    stub?: {
      versionId?: number
      modelName?: string
      modelType?: string
      baseModel?: string
      author?: string
      previewUrl?: string
      tags?: string[]
      sourceDomain?: CivitaiDomain
      /** Fast-tag Allow from Missing — land in this folder when queued. */
      routingTag?: string
    }
  ): { queued: boolean } {
    if (!modelId || modelId <= 0) return { queued: false }
    if (inventory.isModelDownloadBlocked(modelId) || inventory.isForgotten(modelId, stub?.versionId)) return { queued: false }
    // Prefer stub from Missing/ban row — avoid rematerializing the whole Browse gallery
    // (preferred-preview SQL) on every Allow click.
    let browse: import('../../shared/types').WatchRuleTestModel | undefined
    const stubVersionId = stub?.versionId && stub.versionId > 0 ? stub.versionId : 0
    if (!stubVersionId) {
      browse = ctx.scheduler
        .getBrowseGalleryModels(undefined, { preferredPreviews: false })
        .find((m) => m.id === modelId)
    }
    const versionId = stubVersionId || browse?.versionId
    if (!versionId || versionId <= 0) return { queued: false }
    if (inventory.hasVersion(versionId)) return { queued: false }
    const routingTag = stub?.routingTag?.trim() || undefined
    const id = ctx.downloadQueue.enqueue(
      {
        modelId,
        versionId,
        sourceDomain: stub?.sourceDomain ?? browse?.sourceDomain,
        routingTag
      },
      {
        modelName: stub?.modelName || browse?.name,
        modelType: stub?.modelType || browse?.type,
        baseModel: stub?.baseModel || browse?.baseModel,
        author: stub?.author || browse?.creator,
        previewUrl: stub?.previewUrl || browse?.previewUrl,
        civitaiTags: stub?.tags?.length ? stub.tags : browse?.tags,
        routingTag,
        manual: true
      }
    )
    if (!id) return { queued: false }
    // Ensure folder sticks even when enqueue hit an existing Unsorted / deferred row.
    if (routingTag) {
      ctx.downloadQueue.updateRoutingForVersion(versionId, routingTag)
    }
    const after = ctx.downloadQueue.getItems().find((i) => i.versionId === versionId)
    const queued = after?.status === 'queued' || after?.status === 'downloading'
    if (queued && !ctx.downloadQueue.getState().paused) ctx.downloadQueue.start()
    return { queued }
  }

  ipcMain.handle(
    'model:ban',
    queueAction(ctx, async (
      _e,
      payload: {
        modelId: number
        modelName?: string
      } & Partial<BanModelStub>
    ) => {
    // Ban is reversible and retains owned files and inventory records.
    // Keep card in Browse as banned (do not remove from gallery).
    const pending = inventory.getAllPendingVersions().find((p) => p.modelId === payload.modelId)
    const incomplete = inventory.getIncompleteModel(payload.modelId)
    const deferred = inventory
      .getAllDeferredDownloads()
      .find((d) => d.modelId === payload.modelId)
    const owned = inventory.getVersionsForModel(payload.modelId)
    const modelName =
      payload.modelName ??
      owned[0]?.modelName ??
      pending?.modelName ??
      incomplete?.modelName ??
      deferred?.modelName ??
      ''
    const stub: BanModelStub = {
      modelName,
      versionId:
        payload.versionId ??
        pending?.versionId ??
        incomplete?.resolvedVersionId ??
        deferred?.versionId ??
        owned[0]?.versionId,
      modelType:
        payload.modelType || incomplete?.modelType || deferred?.modelType || undefined,
      baseModel:
        payload.baseModel ||
        pending?.baseModel ||
        incomplete?.baseModel ||
        owned[0]?.baseModel,
      author:
        payload.author || pending?.author || incomplete?.author || owned[0]?.author,
      previewUrl:
        payload.previewUrl ||
        pending?.previewUrl ||
        incomplete?.previewUrl ||
        deferred?.previewUrl ||
        (owned[0]?.previewPath ? owned[0].previewPath : undefined),
      pageUrl: payload.pageUrl || incomplete?.pageUrl,
      sourceDomain:
        payload.sourceDomain || incomplete?.sourceDomain || owned[0]?.civitaiDomain,
      tags: payload.tags?.length
        ? payload.tags
        : incomplete?.tags?.length
          ? incomplete.tags
          : owned[0]?.civitaiTags,
      downloadCount: payload.downloadCount ?? owned[0]?.downloadCount,
      thumbsUpCount: payload.thumbsUpCount ?? owned[0]?.thumbsUpCount
    }
    const autoUpdateOff = inventory.banModelAndMarkSeen(payload.modelId, modelName, stub)
    inventory.clearBrowseCardCacheForModel(payload.modelId)
    ctx.scheduler.dismissPendingForModel(payload.modelId)
    ctx.scheduler.markModelBannedInBrowseGallery(payload.modelId, {
      modelName,
      versionId: stub.versionId,
      modelType: stub.modelType,
      baseModel: stub.baseModel,
      author: stub.author,
      previewUrl: stub.previewUrl,
      pageUrl: stub.pageUrl,
      sourceDomain: stub.sourceDomain,
      tags: stub.tags
    })
    ctx.downloadQueue.cancelByModelId(payload.modelId)
    sendToRenderer(() => ctx.mainWindow, 'incomplete:list', inventory.getAllIncompleteModels())
    emitMissingList(() => ctx.mainWindow)
    if (owned.length > 0) {
      ctx.scheduler.log(
        'info',
        activityMessage('bannedModel', { name: modelName || payload.modelId }),
        undefined,
        { source: 'manual', modelId: payload.modelId }
      )
    } else {
      ctx.scheduler.log('info', activityMessage('excludedModel', { modelId: payload.modelId }))
    }
    announceAutoUpdateOff(autoUpdateOff, 'banned', logAutoUpdateOff, () => ctx.mainWindow)
    return { modelId: payload.modelId, deletedVersions: 0 }
  }))
  ipcMain.handle('model:forget', queueAction(ctx, (_event, payload: { modelId: number; allowPermanentDelete?: boolean }) =>
    ctx.runForget({ modelId: payload.modelId }, payload.allowPermanentDelete)))
  ipcMain.handle('model:forgetVersion', queueAction(ctx, (_event, payload: { modelId: number; versionId: number; allowPermanentDelete?: boolean }) =>
    ctx.runForget({ modelId: payload.modelId, versionId: payload.versionId }, payload.allowPermanentDelete)))
  /** Lift a Forget decision only; deleted files are not restored and nothing is queued. */
  ipcMain.handle('model:unforget', (_event, payload: { modelId: number; versionId?: number }) => {
    const { modelId, versionId } = payload
    const unforgotten = inventory.unforgetSelection(modelId, versionId)
    if (unforgotten) {
      ctx.scheduler.log('info', versionId == null
      ? activityMessage('unforgotModel', { modelId })
      : activityMessage('unforgotVersion', { versionId, modelId }), undefined,
        { source: 'manual', modelId, versionId })
      emitMissingList(() => ctx.mainWindow)
    }
    return { modelId, versionId, unforgotten }
  })

  ipcMain.handle(
    'model:unban',
    (
      _e,
      modelId: number,
      opts?: {
        routingTag?: string
        versionId?: number
        modelName?: string
        modelType?: string
        baseModel?: string
        author?: string
        previewUrl?: string
        tags?: string[]
        sourceDomain?: CivitaiDomain
      }
    ) => {
    // Snapshot stub before delete — used for manual queue (bypass blocked tags).
    if (inventory.isForgotten(modelId)) throw new Error(ipcError('modelForgotten'))
    const banned = inventory.getBannedModels().find((b) => b.modelId === modelId)
    const tagSkip = inventory.getTagSkipReview(modelId)
    inventory.unbanModel(modelId)
    inventory.removeTagSkipReview(modelId)
    inventory.clearBrowseCardCacheForModel(modelId)
    ctx.scheduler.markModelUnbannedInBrowseGallery(modelId)
    inventory.clearLibraryVersionChecked(modelId)
    // Clear renderer session bans before restored Updates offers are broadcast.
    emitExclusionRemoved(() => ctx.mainWindow, { modelId, kinds: ['bannedManual', 'bannedByTag', 'pausedByTag'] })
    sendToRenderer(() => ctx.mainWindow, 'incomplete:list', inventory.getAllIncompleteModels())
    ctx.scheduler.restoreModelUpdatesAfterUnban(modelId, banned ?? tagSkip ?? undefined)
    const result = opts?.routingTag ? tryManualQueueExclusionModel(modelId, {
      versionId: opts?.versionId || banned?.versionId || tagSkip?.versionId,
      modelName: opts?.modelName || banned?.modelName || tagSkip?.modelName,
      modelType: opts?.modelType || banned?.modelType || tagSkip?.modelType,
      baseModel: opts?.baseModel || banned?.baseModel || tagSkip?.baseModel,
      author: opts?.author || banned?.author || tagSkip?.author,
      previewUrl: opts?.previewUrl || banned?.previewUrl || tagSkip?.previewUrl,
      tags: opts?.tags?.length
        ? opts.tags
        : banned?.tags?.length
          ? banned.tags
          : tagSkip?.tags,
      sourceDomain: opts?.sourceDomain ?? banned?.sourceDomain ?? tagSkip?.sourceDomain,
      routingTag: opts?.routingTag
    }) : { queued: false }
    ctx.scheduler.log(
      'info',
      result.queued ? activityMessage('unbannedQueued', { modelId }) : activityMessage('exclusionRemoved', { modelId }),
      undefined,
      { source: 'system', modelId }
    )
    return { modelId, queued: result.queued }
  })

  ipcMain.handle('model:getBanned', () => inventory.getBannedModels())

  /** Exclude one version from auto-download (Browse Ban) — does not ban the whole model. */
  ipcMain.handle(
    'model:excludeVersion',
    queueAction(ctx, async (
      _e,
      payload: {
        modelId: number
        versionId: number
        modelName?: string
        versionName?: string
        baseModel?: string
        author?: string
        previewUrl?: string
        modelType?: string
        tags?: string[]
        sourceDomain?: import('../../shared/types').CivitaiDomain
      }
    ) => {
      const versionId = payload.versionId
      const modelId = payload.modelId
      if (versionId <= 0 || modelId <= 0) {
        throw new Error(ipcError('idsRequired'))
      }
      if (inventory.isForgotten(modelId, versionId)) throw new Error(ipcError('versionForgotten'))
      const owned = inventory.getVersion(versionId)
      if (owned && owned.modelId !== modelId) throw new Error(ipcError('versionOtherModel'))
      const autoUpdateOff = inventory.banVersion({
        versionId,
        modelId,
        modelName: payload.modelName || owned?.modelName || `Model #${modelId}`,
        versionName: payload.versionName || owned?.versionName || `v${versionId}`,
        baseModel: payload.baseModel || owned?.baseModel || '',
        author: payload.author || owned?.author || '',
        previewUrl: payload.previewUrl || owned?.previewPath || undefined,
        existingFolder: owned?.outputFolder || owned?.routingTag || '',
        modelType: payload.modelType || owned?.modelType,
        civitaiTags: payload.tags?.length ? payload.tags : owned?.civitaiTags,
        nsfw: owned?.isNsfw ?? undefined,
        nsfwLevel: owned?.nsfwLevel ?? undefined,
        downloadCount: owned?.downloadCount,
        thumbsUpCount: owned?.thumbsUpCount
      })
      ctx.downloadQueue.purgeVersion(versionId)
      ctx.scheduler.dismissPending(versionId)
      ctx.scheduler.markVersionBannedInBrowseGallery(modelId, versionId, true)
      const incomplete = inventory.getIncompleteModel(modelId)
      if (incomplete && (!incomplete.resolvedVersionId || incomplete.resolvedVersionId === versionId)) {
        if (!incomplete.resolvedVersionId) inventory.updateIncompleteModelResolved(modelId, {
          resolvedVersionId: versionId, resolvedVersionName: payload.versionName
        })
        sendToRenderer(() => ctx.mainWindow, 'incomplete:list', inventory.getAllIncompleteModels())
      }
      emitMissingList(() => ctx.mainWindow)
      ctx.scheduler.log(
      'info',
      activityMessage('excludedVersion', { name: payload.modelName || modelId, version: payload.versionName || versionId }),
      undefined,
        { source: 'system', modelId, versionId }
      )
      announceAutoUpdateOff(autoUpdateOff, 'allVersionsBanned', logAutoUpdateOff, () => ctx.mainWindow)
      return { modelId, versionId }
    })
  )

  /**
   * Allow one version (Browse Unban). Never touches sibling versions unless the whole
   * model was on the old model-level ban list — then lift that ban and keep other known
   * versions excluded so only this card opens.
   */
  ipcMain.handle(
    'model:allowVersion',
    (
      _e,
      payload: {
        modelId: number
        versionId: number
        siblings?: Array<{
          versionId: number
          modelName?: string
          versionName?: string
          baseModel?: string
          author?: string
          previewUrl?: string
          modelType?: string
          tags?: string[]
        }>
      }
    ) => {
      const versionId = payload.versionId
      const modelId = payload.modelId
      if (versionId <= 0 || modelId <= 0) {
        throw new Error(ipcError('idsRequired'))
      }
      if (inventory.isForgotten(modelId, versionId)) throw new Error(ipcError('versionForgotten'))
      const wasModelBanned = inventory.isModelBanned(modelId)
      const excluded = inventory.getBannedVersion(versionId)
      if (excluded && excluded.modelId !== modelId) throw new Error(ipcError('versionOtherModel'))
      inventory.unbanVersion(versionId)

      if (!wasModelBanned) {
        // Version-scoped exclude → allow only this version. Do not forget/ban siblings.
        ctx.scheduler.markVersionBannedInBrowseGallery(modelId, versionId, false)
        emitExclusionRemoved(() => ctx.mainWindow, {
          modelId, versionId, kinds: ['excludedVersion']
        })
        sendToRenderer(() => ctx.mainWindow, 'incomplete:list', inventory.getAllIncompleteModels())
        ctx.scheduler.restoreUnbannedVersion(excluded)
        ctx.scheduler.log('info', activityMessage('allowedVersion', { versionId, modelId }), undefined, {
          source: 'system',
          modelId,
          versionId
        })
        return { modelId, versionId, wasModelBanned: false, siblingExcludedIds: [] as number[] }
      }

      inventory.unbanModel(modelId)
      inventory.removeTagSkipReview(modelId)
      // Keep browse_card_cache — clearing wiped pack sibling cards used by Browse search.

      const siblingMeta = new Map<
        number,
        {
          modelName?: string
          versionName?: string
          baseModel?: string
          author?: string
          previewUrl?: string
          modelType?: string
          tags?: string[]
        }
      >()
      for (const s of payload.siblings ?? []) {
        if (s.versionId > 0 && s.versionId !== versionId) siblingMeta.set(s.versionId, s)
      }
      // Whole-model Ban may have suspended offers that are absent from Browse after
      // restart. Allowing one version must keep these other known versions excluded.
      for (const p of [...inventory.getAllPendingVersions(), ...inventory.getAllSkippedPendingVersions()]) {
        if (p.modelId !== modelId || p.versionId === versionId || siblingMeta.has(p.versionId)) continue
        siblingMeta.set(p.versionId, {
          modelName: p.modelName, versionName: p.versionName, baseModel: p.baseModel,
          author: p.author, previewUrl: p.previewUrl, modelType: p.modelType, tags: p.civitaiTags
        })
      }
      for (const v of inventory.getVersionsForModel(modelId)) {
        if (v.versionId === versionId) continue
        if (!siblingMeta.has(v.versionId)) {
          siblingMeta.set(v.versionId, {
            modelName: v.modelName,
            versionName: v.versionName,
            baseModel: v.baseModel,
            author: v.author,
            previewUrl: v.previewPath,
            modelType: v.modelType,
            tags: v.civitaiTags
          })
        }
      }
      for (const m of ctx.scheduler.getBrowseGalleryModels()) {
        if (m.id !== modelId || m.versionId <= 0 || m.versionId === versionId) continue
        if (!siblingMeta.has(m.versionId)) {
          siblingMeta.set(m.versionId, {
            modelName: m.name,
            versionName: m.versionName,
            baseModel: m.baseModel,
            author: m.creator,
            previewUrl: m.previewUrl,
            modelType: m.type,
            tags: m.tags
          })
        }
      }

      const siblingExcludedIds: number[] = []
      for (const [sibId, meta] of siblingMeta) {
        inventory.banVersion({
          versionId: sibId,
          modelId,
          modelName: meta.modelName || `Model #${modelId}`,
          versionName: meta.versionName || `v${sibId}`,
          baseModel: meta.baseModel || '',
          author: meta.author || '',
          previewUrl: meta.previewUrl,
          existingFolder: '',
          modelType: meta.modelType,
          civitaiTags: meta.tags
        }, { autoUpdateRule: false })
        siblingExcludedIds.push(sibId)
      }
      ctx.scheduler.applyVersionBanFlags(modelId, versionId, siblingExcludedIds)
      emitExclusionRemoved(() => ctx.mainWindow, { modelId, kinds: ['bannedManual'] })
      emitExclusionRemoved(() => ctx.mainWindow, { modelId, versionId, kinds: ['excludedVersion'] })
      sendToRenderer(() => ctx.mainWindow, 'incomplete:list', inventory.getAllIncompleteModels())
      ctx.scheduler.restoreUnbannedVersion(excluded)
      ctx.scheduler.syncBrowseUpdates([], { refreshPending: true })
      ctx.scheduler.log(
        'info',
        activityMessage('unbannedVersionLegacy', { versionId, modelId }),
        undefined,
        { source: 'system', modelId, versionId }
      )
      emitMissingList(() => ctx.mainWindow)
      return { modelId, versionId, wasModelBanned: true, siblingExcludedIds }
    }
  )

  ipcMain.handle('exclusions:get', () => {
    // Skip browse enrich on cold boot — gallery is empty until startSession; enrichment
    // was a wasted walk that stacked with other boot IPC and froze the title bar.
    return inventory.getExclusionReviewItems()
  })

  ipcMain.handle('exclusions:dismissTagSkip', (_e, modelId: number) => {
    inventory.removeTagSkipReview(modelId)
    emitExclusionRemoved(() => ctx.mainWindow, {
      modelId,
      kinds: ['bannedByTag', 'pausedByTag']
    })
    // Soft remove only — do not rebuild/send the full Missing grid on every click.
    return { modelId }
  })

  /** Allow one tag-skipped model: persistent exception + remove review + manual queue. */
  ipcMain.handle(
    'exclusions:allowTagSkip',
    (
      _e,
      modelId: number,
      stub?: {
        versionId?: number
        modelName?: string
        modelType?: string
        baseModel?: string
        author?: string
        previewUrl?: string
        tags?: string[]
        sourceDomain?: CivitaiDomain
        routingTag?: string
      }
    ) => {
    const tagSkip = inventory.getTagSkipReview(modelId)
    inventory.addTagSkipAllow(modelId)
    inventory.removeTagSkipReview(modelId)
    const result = tryManualQueueExclusionModel(modelId, {
      versionId: stub?.versionId ?? tagSkip?.versionId,
      modelName: stub?.modelName ?? tagSkip?.modelName,
      modelType: stub?.modelType ?? tagSkip?.modelType,
      baseModel: stub?.baseModel ?? tagSkip?.baseModel,
      author: stub?.author ?? tagSkip?.author,
      previewUrl: stub?.previewUrl ?? tagSkip?.previewUrl,
      tags: stub?.tags?.length ? stub.tags : tagSkip?.tags,
      sourceDomain: stub?.sourceDomain ?? tagSkip?.sourceDomain,
      routingTag: stub?.routingTag
    })
    if (result.queued) {
      ctx.scheduler.log(
        'info',
        activityMessage('allowedTagSkipQueued', { modelId }),
        undefined,
        { source: 'system', modelId }
      )
    } else {
      ctx.scheduler.log(
        'info',
        activityMessage('allowedTagSkipEa', { modelId }),
        undefined,
        { source: 'system', modelId }
      )
    }
    emitExclusionRemoved(() => ctx.mainWindow, {
      modelId,
      kinds: ['bannedByTag', 'pausedByTag']
    })
    return { modelId, queued: result.queued }
  })

  ipcMain.handle('exclusions:getTagSkipAllowlist', () => ({
    modelIds: inventory.getTagSkipAllowlistIds()
  }))

  ipcMain.handle('exclusions:acknowledgeTagSkip', (_e, modelId: number) => {
    inventory.acknowledgeTagSkipReview(modelId)
    emitExclusionRemoved(() => ctx.mainWindow, {
      modelId,
      kinds: ['bannedByTag', 'pausedByTag']
    })
    return { modelId }
  })

  ipcMain.handle('exclusions:getBanSeen', () => ({
    byModelId: inventory.getMissingBanSeenMap(),
    countByDay: inventory.getMissingBanSeenCountByDay()
  }))

  ipcMain.handle('exclusions:markBanSeen', (_e, payload: { modelIds: number[]; seenDay: string }) => {
    const ids = Array.isArray(payload?.modelIds) ? payload.modelIds : []
    const marked = inventory.markMissingBanSeen(ids, payload?.seenDay ?? '')
    return {
      marked,
      byModelId: inventory.getMissingBanSeenMap(),
      countByDay: inventory.getMissingBanSeenCountByDay()
    }
  })

  ipcMain.handle(
    'exclusions:clearBanSeen',
    (_e, payload?: { day?: string; modelId?: number }) => {
      const modelId = Number(payload?.modelId)
      if (Number.isFinite(modelId) && modelId > 0) {
        inventory.clearMissingBanSeen(modelId)
      } else if (typeof payload?.day === 'string' && payload.day.trim()) {
        inventory.clearMissingBanSeenDay(payload.day)
      }
      return {
        byModelId: inventory.getMissingBanSeenMap(),
        countByDay: inventory.getMissingBanSeenCountByDay()
      }
    }
  )

  ipcMain.handle('exclusions:pruneBanSeen', (_e, payload?: { keepModelIds?: number[] }) => {
    const keep = (Array.isArray(payload?.keepModelIds) ? payload.keepModelIds : []).filter(
      (id) => Number.isFinite(id) && id > 0
    )
    // An empty keep list means the Missing list is not loaded (or failed), not that no mark should stay.
    if (keep.length) {
      // The renderer list can be partial: also keep every model main still lists with a kind Mark seen applies to.
      let listed: number[] | null = null
      try {
        listed = inventory
          .getExclusionReviewItems()
          .filter((item) => BAN_SEEN_KINDS.has(item.kind) && item.modelId > 0)
          .map((item) => item.modelId)
      } catch {
        listed = null
      }
      if (listed) inventory.pruneMissingBanSeen([...new Set([...keep, ...listed])])
    }
    return {
      byModelId: inventory.getMissingBanSeenMap(),
      countByDay: inventory.getMissingBanSeenCountByDay()
    }
  })

  ipcMain.handle(
    'model:setAutoUpdate',
    (
      _e,
      payload: { modelId: number; enabled: boolean; modelName?: string }
    ): { modelId: number; enabled: boolean } => {
      if (payload.enabled && inventory.isModelDownloadBlocked(payload.modelId)) {
        throw new Error('Cannot auto-update a banned model')
      }
      inventory.setModelAutoUpdate(
        payload.modelId,
        payload.enabled,
        payload.modelName ?? ''
      )
      ctx.scheduler.log(
      'info',
      payload.enabled
        ? activityMessage('autoUpdateOnModel', { modelId: payload.modelId, name: payload.modelName ? ` (${payload.modelName})` : '' })
        : activityMessage('autoUpdateOffModel', { modelId: payload.modelId }),
      undefined,
        { modelId: payload.modelId, source: 'download' }
      )
      return { modelId: payload.modelId, enabled: payload.enabled }
    }
  )

  ipcMain.handle('model:getAutoUpdate', () => inventory.getAutoUpdateModels())

  ipcMain.handle('inventory:deleteVersion', queueAction(ctx, (_event, payload: { versionId: number; modelId?: number; ban?: boolean }) => {
    const record = inventory.getVersion(payload.versionId)
    if (!record && payload.modelId == null) throw new Error('Version not found')
    return ctx.runForget({ modelId: record?.modelId ?? payload.modelId!, versionId: payload.versionId })
  }))
}
