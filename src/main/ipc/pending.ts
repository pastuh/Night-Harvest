// The pending IPC handlers of initIpc; module state through ctx.
import { ipcMain } from 'electron'
import * as inventory from '../inventory'
import { shouldCrawlAutoDownload } from '../settings-store'
import type { IpcContext } from './context'
import { queueAction } from '../queue-action'
import { activityMessage } from '../../shared/activity-message'

export function registerPendingIpc(ctx: IpcContext): void {
  function enqueuePendingVersion(payload: {
    modelId: number
    versionId: number
    routingTag?: string
  }): { id: string | null; modelName: string; versionName: string } {
    const pending =
      inventory.getAllPendingVersions().find((p) => p.versionId === payload.versionId) ??
      inventory.getAllSkippedPendingVersions().find((p) => p.versionId === payload.versionId)
    const existing = inventory.getVersionsForModel(payload.modelId)[0]
    const modelName = pending?.modelName ?? existing?.modelName ?? `Model #${payload.modelId}`
    const versionName = pending?.versionName ?? existing?.versionName ?? 'new version'
    if (inventory.hasVersion(payload.versionId) || ctx.downloadQueue.hasActiveItem(payload.versionId)) {
      return { id: null, modelName, versionName }
    }
    const id = ctx.downloadQueue.enqueue(
      {
        modelId: payload.modelId,
        versionId: payload.versionId,
        routingTag: payload.routingTag ?? existing?.routingTag
      },
      {
        modelName,
        versionName,
        previewUrl: pending?.previewUrl,
        routingTag: payload.routingTag ?? existing?.routingTag,
        modelType: pending?.modelType || existing?.modelType || 'LORA',
        baseModel: pending?.baseModel ?? existing?.baseModel,
        author: pending?.author ?? existing?.author,
        civitaiTags: pending?.civitaiTags ?? existing?.civitaiTags,
        nsfw: pending?.nsfw ?? existing?.isNsfw,
        nsfwLevel: pending?.nsfwLevel ?? existing?.nsfwLevel,
        // Stay in Updates until downloaded; strip starts only when Pause is off / Auto on.
        manual: true
      }
    )
    // Keep the Updates card — user should see queue border until the file lands.
    inventory.removeSkippedPendingVersion(payload.versionId)
    return { id, modelName, versionName }
  }

  ipcMain.handle(
    'pending:approve',
    queueAction(ctx, async (_e, payload: { modelId: number; versionId: number; routingTag?: string }) => {
      const { id, modelName, versionName } = enqueuePendingVersion(payload)
      if (id && shouldCrawlAutoDownload()) {
        ctx.downloadQueue.start()
        ctx.scheduler.setStatus('downloading')
      }
      ctx.scheduler.log(
      'info',
      activityMessage(id ? 'queuedNewVersionPending' : 'couldNotQueueVersion', { name: modelName, version: versionName }),
      undefined,
        { modelId: payload.modelId, versionId: payload.versionId }
      )
      return {
        status: id ? ('queued' as const) : ('skipped' as const),
        modelId: payload.modelId,
        versionId: payload.versionId
      }
    })
  )

  /** Enable Always update for a model and queue every active Updates offer for that modelId. */
  ipcMain.handle(
    'pending:enableAutoUpdate',
    queueAction(ctx, async (
      _e,
      payload: { modelId: number; modelName?: string }
    ): Promise<{ modelId: number; enabled: true; queued: number; versionIds: number[] }> => {
      const modelId = payload.modelId
      if (modelId <= 0) {
        throw new Error('Invalid model id')
      }
      if (inventory.isModelDownloadBlocked(modelId)) {
        throw new Error('Cannot auto-update a banned model')
      }
      const modelName =
        payload.modelName?.trim() ||
        inventory.getVersionsForModel(modelId)[0]?.modelName ||
        `Model #${modelId}`
      inventory.setModelAutoUpdate(modelId, true, modelName)
      const versionIds: number[] = []
      for (const pending of inventory.getAllPendingVersions()) {
        if (pending.modelId !== modelId) continue
        if (pending.forgotten) continue
        const { id } = enqueuePendingVersion({
          modelId,
          versionId: pending.versionId
        })
        if (id) versionIds.push(pending.versionId)
      }
      if (versionIds.length && shouldCrawlAutoDownload()) {
        ctx.downloadQueue.start()
        ctx.scheduler.setStatus('downloading')
      }
      ctx.scheduler.log(
      'info',
      versionIds.length
        ? activityMessage('autoUpdateOnQueued', { name: modelName, count: versionIds.length })
        : activityMessage('autoUpdateOn', { name: modelName }),
      undefined,
        { modelId, source: 'download' }
      )
      return { modelId, enabled: true, queued: versionIds.length, versionIds }
    })
  )

  ipcMain.handle('pending:ignore', queueAction(ctx, (_e, modelId: number) => {
    void ctx.scheduler.banModel(modelId)
  }))

  ipcMain.handle('pending:dismiss', (_e, versionId: number) => {
    ctx.scheduler.dismissPending(versionId)
  })

  ipcMain.handle('pending:skip', (_e, versionId: number) => {
    ctx.scheduler.skipPending(versionId)
  })

  ipcMain.handle('pending:unskip', (_e, versionId: number) => {
    ctx.scheduler.unskipPending(versionId)
  })

  ipcMain.handle('pending:forgetVersion', queueAction(ctx, (_event, versionId: number) => {
    const row = [...inventory.getAllPendingVersions(), ...inventory.getAllSkippedPendingVersions(), ...inventory.getAllBannedVersions()]
      .find(item => item.versionId === versionId)
    if (!row) throw new Error('Version not found')
    return ctx.runForget({ modelId: row.modelId, versionId })
  }))

  ipcMain.handle('pending:getSeen', () => ({
    byVersionId: inventory.getPendingSeenMap()
  }))

  ipcMain.handle(
    'pending:markSeen',
    (_e, payload: { versionIds: number[]; seenDay: string }) => {
      const marked = inventory.markPendingSeen(payload.versionIds ?? [], payload.seenDay ?? '')
      return { marked, byVersionId: inventory.getPendingSeenMap() }
    }
  )

  ipcMain.handle('pending:clearSeen', (_e, payload?: { versionId?: number }) => {
    if (payload?.versionId && payload.versionId > 0) {
      inventory.clearPendingSeen(payload.versionId)
    }
    return { byVersionId: inventory.getPendingSeenMap() }
  })
}
