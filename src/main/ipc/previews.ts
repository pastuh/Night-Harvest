// The previews IPC handlers of initIpc; module state through ctx.
import { ipcMain } from 'electron'
import type { ContentFilter } from '../../shared/types'
import * as inventory from '../inventory'
import { resolvePreviewsBatch, resolveVideoPreviewsBatch } from '../preview-enrich'
import { countVideoPreviewSyncCandidates, syncAllVideoPreviews } from '../preview-video-sync'
import { sendToRenderer } from '../window-notify'
import type { IpcContext } from './context'

export function registerPreviewsIpc(ctx: IpcContext): void {
  ipcMain.handle('civitai:getEnums', async () => {
    try {
      return await ctx.clientPool.primary().getEnums()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.warn(`[ipc] civitai:getEnums failed — returning empty enums: ${msg}`)
      return { ModelType: [], BaseModel: [] }
    }
  })

  ipcMain.handle(
    'preview:resolveBatch',
    async (
      _e,
      items: import('../../shared/types').PreviewResolveRequest[],
      contentFilter: ContentFilter = 'all'
    ) => {
      const results = await resolvePreviewsBatch(ctx.clientPool, items, contentFilter)
      ctx.persistResolvedImagePreviews(items, results)
      ctx.persistResolvedVideoPreviews(items, results)
      return results
    }
  )

  ipcMain.handle(
    'preview:resolveVideoBatch',
    async (
      _e,
      items: import('../../shared/types').PreviewResolveRequest[],
      contentFilter: ContentFilter = 'all'
    ) => {
      const results = await resolveVideoPreviewsBatch(ctx.clientPool, items, contentFilter)
      ctx.persistResolvedVideoPreviews(items, results)
      return results
    }
  )

  ipcMain.handle('preview:getVideoPreview', (_e, versionIds: number[]) => {
    const map = inventory.getVersionVideoPreviewMap(
      Array.isArray(versionIds) ? versionIds.filter((id) => id > 0) : []
    )
    return Object.fromEntries(map) as Record<number, import('../../shared/types').VersionVideoPreviewMeta>
  })

  ipcMain.handle(
    'preview:markVideoAbsent',
    (_e, payload: { versionId: number; modelId: number }) => {
      if (payload?.versionId > 0 && payload?.modelId > 0) {
        inventory.markVersionVideoAbsent(payload.versionId, payload.modelId)
      }
    }
  )

  ipcMain.handle('preview:getVideoSyncPending', () => countVideoPreviewSyncCandidates())

  ipcMain.handle('preview:syncVideoAll', async () => {
    const reply = await ctx.maintenanceJobs.run('videoSync', (job) =>
      syncAllVideoPreviews(ctx.clientPool, (p) => {
        sendToRenderer(() => ctx.mainWindow, 'preview:videoSyncProgress', p)
        job.progress(p)
      }, job.signal)
    )
    if (reply.started && reply.last.result) sendToRenderer(() => ctx.mainWindow, 'preview:videoSyncComplete', reply.last.result)
    return reply
  })
}
