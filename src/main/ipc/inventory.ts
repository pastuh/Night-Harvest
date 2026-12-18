// The inventory IPC handlers of initIpc; module state through ctx.
import { ipcMain } from 'electron'
import * as inventory from '../inventory'
import { isLibraryDiskSyncRunning, repairHardcodedSwarmUsageHints, repairMissingPreviews, syncInventoryWithDiskAsync } from '../library-sync'
import { repairInvalidModelFiles, queueInvalidModelRepairs } from '../library-file-repair'
import { type MaintenanceJobContext } from '../maintenance-jobs'
import { createThrottledProgressEmitter } from '../window-notify'
import {
  getSettings,
  getTagRules
} from '../settings-store'
import { checkConfiguredOutputFoldersReachable, probeConfiguredOutputFolders, isConfiguredOutputOffline } from '../output-paths'
import type { IpcContext } from './context'
import { busyAction } from '../../shared/busy-action'
import { activityMessage, activityPart, activityJoin } from '../../shared/activity-message'

export function registerInventoryIpc(ctx: IpcContext): void {
  ipcMain.handle('inventory:count', () => inventory.countVersions())

  ipcMain.handle(
    'inventory:getAll',
    async (_e, options?: import('../../shared/types').InventoryGetOptions) => {
      // Settings Sync is a maintenance job (one at a time, Cancel, last result in main).
      if (!options?.maintenanceJob || !options.syncDisk) return loadInventory(options)
      // A startup or Library sync already runs: joining it would ignore Cancel; report busy instead.
      if (isLibraryDiskSyncRunning()) return { ...(await loadInventory()), maintenanceBusy: 'sync' as const }
      let loaded: import('../../shared/types').InventoryGetResult | null = null
      const reply = await ctx.maintenanceJobs.run('sync', async (job) => {
        loaded = await loadInventory(options, job)
        return ctx.syncJobSummary(loaded)
      })
      if (!reply.started) return { ...(await loadInventory()), maintenanceBusy: reply.busy }
      if (!loaded) throw new Error(reply.last.error ?? 'Sync failed')
      return loaded
    }
  )

  const loadInventory = async (
    options?: import('../../shared/types').InventoryGetOptions,
    job?: MaintenanceJobContext
  ): Promise<import('../../shared/types').InventoryGetResult> => {
      const signal = job?.signal
      const stopped = (): boolean => signal?.aborted === true
      /** Every Sync progress also feeds the job (its last progress is where a Cancel stopped). */
      const tracked = (emit: (p: import('../../shared/types').LibrarySyncProgress) => void) =>
        (p: import('../../shared/types').LibrarySyncProgress): void => {
          emit(p)
          job?.progress(p)
        }
      // Yield so the Loading overlay / title bar can paint before a large SELECT *.
      await new Promise<void>((resolve) => setImmediate(resolve))
      let removedMissing = 0
      let enrichedMeta = 0
      let checked = 0
      let importedFromDisk = 0
      let importedLocalFromDisk = 0
      let relinkedFromDisk = 0
      let diskScanned = 0
      let storageError: string | undefined
      if (options?.syncDisk) {
        const reach = await probeConfiguredOutputFolders()
        if (!reach.ok) {
          storageError = reach.message
          ctx.notifyOutputStorageUnavailable(reach.message)
          ctx.downloadQueue.pause('outputMissing')
        } else {
          ctx.resetStorageAlertGate()
          ctx.ensureSchedulerStarted()
          const emitSync = createThrottledProgressEmitter<import('../../shared/types').LibrarySyncProgress>(
            () => ctx.mainWindow,
            'library:syncProgress',
            100
          )
          const settings = getSettings()
          const sync = await syncInventoryWithDiskAsync(tracked(emitSync), {
            loraFolder: settings.loraOutputFolder,
            checkpointFolder: settings.checkpointOutputFolder,
            tagRules: getTagRules(),
            skipDiskImport: options.skipDiskImport,
            diskImportOnly: options.diskImportOnly,
            skipIdentityBackfill: options.skipIdentityBackfill,
            signal
          })
          removedMissing = sync.removedMissing
          enrichedMeta = sync.enrichedMeta
          checked = sync.checked
          importedFromDisk = sync.importedFromDisk
          importedLocalFromDisk = sync.importedLocalFromDisk ?? 0
          relinkedFromDisk = sync.relinkedFromDisk
          diskScanned = sync.diskScanned
          if (sync.storageError) {
            storageError = sync.storageError
            ctx.notifyOutputStorageUnavailable(sync.storageError)
            ctx.downloadQueue.pause('outputMissing')
          }
          ctx.downloadQueue.syncWithInventory()
        }
      }
      let { items, revision, epoch } = inventory.getAllVersionsWithRevision({ cached: !options?.syncDisk })
      const rereadItems = (): void => {
        ;({ items, revision, epoch } = inventory.getAllVersionsWithRevision())
      }
      let repairedPreviews = 0
      let repairedRatings = 0
      let repairedSwarmHints = 0
      let suspiciousFiles: import('../../shared/types').SuspiciousLibraryFile[] = []
      let invalidFilesQueued = 0
      let unreadableFileCount = 0
      const offline = Boolean(storageError) || isConfiguredOutputOffline()
      let previewsMasked = false
      if (offline) {
        const masked = ctx.maskOfflinePreviews(items)
        previewsMasked = masked.some((r, i) => r !== items[i])
        items = masked
        if (!storageError) {
          const reach = checkConfiguredOutputFoldersReachable()
          if (!reach.ok) storageError = reach.message
        }
      }
      if (options?.syncDisk && !offline && !options?.diskImportOnly && !stopped()) {
        const emitHints = createThrottledProgressEmitter<import('../../shared/types').LibrarySyncProgress>(
          () => ctx.mainWindow,
          'library:syncProgress',
          300
        )
        const hintRepair = await repairHardcodedSwarmUsageHints(ctx.clientPool, items, tracked(emitHints), signal)
        repairedSwarmHints = hintRepair.repaired
        emitHints({
          phase: 'checking',
          current: 0,
          total: Math.max(items.length, 1),
          modelName: '…',
          ...busyAction('checkingStructure')
        })
        // A Cancel during the hints skips the structure check; files already found invalid are still queued.
        const validation = stopped()
          ? { invalid: [], unreadable: 0 }
          : await repairInvalidModelFiles(items, tracked(emitHints), signal)
        suspiciousFiles = validation.invalid
        unreadableFileCount = validation.unreadable
        if (suspiciousFiles.length) {
          invalidFilesQueued = queueInvalidModelRepairs(items, suspiciousFiles, ctx.downloadQueue)
          rereadItems()
          ctx.downloadQueue.syncWithInventory()
          ctx.downloadQueue.flushPersist()
          ctx.scheduler.log(
        'warn',
        activityMessage('invalidFilesRemoved', {
          count: suspiciousFiles.length,
          queued: invalidFilesQueued,
          files: activityJoin(suspiciousFiles.map(f => activityPart('invalidFile', {
            name: f.modelName,
            error: f.validationError,
            repair: f.repairError ? activityPart('invalidFileRepairFailed', { error: f.repairError }) : ''
          })), 'semicolon')
        }),
        undefined,
        { source: 'library' }
      )
        }
        if (unreadableFileCount) ctx.scheduler.log('warn', activityMessage('unreadableFiles', { count: unreadableFileCount }), undefined, { source: 'library' })
      }
      if (options?.repairPreviews && !offline && !stopped()) {
        const emitPreview = createThrottledProgressEmitter<import('../../shared/types').LibrarySyncProgress>(
          () => ctx.mainWindow,
          'library:syncProgress',
          300
        )
        const repair = await repairMissingPreviews(
          ctx.clientPool,
          items,
          options.maxRepairs ?? Infinity,
          tracked(emitPreview),
          signal
        )
        repairedPreviews = repair.repairedPreviews
        repairedRatings = repair.repairedRatings
        if (
          repairedPreviews > 0 ||
          repairedRatings > 0 ||
          repairedSwarmHints > 0 ||
          enrichedMeta > 0 ||
          importedFromDisk > 0
        ) {
          rereadItems()
        }
      } else if (repairedSwarmHints > 0) {
        rereadItems()
      }
      return {
        items,
        revision,
        epoch,
        previewsMasked,
        removedMissing,
        repairedPreviews,
        repairedRatings,
        repairedSwarmHints,
        suspiciousFiles: suspiciousFiles.length ? suspiciousFiles : undefined,
        suspiciousFileCount: suspiciousFiles.length || undefined,
        invalidFilesQueued,
        unreadableFileCount,
        enrichedMeta,
        checked,
        importedFromDisk,
        importedLocalFromDisk,
        relinkedFromDisk,
        diskScanned,
        storageError,
        ...(stopped() ? { cancelled: true } : {})
      }
  }

  ipcMain.handle('inventory:getDelta', (_e, input: unknown) => {
    const base = input && typeof input === 'object' ? (input as { epoch?: unknown; since?: unknown }) : null
    const delta = inventory.getInventoryDelta({
      epoch: typeof base?.epoch === 'string' ? base.epoch : undefined,
      since: typeof base?.since === 'number' ? base.since : undefined
    })
    if (!delta.upserted.length || !isConfiguredOutputOffline()) return delta
    const upserted = ctx.maskOfflinePreviews(delta.upserted)
    return upserted.some((r, i) => r !== delta.upserted[i]) ? { ...delta, upserted, previewsMasked: true } : delta
  })
}
