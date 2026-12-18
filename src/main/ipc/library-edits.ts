// The library-edits IPC handlers of initIpc; module state through ctx.
import { ipcMain } from 'electron'
import type { InventoryRecord } from '../../shared/types'
import { tagFoldersMessage, type TagFoldersReconcileProgress } from '../../shared/tag-folders-message'
import { buildModelSlug, parseModelId } from '../../shared/utils'
import {
  findRuleForTag,
  parseTagRuleNames,
  pickBestMatchingFolderTag,
  shouldSkipTagBulkMove
} from '../../shared/tag-routing'
import { modelHasExactTag } from '../../shared/tag-fuzzy'
import { ipcError } from '../../shared/ipc-errors'
import * as inventory from '../inventory'
import { setLibraryPreviewFromUrl } from '../library-preview'
import { moveRecordToTagFolder, reconcileLibraryTagFolders } from '../model-move'
import { sendToRenderer } from '../window-notify'
import {
  getSettings,
  getTagRules
} from '../settings-store'
import type { IpcContext } from './context'

export function registerLibraryEditsIpc(ctx: IpcContext): void {
  const sendTagFoldersProgress = (payload: TagFoldersReconcileProgress) =>
    sendToRenderer(() => ctx.mainWindow, 'tagFolders:reconcileProgress', payload)

  ipcMain.handle(
    'inventory:patchNsfw',
    (_e, payload: { versionId: number; isNsfw?: boolean | null; nsfwLevel?: number | null }) => {
      const patch: { isNsfw?: boolean | null; nsfwLevel?: number | null } = {}
      if ('isNsfw' in payload) patch.isNsfw = payload.isNsfw
      if ('nsfwLevel' in payload) patch.nsfwLevel = payload.nsfwLevel
      inventory.patchVersionFileMeta(payload.versionId, patch)
    }
  )

  ipcMain.handle(
    'inventory:getPreferredPreviewUrl',
    (_e, versionId: number) => inventory.getPreferredPreviewUrl(versionId)
  )

  ipcMain.handle(
    'inventory:setPreviewFromUrl',
    async (_e, payload: { versionId: number; imageUrl: string; modelId?: number }) => {
      const versionId = payload.versionId
      const imageUrl = (payload.imageUrl ?? '').trim()
      if (versionId <= 0 || !imageUrl) {
        throw new Error(ipcError('previewArgsRequired'))
      }
      if (inventory.hasVersion(versionId)) {
        const record = await setLibraryPreviewFromUrl(versionId, imageUrl)
        return { savedToLibrary: true as const, record }
      }
      const modelId = payload.modelId ?? 0
      if (modelId > 0) {
        inventory.setVersionPreferredPreview(versionId, modelId, imageUrl)
        ctx.scheduler?.patchBrowseModelPreview(modelId, versionId, imageUrl)
        sendToRenderer(() => ctx.mainWindow, 'browse:previewPref', {
          modelId,
          versionId,
          previewUrl: imageUrl
        })
      } else {
        inventory.updatePendingPreviewUrl(versionId, imageUrl)
      }
      ctx.downloadQueue.patchItemPreviewUrl(versionId, imageUrl)
      return { savedToLibrary: false as const }
    }
  )

  ipcMain.handle(
    'inventory:assignTag',
    async (
      _e,
      payload: { versionIds: number[]; tagName: string; lockRouting?: boolean }
    ) => {
      const versionIds = payload.versionIds.filter((id) => id > 0)
      const total = versionIds.length
      const moved: InventoryRecord[] = []
      const tagRules = getTagRules()
      const lockRouting = payload.lockRouting !== false
      for (let i = 0; i < versionIds.length; i++) {
        const versionId = versionIds[i]
        const record = inventory.getVersion(versionId)
        sendTagFoldersProgress({
          phase: 'moving',
          current: i,
          total,
          moved: moved.length,
          ...(total > 0
            ? record?.modelName
              ? tagFoldersMessage('movingModel', { current: i + 1, total, name: record.modelName })
              : tagFoldersMessage('movingCount', { current: i + 1, total })
            : tagFoldersMessage('moving'))
        })
        if (record) {
          try {
            moved.push(
              await moveRecordToTagFolder(record, payload.tagName, tagRules, {
                lockRouting
              })
            )
          } catch {
            /* skip failed rename */
          }
        }
        ctx.downloadQueue.updateRoutingForVersion(versionId, payload.tagName)
        await new Promise<void>((r) => setTimeout(r, 0))
      }
      sendTagFoldersProgress({
        phase: 'done',
        current: total,
        total,
        moved: moved.length,
        ...tagFoldersMessage('doneMoved', { moved: moved.length })
      })
      return moved
    }
  )

  let tagFolderAssignByCivitaiJob: Promise<{
    moved: number
    skipped: number
    queueUpdated: number
    versionIds: number[]
  }> | null = null

  ipcMain.handle(
    'inventory:assignByCivitaiTag',
    async (_e, payload: { civitaiTag: string; routingTag: string }) => {
      const routingTag = payload.routingTag.trim()
      const civitaiTag = payload.civitaiTag.trim()
      if (!routingTag || !civitaiTag) {
        return { moved: 0, skipped: 0, queueUpdated: 0, versionIds: [] as number[] }
      }
      if (tagFolderAssignByCivitaiJob) {
        return tagFolderAssignByCivitaiJob
      }

      tagFolderAssignByCivitaiJob = (async () => {
        const settings = getSettings()
        const tagRules = getTagRules()
        const candidates = inventory
          .getAllVersions()
          .filter((r) => modelHasExactTag(r.civitaiTags, civitaiTag))

        let skipped = 0
        const movedRecords: InventoryRecord[] = []
        const versionIds: number[] = []
        const total = candidates.length

        for (let i = 0; i < candidates.length; i++) {
          const record = candidates[i]
          sendTagFoldersProgress({
            phase: 'moving',
            current: i,
            total,
            moved: movedRecords.length,
            ...(total > 0
              ? record.modelName
                ? tagFoldersMessage('movingModel', { current: i + 1, total, name: record.modelName })
                : tagFoldersMessage('movingCount', { current: i + 1, total })
              : tagFoldersMessage('moving'))
          })
          if (
            shouldSkipTagBulkMove(
              record,
              tagRules,
              settings.loraOutputFolder,
              settings.checkpointOutputFolder
            )
          ) {
            skipped++
            await new Promise<void>((r) => setTimeout(r, 0))
            continue
          }
          const winner =
            pickBestMatchingFolderTag(record.civitaiTags ?? [], tagRules) || routingTag
          if (!findRuleForTag(winner, tagRules)) {
            skipped++
            await new Promise<void>((r) => setTimeout(r, 0))
            continue
          }
          try {
            const updated = await moveRecordToTagFolder(record, winner, tagRules, {
              lockRouting: false
            })
            movedRecords.push(updated)
            versionIds.push(record.versionId)
          } catch {
            skipped++
          }
          await new Promise<void>((r) => setTimeout(r, 0))
        }

        const queueUpdated = ctx.downloadQueue.reassignRoutingByCivitaiTag(civitaiTag, routingTag)
        const payloadOut = {
          moved: movedRecords.length,
          skipped,
          queueUpdated,
          versionIds
        }
        sendTagFoldersProgress({
          phase: 'done',
          current: movedRecords.length + skipped,
          total: movedRecords.length + skipped,
          moved: movedRecords.length,
          ...tagFoldersMessage('doneMovedSkipped', { moved: movedRecords.length, skipped })
        })
        return payloadOut
      })()

      try {
        return await tagFolderAssignByCivitaiJob
      } finally {
        tagFolderAssignByCivitaiJob = null
      }
    }
  )

  let tagFolderReconcileChain: Promise<{
    moved: number
    skipped: number
    queueUpdated: number
    versionIds: number[]
  }> | null = null
  let tagFolderReconcileNeedsRerun = false
  /** null = unset; 'full' = whole library; Set = scoped civitai tags */
  let tagFolderReconcileScope: 'full' | Set<string> | null = null

  const addTagFolderReconcileScope = (onlyCivitaiTags?: string[]) => {
    const tags = (onlyCivitaiTags ?? []).map((t) => t.trim()).filter(Boolean)
    if (!tags.length) {
      tagFolderReconcileScope = 'full'
      return
    }
    if (tagFolderReconcileScope === 'full') return
    if (!tagFolderReconcileScope) tagFolderReconcileScope = new Set()
    for (const tag of tags) tagFolderReconcileScope.add(tag)
  }

  ipcMain.handle(
    'inventory:reconcileTagFolders',
    async (
      _e,
      opts?: { onlyCivitaiTags?: string[] }
    ): Promise<{
      moved: number
      skipped: number
      queueUpdated: number
      versionIds: number[]
    }> => {
      addTagFolderReconcileScope(opts?.onlyCivitaiTags)
      tagFolderReconcileNeedsRerun = true

      if (!tagFolderReconcileChain) {
        tagFolderReconcileChain = (async () => {
          let last = {
            moved: 0,
            skipped: 0,
            queueUpdated: 0,
            versionIds: [] as number[]
          }
          try {
            while (tagFolderReconcileNeedsRerun) {
              tagFolderReconcileNeedsRerun = false
              const scopeSnap = tagFolderReconcileScope
              tagFolderReconcileScope = null
              const onlyCivitaiTags =
                !scopeSnap || scopeSnap === 'full' ? undefined : [...scopeSnap]

              const tagRules = getTagRules()
              const result = await reconcileLibraryTagFolders(
                tagRules,
                (p) => {
                  sendTagFoldersProgress({
                    phase: p.current >= p.total && p.total > 0 ? 'done' : 'moving',
                    current: p.current,
                    total: p.total,
                    moved: p.moved,
                    ...(p.total > 0
                      ? p.modelName
                        ? tagFoldersMessage('movingModel', { current: p.current, total: p.total, name: p.modelName })
                        : tagFoldersMessage('movingCount', { current: p.current, total: p.total })
                      : tagFoldersMessage('moving'))
                  })
                },
                onlyCivitaiTags?.length ? { onlyCivitaiTags } : undefined
              )
              let queueUpdated = 0
              const seen = new Set<string>()
              const queueTags = onlyCivitaiTags?.length
                ? onlyCivitaiTags
                : tagRules.flatMap((rule) => parseTagRuleNames(rule.tagName))
              for (const name of queueTags) {
                const key = name.toLowerCase()
                if (seen.has(key)) continue
                seen.add(key)
                queueUpdated += ctx.downloadQueue.reassignRoutingByCivitaiTag(name, name)
              }
              // Priority edits can change winners for models that still carry a stale routingTag.
              queueUpdated += ctx.downloadQueue.reassignAllRoutingByPriority()
              last = { ...result, queueUpdated }
              sendTagFoldersProgress({
                phase: 'done',
                current: result.moved + result.skipped,
                total: result.moved + result.skipped,
                moved: result.moved,
                ...tagFoldersMessage('doneMovedSkipped', { moved: result.moved, skipped: result.skipped })
              })
              sendToRenderer(() => ctx.mainWindow, 'tagFolders:reconcileDone', last)
            }
            return last
          } catch (err) {
            sendToRenderer(() => ctx.mainWindow, 'tagFolders:reconcileError', {
              message: err instanceof Error ? err.message : String(err)
            })
            throw err
          } finally {
            tagFolderReconcileChain = null
          }
        })()
      }

      return tagFolderReconcileChain
    }
  )

  ipcMain.handle('model:preview', async (_e, input: string) => {
    const modelId = parseModelId(input)
    if (!modelId) throw new Error('Invalid model URL or ID')
    const apiClient = ctx.clientPool.primary()
    const model = await apiClient.getModel(modelId)
    const version = apiClient.pickVersion(model)
    return {
      model,
      version,
      pageUrl: apiClient.getModelPageUrl(modelId, version.id),
      civitaiTags: model.tags ?? [],
      suggestedSlug: buildModelSlug(
        getSettings().slugFormat ?? 'versionName',
        model.name,
        version.name,
        version.baseModel,
        model.creator?.username ?? 'unknown'
      )
    }
  })
}
