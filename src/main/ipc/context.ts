// What the IPC handler modules (src/main/ipc/*.ts) read from ipc-handlers.ts.
// mainWindow, clientPool, downloadQueue and scheduler are module `let`s of ipc-handlers.ts, written only there
// (initIpc, setMainWindow): ctx passes them as getters, so a handler reads the value current when it runs.
// The rest are module functions and initIpc values handed over unchanged. Types only: no import of ipc-handlers.ts.
import type { BrowserWindow } from 'electron'
import type { CivitaiClientPool } from '../../shared/civitai-client-pool'
import type { LibrarySyncJobResult } from '../../shared/maintenance'
import type { ForgetNeedsPermanentDelete, ForgetResult, ForgetSelection } from '../../shared/model-actions'
import type {
  CivitaiDomain,
  InventoryGetResult,
  InventoryRecord,
  PreviewResolveRequest,
  WatchRule,
  WatchRuleSearchOptions,
  WatchRuleTestResult
} from '../../shared/types'
import type { DownloadQueue } from '../download-queue'
import type { createMaintenanceJobs } from '../maintenance-jobs'
import type { ScanScheduler } from '../scheduler'
import type { createSettingsSaveHandlers } from '../settings-save'

export interface IpcContext {
  readonly mainWindow: BrowserWindow | null
  readonly clientPool: CivitaiClientPool
  readonly downloadQueue: DownloadQueue
  readonly scheduler: ScanScheduler
  readonly settingsSave: ReturnType<typeof createSettingsSaveHandlers>
  readonly maintenanceJobs: ReturnType<typeof createMaintenanceJobs>
  readonly runForget: (selection: ForgetSelection, allowPermanentDelete?: boolean) => Promise<ForgetResult | ForgetNeedsPermanentDelete>
  readonly notifyOutputStorageUnavailable: (message: string) => void
  readonly resetStorageAlertGate: () => void
  readonly ensureSchedulerStarted: () => Promise<void>
  readonly onRendererReady: () => Promise<void>
  readonly maskOfflinePreviews: (items: InventoryRecord[]) => InventoryRecord[]
  readonly syncJobSummary: (result: InventoryGetResult) => LibrarySyncJobResult
  readonly persistResolvedVideoPreviews: (
    items: PreviewResolveRequest[],
    results: Array<{ versionId: number; videoPreviewUrl?: string; videoPreviewUrls?: string[] }>
  ) => void
  readonly persistResolvedImagePreviews: (
    items: PreviewResolveRequest[],
    results: Array<{ versionId: number; previewUrl?: string; previewUrls?: string[]; videoPreviewUrl?: string; videoPreviewUrls?: string[] }>
  ) => void
  readonly emptyBrowseResult: (enums: WatchRuleTestResult['enums']) => WatchRuleTestResult
  readonly mergeWatchRuleBrowsePages: (
    pages: Array<{ domain: CivitaiDomain; result: WatchRuleTestResult }>,
    enums: WatchRuleTestResult['enums']
  ) => WatchRuleTestResult
  readonly fetchWatchRuleTestPageSafe: (
    domain: CivitaiDomain,
    rule: WatchRule,
    options: WatchRuleSearchOptions,
    enums: WatchRuleTestResult['enums']
  ) => Promise<WatchRuleTestResult | null>
}
