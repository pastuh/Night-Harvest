// The downloads IPC handlers of initIpc; module state through ctx.
import { ipcMain } from 'electron'
import type {
  AccessAttemptResult,
  DownloadRequest
} from '../../shared/types'
import { getDefaultFolderForType } from '../../shared/utils'
import { queueItemBlockedByPolicyTags } from '../../shared/tag-routing'
import { parseAccessAttempt } from '../access-attempt'
import * as inventory from '../inventory'
import {
  getSettings,
  getTagPolicyOptions,
  shouldCrawlAutoDownload,
  shouldAutoQueue,
  toPublicSettings,
  outputFoldersConfigured
} from '../settings-store'
import { probeConfiguredOutputFolders } from '../output-paths'
import type { IpcContext } from './context'
import { queueAction } from '../queue-action'
import { activityMessage, activityPart } from '../../shared/activity-message'
import { ipcError } from '../../shared/ipc-errors'

export function registerDownloadsIpc(ctx: IpcContext): void {
  ipcMain.handle('download:enqueue', queueAction(ctx, (_e, request: DownloadRequest, meta?: {
    modelName?: string
    previewUrl?: string
    routingTag?: string
    modelType?: string
    author?: string
    civitaiTags?: string[]
    fileSizeBytes?: number
    nsfw?: boolean
    nsfwLevel?: number
    manual?: boolean
    startNow?: boolean
  }) => {
    const settings = getSettings()
    const folder = getDefaultFolderForType(
      settings.loraOutputFolder,
      settings.checkpointOutputFolder,
      meta?.modelType ?? 'LORA'
    )
    if (!folder) {
      throw new Error(ipcError('outputFolderForType'))
    }
    if (
      meta?.manual !== true &&
      !inventory.isTagSkipAllowed(request.modelId) &&
      queueItemBlockedByPolicyTags(
        {
          civitaiTags: meta?.civitaiTags,
          routingTag: request.routingTag ?? meta?.routingTag
        },
        settings.hiddenTags,
        settings.bannedTags,
        getTagPolicyOptions()
      )
    ) {
      return ''
    }
    const id = ctx.downloadQueue.enqueue(request, meta)
    if (id && meta?.manual === true) {
      if (meta.startNow) {
        ctx.downloadQueue.runNow(id)
        ctx.scheduler.setStatus('downloading')
      } else if (shouldCrawlAutoDownload()) {
        ctx.downloadQueue.start()
        ctx.scheduler.setStatus('downloading')
      }
    }
    return id
  }))

  // One user click asks Civitai for this version past the metadata early-access gate.
  ipcMain.handle('download:accessAttempt', queueAction(ctx, (_e, ...args: unknown[]): AccessAttemptResult => {
    const request = parseAccessAttempt(args)
    if (!request) return { status: 'rejected', reason: 'invalid' }
    const result = ctx.downloadQueue.attemptAccess(request)
    if (result.status === 'started' || result.status === 'queued') ctx.scheduler.setStatus('downloading')
    return result
  }))

  ipcMain.handle('download:getQueue', () => {
    ctx.downloadQueue.syncWithInventory()
    return ctx.downloadQueue.getState()
  })

  ipcMain.handle('download:reconcile', () => {
    // Only sync queue ↔ inventory. Do NOT refill the browse pipeline here —
    // refreshInventory runs on many queue events and refill caused oscillate
    // (enqueue → fail/remove → refill → …). Pipeline fill stays on crawl/start/tags.
    ctx.downloadQueue.syncWithInventory()
    return ctx.downloadQueue.getState()
  })

  ipcMain.handle('download:start', queueAction(ctx, async () => {
    if (!outputFoldersConfigured()) {
      throw new Error(ipcError('outputFoldersRequired'))
    }
    const reach = await probeConfiguredOutputFolders()
    if (!reach.ok) {
      ctx.notifyOutputStorageUnavailable(reach.message)
      throw new Error(reach.message)
    }
    if (shouldCrawlAutoDownload() && shouldAutoQueue()) {
      const allowOutsideNightMode = !getSettings().nightMode
      // Fill the Harvest rows only (the per-page reconcile and idle passes still offer / review the rest).
      ctx.scheduler.fillBrowseDownloadPipeline('system', allowOutsideNightMode, true)
    }
    const queued = ctx.downloadQueue.getItems().filter((i) => i.status === 'queued')
    if (!queued.length) {
      return ctx.downloadQueue.getState()
    }
    const names = queued
      .slice(0, 3)
      .map((i) => i.modelName)
      .join(', ')
    const more = queued.length > 3 ? activityPart('startingDownloadsMore', { count: queued.length - 3 }) : ''
    ctx.scheduler.log('info', activityMessage('startingDownloads', { count: queued.length, names, more }))
    ctx.downloadQueue.start()
    ctx.scheduler.setStatus('downloading')
    return ctx.downloadQueue.getState()
  }))

  ipcMain.handle('download:cancel', queueAction(ctx, (_e, versionId: number) => {
    ctx.downloadQueue.cancel(versionId)
  }))

  ipcMain.handle('download:dismiss', queueAction(ctx, (_e, queueId: string) => {
    ctx.downloadQueue.dismissQueueItem(queueId)
    return ctx.downloadQueue.getState()
  }))

  ipcMain.handle('download:retryFailed', queueAction(ctx, (_e, queueId: string) => {
    ctx.downloadQueue.retryFailed(queueId)
    return ctx.downloadQueue.getState()
  }))

  ipcMain.handle('download:runNow', queueAction(ctx, (_e, queueId: string) => {
    if (ctx.downloadQueue.runNow(queueId)) {
      ctx.scheduler.setStatus('downloading')
    }
    return ctx.downloadQueue.getState()
  }))

  ipcMain.handle('download:priority', queueAction(ctx, (_e, queueId: string) => {
    ctx.downloadQueue.prioritizeQueueItem(queueId)
    return ctx.downloadQueue.getState()
  }))

  // The banner's `Try now` ends the queue-wide wait after a 429 (one click; takes no arguments).
  ipcMain.handle('download:clearRateLimit', queueAction(ctx, () => ctx.downloadQueue.clearRateLimit()))

  ipcMain.handle(
    'download:setRouting',
    queueAction(ctx, (_e, payload: { versionId: number; routingTag: string }) => {
      const tag = payload.routingTag?.trim() ?? ''
      if (!payload.versionId || !tag) return ctx.downloadQueue.getState()
      ctx.downloadQueue.updateRoutingForVersion(payload.versionId, tag)
      return ctx.downloadQueue.getState()
    })
  )

  ipcMain.handle('download:clearQueue', queueAction(ctx, () => {
    const removed = ctx.downloadQueue.clearAll()
    ctx.scheduler.log('info', removed > 0 ? activityMessage('queueClearedCount', { count: removed }) : activityMessage('queueCleared'))
    return {
      queue: ctx.downloadQueue.getState(),
      settings: toPublicSettings(getSettings())
    }
  }))
}
