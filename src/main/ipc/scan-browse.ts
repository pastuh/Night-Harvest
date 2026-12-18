// The scan-browse IPC handlers of initIpc; module state through ctx.
import { ipcMain } from 'electron'
import * as inventory from '../inventory'
import { lookupBrowseModelByNumericId, lookupBrowseModelPackByNumericId, searchBrowseModelsByText } from '../browse-models'
import { normalizeBrowseIdKind } from '../../shared/browse-id-query'
import type { IpcContext } from './context'

export function registerScanBrowseIpc(ctx: IpcContext): void {
  ipcMain.handle('scan:run', () => ctx.scheduler.runScan({ manual: true }))
  ipcMain.handle('scan:libraryVersions', () => ctx.scheduler.runLibraryVersionScan({ force: true }))
  ipcMain.handle('scan:status', () => ctx.scheduler.getStatus())
  ipcMain.handle('scan:scheduleInfo', () => ctx.scheduler.getScheduleInfo())
  ipcMain.handle('activity:get', () => ctx.scheduler.getActivity())
  ipcMain.handle('pending:get', () => ctx.scheduler.getPendingVersions())

  ipcMain.handle('pending:syncBrowse', (_e, models: unknown) => {
    if (!Array.isArray(models)) return { offered: 0 }
    const clean = models
      .filter(
        (m): m is Record<string, unknown> =>
          !!m && typeof m === 'object' && Number((m as Record<string, unknown>).id) > 0
      )
      .slice(0, 200)
      .map((m) => ({
        id: Number(m.id),
        versionId: Number(m.versionId),
        name: String(m.name ?? ''),
        versionName: typeof m.versionName === 'string' ? m.versionName : undefined,
        type: typeof m.type === 'string' ? m.type : 'LORA',
        baseModel: typeof m.baseModel === 'string' ? m.baseModel : '',
        creator: typeof m.creator === 'string' ? m.creator : undefined,
        previewUrl: typeof m.previewUrl === 'string' ? m.previewUrl : undefined,
        tags: Array.isArray(m.tags)
          ? (m.tags as unknown[]).filter((t): t is string => typeof t === 'string')
          : [],
        nsfw: typeof m.nsfw === 'boolean' ? (m.nsfw as boolean) : undefined,
        nsfwLevel: typeof m.nsfwLevel === 'number' ? (m.nsfwLevel as number) : undefined,
        isEarlyAccess: m.isEarlyAccess === true,
        earlyAccessEndsAt: typeof m.earlyAccessEndsAt === 'string' ? m.earlyAccessEndsAt : undefined,
        downloadCount: typeof m.downloadCount === 'number' ? (m.downloadCount as number) : undefined,
        thumbsUpCount:
          typeof m.thumbsUpCount === 'number' ? (m.thumbsUpCount as number) : undefined,
        modelDescription:
          typeof m.modelDescription === 'string' ? (m.modelDescription as string) : undefined,
        versionDescription:
          typeof m.versionDescription === 'string' ? (m.versionDescription as string) : undefined,
        inInventory: false,
        isBanned: false
      }))
    return { offered: ctx.scheduler.syncBrowseUpdates(clean) }
  })

  ipcMain.handle('browse:getGallery', () => ctx.scheduler.getBrowseGallerySnapshot())

  ipcMain.handle('browse:getCardCache', (_e, versionIds: number[]) => {
    const map = inventory.getBrowseCardCache(
      Array.isArray(versionIds) ? versionIds.filter((id) => id > 0) : []
    )
    return Object.fromEntries(map) as Record<number, import('../../shared/types').WatchRuleTestModel>
  })

  ipcMain.handle('browse:lookupId', async (_e, rawId: number | string, rawKind?: unknown) => {
    const numericId = typeof rawId === 'number' ? rawId : Number(String(rawId).trim())
    if (!Number.isFinite(numericId) || numericId <= 0) return null
    // `m:` / link = model id only, `v:` = version id only, a bare number = both (model first).
    const kind = normalizeBrowseIdKind(rawKind)
    return lookupBrowseModelByNumericId(ctx.clientPool, numericId, kind)
  })

  ipcMain.handle('browse:lookupPack', async (_e, rawId: number | string) => {
    const numericId = typeof rawId === 'number' ? rawId : Number(String(rawId).trim())
    if (!Number.isFinite(numericId) || numericId <= 0) return []
    // The pack hydration ignores failures (the lookup itself passes Civitai errors on).
    return lookupBrowseModelPackByNumericId(ctx.clientPool, numericId).catch(() => [])
  })

  /** Browse text search — always returns full version packs (not hide-filter gated). */
  ipcMain.handle('browse:searchText', async (_e, rawQuery: string) => {
    const query = String(rawQuery ?? '').trim()
    if (!query || /^\d+$/.test(query)) return [] as import('../../shared/types').WatchRuleTestModel[]
    return searchBrowseModelsByText(ctx.clientPool, query)
  })
}
