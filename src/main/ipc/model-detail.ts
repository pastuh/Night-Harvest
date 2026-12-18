// The model-detail IPC handlers of initIpc; module state through ctx.
import { ipcMain } from 'electron'
import type { CivitaiDomain } from '../../shared/types'
import { fetchCivitaiModelDetail } from '../model-detail'
import { resolveModelBanScope } from '../ban-scope'
import { acceptedSwarmPath } from '../swarm-path-policy'
import type { IpcContext } from './context'

export function registerModelDetailIpc(ctx: IpcContext): void {
  ipcMain.handle('model:getBanScope', (_event, request: import('../../shared/ban-scope').BanScopeRequest) =>
    resolveModelBanScope(ctx.clientPool, request))

  ipcMain.handle(
    'model:getDetail',
    async (
      _e,
      payload: {
        modelId: number
        versionId: number
        domain?: CivitaiDomain
        swarmPath?: string
        modelName?: string
        previewUrl?: string
        author?: string
        baseModel?: string
        modelType?: string
        localOnly?: boolean
      }
    ) => {
      const domain = payload.domain ?? ctx.clientPool.primary().getDomain()
      return fetchCivitaiModelDetail(
        ctx.clientPool,
        payload.modelId,
        payload.versionId,
        domain,
        acceptedSwarmPath(payload.swarmPath),
        () => ctx.mainWindow,
        {
          modelName: payload.modelName,
          previewUrl: payload.previewUrl,
          author: payload.author,
          baseModel: payload.baseModel,
          modelType: payload.modelType
        },
        { localOnly: payload.localOnly === true }
      )
    }
  )
}
