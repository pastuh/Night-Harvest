// The deferred IPC handlers of initIpc; module state through ctx.
import { ipcMain } from 'electron'
import { normalizePreviewDisplayUrl } from '../../shared/utils'
import { enrichDeferredDownloads } from '../../shared/early-access'
import * as inventory from '../inventory'
import { enrichDeferredPreviews } from '../preview-enrich'
import { isUsableStoredPreviewUrl } from '../preview-cache-sync'
import { getCrawlStatus } from '../crawl-state'
import { shouldCrawlAutoDownload } from '../settings-store'
import type { IpcContext } from './context'
import { queueAction } from '../queue-action'
import { activityMessage, activityPart } from '../../shared/activity-message'

const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

export function registerDeferredIpc(ctx: IpcContext): void {
  ipcMain.handle('deferred:get', () => {
    inventory.sanitizeDeferredDeadLocalPreviews()
    return inventory.getAllDeferredDownloads()
  })

  ipcMain.handle('deferred:getSeen', () => ({
    byVersionId: inventory.getEaAccessSeenMap()
  }))

  ipcMain.handle(
    'deferred:markSeen',
    (_e, payload: { versionIds: number[]; seenDay: string }) => {
      const marked = inventory.markEaAccessSeen(payload?.versionIds ?? [], payload?.seenDay ?? '')
      return { marked, byVersionId: inventory.getEaAccessSeenMap() }
    }
  )

  ipcMain.handle('deferred:pruneSeen', (_e, payload?: { keepVersionIds?: number[] }) => {
    const keep = Array.isArray(payload?.keepVersionIds) ? payload.keepVersionIds : []
    inventory.pruneEaAccessSeen(keep)
    return { byVersionId: inventory.getEaAccessSeenMap() }
  })

  ipcMain.handle('deferred:enrich', async () => {
    // Opening Early access / startup enrich: unlock anything Civitai already made public. The shared, bounded
    // catch-up (passed dates only, one pass at a time; settles, requeues and refreshes Browse per portion).
    const catchUp = await ctx.scheduler.runEarlyAccessCatchUp('tab')
    const unlocked = catchUp.unlocked
    // Metadata only: Civitai tags for rows without them (no access check, no unlock). The write touches the
    // tags only, so a catch-up pass that confirms a row meanwhile is never undone by this stale snapshot.
    await enrichDeferredDownloads(
      ctx.clientPool.primary(),
      inventory.getAllDeferredDownloads(),
      (item) => {
        inventory.setDeferredCivitaiTags(item.versionId, item.civitaiTags ?? [], item.modelName)
      },
      0,
      undefined,
      { allowUnlock: false }
    )
    const dateReady = ctx.downloadQueue.requeueDeferred()
    if (unlocked.length + dateReady > 0) {
      ctx.scheduler.log(
        'info',
        activityMessage('eaEnrich', {
          count: unlocked.length,
          ready: dateReady ? activityPart('eaEnrichReady', { count: dateReady }) : ''
        }),
        undefined,
        { source: 'system' }
      )
      if (shouldCrawlAutoDownload()) {
        ctx.downloadQueue.start()
        ctx.scheduler.setStatus('downloading')
      }
    }

    // One batched browse-card read for the passes below (not one read per row), and the
    // event loop runs between the passes so IPC and paints are not held up.
    const cards = inventory.getBrowseCardCache(inventory.getAllDeferredDownloads().map((row) => row.versionId))
    inventory.backfillDeferredBaseModelsFromBrowseCache(cards)
    await yieldToEventLoop()
    inventory.backfillDeferredPreviewsFromInventory()
    await yieldToEventLoop()
    inventory.sanitizeDeferredDeadLocalPreviews(cards)
    await yieldToEventLoop()
    inventory.backfillDeferredPreviewsFromBrowseCache(cards)
    await yieldToEventLoop()
    ctx.downloadQueue.reconcileEarlyAccessFromBrowseCache()
    // Prefer cache for baseModel — only fetch a few missing IDs (avoid boot API storm).
    let baseModelFetches = 0
    for (const row of inventory.getAllDeferredDownloads()) {
      if (baseModelFetches >= 12) break
      if ((row.baseModel || '').trim()) continue
      if (row.versionId <= 0) continue
      baseModelFetches++
      try {
        const version = await ctx.clientPool.primary().getModelVersion(row.versionId)
        const bm = version.baseModel?.trim()
        if (!bm) continue
        inventory.upsertDeferredDownload({ ...row, baseModel: bm, bumpAttempt: false })
      } catch {
        /* version may be deleted upstream */
      }
    }

    // Only fill covers that are still blank after cache backfill (don't re-hit Civitai for cached).
    const afterMeta = inventory.getAllDeferredDownloads()
    const needPreview = afterMeta.filter((d) => !isUsableStoredPreviewUrl(d.previewUrl))
    if (needPreview.length) {
      await enrichDeferredPreviews(
        ctx.clientPool,
        needPreview,
        'all',
        (versionId, previewUrl, previewUrls) => {
          const row = inventory.getDeferredDownload(versionId)
          if (!row) return
          const normalized = normalizePreviewDisplayUrl(previewUrl)
          if (!isUsableStoredPreviewUrl(normalized)) return
          inventory.upsertDeferredDownload({
            modelId: row.modelId,
            versionId: row.versionId,
            modelName: row.modelName,
            versionName: row.versionName,
            modelType: row.modelType,
            routingTag: row.routingTag,
            previewUrl: normalized,
            outputFolder: row.outputFolder,
            reason: row.reason,
            failureKind: row.failureKind,
            lastAttemptAt: row.lastAttemptAt,
            earlyAccessEndsAt: row.earlyAccessEndsAt,
            civitaiTags: row.civitaiTags,
            baseModel: row.baseModel,
            bumpAttempt: false
          })
          ctx.downloadQueue.patchItemPreviewUrl(versionId, normalized!)
        }
      )
    }

    return inventory.getAllDeferredDownloads()
  })

  ipcMain.handle('crawl:getStatus', () => getCrawlStatus())

  ipcMain.handle('deferred:retryAll', queueAction(ctx, () => {
    const count = ctx.downloadQueue.requeueDeferred({ manual: true })
    if (count > 0) {
      ctx.scheduler.log('info', activityMessage('requeuedAwaitingStart', { count }))
    }
    return {
      count,
      queue: ctx.downloadQueue.getState(),
      deferred: inventory.getAllDeferredDownloads()
    }
  }))

  ipcMain.handle('deferred:retry', queueAction(ctx, (_e, versionId: number) => {
    const ok = ctx.downloadQueue.requeueDeferredVersion(versionId, { force: true })
    if (ok) ctx.scheduler.log('info', activityMessage('requeuedVersion', { versionId }))
    return { ok, queue: ctx.downloadQueue.getState(), deferred: inventory.getAllDeferredDownloads() }
  }))

  ipcMain.handle('deferred:dismiss', queueAction(ctx, (_e, versionId: number) => {
    ctx.downloadQueue.dismissDeferred(versionId)
    return inventory.getAllDeferredDownloads()
  }))
}
