// The incomplete-missing IPC handlers of initIpc; module state through ctx.
import { ipcMain } from 'electron'
import * as inventory from '../inventory'
import { checkMissingLink, emitMissingList, recheckMissingModels } from '../missing-models'
import { downloadIncompleteModel } from '../incomplete-resolve'
import type { IpcContext } from './context'
import { queueAction } from '../queue-action'
import { activityMessage } from '../../shared/activity-message'

export function registerIncompleteMissingIpc(ctx: IpcContext): void {
  ipcMain.handle('incomplete:get', () => ctx.scheduler.getIncompleteModels())

  ipcMain.handle('incomplete:recheck', async () => {
    const result = await ctx.scheduler.recheckIncompleteModels(true)
    if (result.resolved > 0) {
      ctx.scheduler.log('info', activityMessage('incompleteRecheck', { count: result.resolved }), undefined, { source: 'system' })
    }
    return { ...result, items: ctx.scheduler.getIncompleteModels() }
  })

  ipcMain.handle(
    'incomplete:download',
    queueAction(ctx, async (_e, payload: { modelId: number; downloadUrl?: string }) => {
      const result = await downloadIncompleteModel({
        pool: ctx.clientPool,
        downloadQueue: ctx.downloadQueue,
        getWindow: () => ctx.mainWindow,
        modelId: payload.modelId,
        downloadUrl: payload.downloadUrl
      })
      if (result.status === 'queued') {
        if (result.browseModel) {
          ctx.scheduler.promoteIncompleteQueuedToBrowse(result.browseModel)
        }
        ctx.scheduler.log(
        'info',
        activityMessage('incompleteQueued', { modelId: result.modelId, versionId: result.versionId ?? 0 }),
        undefined,
          { source: 'system', modelId: result.modelId, versionId: result.versionId }
        )
      }
      return { ...result, queue: ctx.downloadQueue.getState(), items: ctx.scheduler.getIncompleteModels() }
    })
  )

  ipcMain.handle('incomplete:dismiss', (_e, modelId: number) => {
    inventory.removeIncompleteModel(modelId)
    ctx.scheduler.notifyIncompleteList()
    return ctx.scheduler.getIncompleteModels()
  })

  ipcMain.handle('missing:get', () => inventory.getAllMissingModels())

  ipcMain.handle('missing:getOne', (_e, modelId: number) => inventory.getMissingModel(modelId))

  ipcMain.handle('missing:recheck', async (_e, opts?: { onlySuspect?: boolean }) => {
    const result = await recheckMissingModels(ctx.clientPool, () => ctx.mainWindow, opts)
    if (result.recovered > 0 || result.confirmed > 0 || result.throttled) {
      ctx.scheduler.log(
        'info',
        activityMessage(result.throttled ? 'missingRecheckStopped' : 'missingRecheck', {
          checked: result.checked,
          recovered: result.recovered,
          confirmed: result.confirmed
        }),
        undefined,
        { source: 'system' }
      )
    }
    return result
  })

  ipcMain.handle('missing:dismiss', (_e, modelId: number) => {
    inventory.removeMissingModel(modelId)
    emitMissingList(() => ctx.mainWindow)
    return inventory.getAllMissingModels()
  })

  ipcMain.handle('missing:acknowledge', (_e, modelId: number) => {
    inventory.acknowledgeMissingModel(modelId)
    emitMissingList(() => ctx.mainWindow)
    return inventory.getAllMissingModels()
  })

  ipcMain.handle('missing:acknowledgeUnacked', () => {
    const acknowledged = inventory.acknowledgeAllUnackedMissingModels()
    emitMissingList(() => ctx.mainWindow)
    return { acknowledged, items: inventory.getAllMissingModels() }
  })

  ipcMain.handle('missing:checkLink', (_e, modelId: number) =>
    checkMissingLink(ctx.clientPool, () => ctx.mainWindow, modelId))
}
