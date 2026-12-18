import { gotSingleInstanceLock, settingsRepair } from './bootstrap-user-data'
import { app, BrowserWindow, Menu, Tray, dialog, ipcMain, shell, protocol, safeStorage, screen, session } from 'electron'
import { join } from 'path'
import { pathToFileURL } from 'url'
import { isOfflineNetworkError, isRetryableNetworkError } from '../shared/network-retry'
import { flushCrawlState } from './crawl-state'
import { initIpc, registerMediaProtocol, recoverFromNetworkError, setMainWindow, ensureSchedulerStarted, onRendererUnload, stopScheduler, flushDownloadQueuePersist, logUnhandledError, disposeKeepAwake } from './ipc-handlers'
import { desktopNotices } from './desktop-notices'
import { isTitleBarReachable, placeWindow, readWindowState, settleBounds, writeWindowState, type Rect } from './window-state'
import { closeInventory, openInventory, pruneStaleBrowseCardCache, removeUnreferencedForgottenPreviews, withOpenInventoryDb } from './inventory'
import { BROWSE_CACHE_PRUNE_MAX_SHARE } from './browse-card-cache-prune'
import { PREVIEW_CACHE_SWEEP_DELAY_MS, PREVIEW_CACHE_SWEEP_INTERVAL_MS, sweepPreviewCache } from './preview-cache-evict'
import { mediaCacheRootPath, mediaCacheRoots } from './media-cache-path'
import { removeVideoPreviewCache, VIDEO_PREVIEW_CLEANUP_DELAY_MS } from './video-preview-cache-cleanup'
import { applyLaunchAtLogin, shouldStartHidden } from './launch-at-login'
import { getSettings, getSettingsStorageState, installApiKeyCrypto, noteSettingsRepairOutcome, peekApiKeyForRedaction } from './settings-store'
import { createSafeStorageCrypto } from './api-key-store'
import { registerPreviewProtocol } from './preview-protocol'
import { createTrayImage, createWindowIcon, getAppIconDataUrl } from './tray-icon'
import { installNavigationGuard } from './navigation-guard'
import { installPermissionGuard } from './permission-guard'
import { isAppUrl } from './navigation-policy'
import { logSecrets, redactLogText, setLogSecretsProvider } from './file-log'
import { settingsRepairNotice } from './settings-recovery'
import { SETTINGS_FLUSH_REQUEST_CHANNEL, installSettingsFlushRequest } from './settings-flush'
import { installWindowVisibility } from './window-visibility'
import { createQuitCoordinator, createRendererQuitQuery, quitDialogTextFrom } from './quit-coordinator'
import { dialogTexts } from './dialog-texts'
import { createMainErrorDialog } from './main-error-dialog'
import { copyDiagnosticsToClipboard, openLogFolderPath, rememberError } from './diagnostics-electron'
import { errorReportFrom } from '../shared/error-report'
import { installNeutralUserAgent } from './user-agent'
import { applyTaskbarIdentity } from './taskbar-identity'

// The stored API key is removed from every file-log line, wherever it appears. The peek never opens the
// store: a log line written before the first settings read has no key to hide.
setLogSecretsProvider(() => [peekApiKeyForRedaction()])
// The first statement after the imports, before anything opens the store: only a start that found
// no settings file and repaired nothing may mark the first run. (bootstrap-user-data.ts must not import the store.)
noteSettingsRepairOutcome(settingsRepair.outcome)
// No request names the app or Electron.
installNeutralUserAgent(app)

const trayGlobal = global as typeof global & { __csdTray?: Tray | null }
let tray: Tray | null = trayGlobal.__csdTray ?? null
let isQuitting = false
/** Set when the renderer process died; cleared when a page finishes loading again. */
let rendererGone = false

const liveWindow = (): BrowserWindow | null => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()) ?? null

// The quit handshake. Installed before the single-instance check so every quit,
// the bypassed ones included, goes through it; the tray and `isQuitting` change only on the final pass.
const quitCoordinator = createQuitCoordinator({
  rendererState: () => {
    const win = liveWindow()
    if (!win) return 'noWindow'
    const contents = win.webContents
    if (contents.isDestroyed() || contents.isCrashed() || rendererGone) return 'gone'
    return 'ready'
  },
  askRenderer: createRendererQuitQuery({
    ipcMain,
    getWebContents: () => liveWindow()?.webContents ?? null,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>)
  }),
  fallbackText: () => quitDialogTextFrom(dialogTexts()),
  showDialog: async (text) => {
    const win = liveWindow()
    if (win) showMainWindowFromTray(win)
    const options = {
      type: 'warning' as const,
      title: text.title,
      message: text.message,
      detail: text.detail,
      buttons: [text.goBack, text.quitWithoutSaving],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    }
    const { response } = win && !win.isDestroyed()
      ? await dialog.showMessageBox(win, options)
      : await dialog.showMessageBox(options)
    return response === 1 ? 'quit' : 'goBack'
  },
  requestSettingsFlush: () => {
    const contents = liveWindow()?.webContents
    if (contents && !contents.isDestroyed()) contents.send(SETTINGS_FLUSH_REQUEST_CHANNEL)
  },
  destroyTray: () => {
    desktopNotices.attachTray(null)
    tray?.destroy()
    tray = null
    trayGlobal.__csdTray = null
  },
  setQuitting: () => {
    isQuitting = true
  },
  flushQueue: () => {
    flushDownloadQueuePersist()
    flushCrawlState()
  },
  disposeKeepAwake: () => disposeKeepAwake(),
  quit: () => app.quit(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  log: (message) => console.warn(message)
})
app.on('before-quit', (event) => quitCoordinator.onBeforeQuit(event))

// Chromium switches, explained in README "Security notes"; a change there is deliberate. Both lines date from the
// first commit; no offline case reproduces the crash, so none is removed without a supervised overnight run.
// disable-http2 — Why: HTTP/2 connections dropped overnight and long transfers failed with ERR_HTTP2_PROTOCOL_ERROR.
// Model files downloaded through Chromium (net.request) then; they now download with Node's fetch in this process
// (download-file.ts), which the switch does not change, so today it covers only Chromium's own requests (the window
// and the preview protocol, preview-protocol.ts) and is the first removal candidate. Trade-off: HTTP/1.1
// uses more connections and no multiplexing, so many small preview requests are slightly slower.
app.commandLine.appendSwitch('disable-http2')
// disable-features NetworkServiceSandbox — Why: (the recorded reason) fewer blank-window crashes when Chromium's network
// service restarts on Windows (recovery in the child-process-gone handler below). Trade-off: the network service
// process runs without its OS sandbox, so a flaw in Chromium's network code is less contained.
// CalculateNativeWinOcclusion — Why: recorded with the same reason; Chromium stops painting a window that Windows
// reports as covered, and a window that comes back from that state can show blank. Trade-off: a covered window keeps
// painting, a little more CPU / GPU while other windows hide it.
app.commandLine.appendSwitch('disable-features', 'NetworkServiceSandbox,CalculateNativeWinOcclusion')

const isDev = Boolean(process.env.ELECTRON_RENDERER_URL)
let pendingNetworkRecovery = false
let startupWatchdog: ReturnType<typeof setTimeout> | null = null

if (!gotSingleInstanceLock) {
  quitCoordinator.bypass('noLock')
  app.quit()
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
    if (win) showMainWindowFromTray(win)
    else createWindow()
  })
}

// Size, position and maximized state survive a restart; an off-screen position is moved onto a display.
const WINDOW_LIMITS = { width: 1280, height: 860, minWidth: 1000, minHeight: 680 }
const windowStateFile = (): string => join(app.getPath('userData'), 'window-state.json')
const workAreas = (): Rect[] => screen.getAllDisplays().map((d) => d.workArea)
let maximizeOnFirstShow = false
let placedBounds: Rect | null = null
let windowStateTimer: ReturnType<typeof setTimeout> | null = null

function saveWindowState(win: BrowserWindow): void {
  if (windowStateTimer) {
    clearTimeout(windowStateTimer)
    windowStateTimer = null
  }
  // A minimized window reports no useful maximized state; keep the last saved one.
  if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return
  try {
    const bounds = settleBounds(win.getNormalBounds(), placedBounds)
    writeWindowState(windowStateFile(), { bounds, maximized: win.isMaximized() || maximizeOnFirstShow })
  } catch (err) {
    console.warn('[window] Could not save the window position:', err)
  }
}

function scheduleWindowStateSave(win: BrowserWindow): void {
  if (windowStateTimer) clearTimeout(windowStateTimer)
  windowStateTimer = setTimeout(() => saveWindowState(win), 800)
}

function keepWindowOnScreen(): void {
  const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
  if (!win || win.isMaximized() || win.isFullScreen() || win.isMinimized()) return
  const current = win.getBounds()
  if (isTitleBarReachable(current, workAreas())) return
  const placed = placeWindow({ bounds: current, maximized: false }, workAreas(), screen.getPrimaryDisplay().workArea, WINDOW_LIMITS)
  if (placed.x === current.x && placed.y === current.y && placed.width === current.width && placed.height === current.height) return
  win.setBounds({ x: placed.x ?? current.x, y: placed.y ?? current.y, width: placed.width, height: placed.height })
}

function showMainWindow(win: BrowserWindow): void {
  if (win.isDestroyed()) return
  if (maximizeOnFirstShow) {
    maximizeOnFirstShow = false
    win.maximize()
  }
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function clearStartupWatchdog(): void {
  if (!startupWatchdog) return
  clearTimeout(startupWatchdog)
  startupWatchdog = null
}

function armStartupWatchdog(win: BrowserWindow): void {
  clearStartupWatchdog()
  if (shouldStartHidden()) return
  // Network Service can crash during first Vite/HTTP load and leave the window
  // forever hidden (show:false) with isLoading() stuck — tray only until a second
  // npm run hits second-instance. Force visibility + reload if still stuck.
  startupWatchdog = setTimeout(() => {
    startupWatchdog = null
    if (win.isDestroyed() || shouldStartHidden()) return
    if (!win.isVisible()) showMainWindow(win)
    if (rendererNeedsReload(win)) {
      console.warn('Startup watchdog: renderer stuck after network fault — reloading')
      loadRenderer(win, 1)
    }
  }, isDev ? 4500 : 7000)
}

function rendererNeedsReload(win: BrowserWindow): boolean {
  if (win.isDestroyed() || win.webContents.isCrashed()) return true
  const url = win.webContents.getURL()
  if (url === 'about:blank' || url.startsWith('chrome-error://') || !url) return true
  if (!win.webContents.isLoading() && !isAppUrl(url, rendererUrl())) return true
  return false
}

function rendererUrl(): string {
  return process.env.ELECTRON_RENDERER_URL || pathToFileURL(join(__dirname, '../renderer/index.html')).href
}

async function confirmOpenExternal(win: BrowserWindow, url: string): Promise<boolean> {
  const text = dialogTexts()
  const options = {
    type: 'warning' as const,
    title: text.externalLinkTitle,
    message: text.externalLinkMessage,
    detail: url,
    buttons: [text.externalLinkOpen, text.cancel],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  }
  const { response } = win.isDestroyed()
    ? await dialog.showMessageBox(options)
    : await dialog.showMessageBox(win, options)
  return response === 0
}

function recoverRendererAfterNetworkFault(win?: BrowserWindow | null): void {
  const target = win ?? BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
  if (!target) {
    pendingNetworkRecovery = true
    return
  }
  pendingNetworkRecovery = false
  onRendererUnload()
  setTimeout(() => {
    if (target.isDestroyed()) return
    if (!shouldStartHidden()) showMainWindow(target)
    loadRenderer(target, 1)
  }, 600)
}

function showMainWindowFromTray(win?: BrowserWindow): void {
  const target = win ?? BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
  if (!target) {
    createWindow()
    return
  }
  if (rendererNeedsReload(target)) loadRenderer(target, 1)
  showMainWindow(target)
}

function loadRenderer(win: BrowserWindow, _retry = 0): void {
  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
  // Always arm a visibility safety net — previous code skipped show while
  // isLoading() was true, which is exactly the hung-network-service case.
  armStartupWatchdog(win)
}

// No parent window, so the dialog never blocks the app window (and still works when the renderer is gone).
const mainErrorDialog = createMainErrorDialog({
  show: async (view) => (await dialog.showMessageBox({ type: 'error', title: 'Night Harvest', noLink: true, ...view })).response,
  texts: () => dialogTexts(),
  copyDiagnostics: (errors) => copyDiagnosticsToClipboard(errors),
  openLogFolder: () => openLogFolderPath(),
  restart: () => {
    quitCoordinator.bypass('relaunch')
    app.relaunch()
    app.quit()
  },
  redact: (text) => redactLogText(text, logSecrets())
})

function registerProcessRecovery(): void {
  const onNetFault = (label: 'uncaughtException' | 'unhandledRejection', err: unknown): void => {
    const msg = err instanceof Error ? err.message : String(err)
    // Offline / DNS — do not kick crawl recovery (causes request storms).
    if (isOfflineNetworkError(err)) return
    if (isRetryableNetworkError(msg)) {
      recoverFromNetworkError()
      // Network errors are still surfaced through the recovery path; no need to spam activity log.
      return
    }
    // Non-network unhandled errors are genuine logic bugs — log to activity so the user sees
    // something went wrong (and the full stack still goes to stderr for crash diagnosis).
    logUnhandledError(label, err)
    try {
      const report = errorReportFrom('main', label, err, null, (text) => redactLogText(text, logSecrets()))
      rememberError(report)
      mainErrorDialog.report(report)
    } catch (dialogError) {
      console.error('[error-dialog] Could not show the error dialog:', dialogError)
    }
  }

  process.on('uncaughtException', (err) => onNetFault('uncaughtException', err))
  process.on('unhandledRejection', (reason) => onNetFault('unhandledRejection', reason))
}

registerProcessRecovery()

// No bypassCSP: the renderer CSP (src/shared/content-security-policy.ts) lists both schemes.
protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { stream: true, secure: true, supportFetchAPI: true } },
  { scheme: 'preview', privileges: { standard: true, stream: true, secure: true, supportFetchAPI: true } }
])

function createWindow(): void {
  const existing = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())
  if (existing) {
    setMainWindow(existing)
    showMainWindowFromTray(existing)
    return
  }

  const placement = placeWindow(readWindowState(windowStateFile()), workAreas(), screen.getPrimaryDisplay().workArea, WINDOW_LIMITS)
  maximizeOnFirstShow = placement.maximized
  placedBounds = placement.x !== undefined && placement.y !== undefined
    ? { x: placement.x, y: placement.y, width: placement.width, height: placement.height }
    : null
  const win = new BrowserWindow({
    x: placement.x,
    y: placement.y,
    width: placement.width,
    height: placement.height,
    minWidth: WINDOW_LIMITS.minWidth,
    minHeight: WINDOW_LIMITS.minHeight,
    show: false,
    frame: false,
    backgroundColor: '#020d18',
    title: 'Night Harvest',
    autoHideMenuBar: true,
    icon: createWindowIcon(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  })

  setMainWindow(win)
  // Before the first show, so the taskbar button never starts as electron.exe's.
  applyTaskbarIdentity(win)
  win.setMenuBarVisibility(false)
  installSettingsFlushRequest(win)
  // The page pauses its animations while the window is hidden or minimized (html.app-hidden).
  installWindowVisibility(win)
  // Notices only while the window is hidden or minimized (a `--hidden` start begins hidden).
  desktopNotices.watchWindow(win)

  installNavigationGuard(win, {
    appUrl: rendererUrl,
    openExternal: (url) => shell.openExternal(url),
    confirmOpen: (url) => confirmOpenExternal(win, url)
  })

  win.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame) return
    // A blocked navigation away from the app is not a renderer failure.
    if (url && !isAppUrl(url, rendererUrl())) return
    console.error('Renderer failed to load:', code, desc, url)
    setTimeout(() => {
      if (!win.isDestroyed()) loadRenderer(win, 1)
    }, 1500)
  })

  win.webContents.on('render-process-gone', (_e, details) => {
    console.error('Renderer process gone:', details.reason, details.exitCode)
    rendererGone = true
    if (win.isDestroyed()) return
    onRendererUnload()
    setTimeout(() => {
      if (win.isDestroyed()) return
      if (!shouldStartHidden()) showMainWindow(win)
      loadRenderer(win, 1)
    }, 800)
  })

  win.webContents.on('did-finish-load', () => {
    rendererGone = false
    clearStartupWatchdog()
    if (!shouldStartHidden() && !win.isVisible()) showMainWindow(win)
    // Safety net only if renderer never signals ready (crash/hang). Do not race the startup popup.
    setTimeout(() => ensureSchedulerStarted(), 90_000)
  })

  win.on('ready-to-show', () => {
    clearStartupWatchdog()
    if (!shouldStartHidden()) showMainWindow(win)
  })

  win.on('resize', () => scheduleWindowStateSave(win))
  win.on('move', () => scheduleWindowStateSave(win))
  win.on('maximize', () => saveWindowState(win))
  win.on('unmaximize', () => saveWindowState(win))

  win.on('close', (e) => {
    saveWindowState(win)
    if (isQuitting || !tray) return
    e.preventDefault()
    win.hide()
    desktopNotices.userHidWindow()
  })

  loadRenderer(win)
}

function createTray(): void {
  if (tray) return
  const created = new Tray(createTrayImage())
  tray = created
  trayGlobal.__csdTray = created
  // Menu and tooltip in the profile language (src/shared/main-texts.ts), rebuilt on a change.
  desktopNotices.onTrayTexts((text) => {
    if (created.isDestroyed()) return
    const menu = Menu.buildFromTemplate([
      {
        label: text.trayShow,
        click: () => showMainWindowFromTray()
      },
      { type: 'separator' },
      {
        label: text.trayQuit,
        // The quit handshake destroys the tray on its final pass; Go back keeps it.
        click: () => app.quit()
      }
    ])
    created.setToolTip(text.trayTooltip)
    created.setContextMenu(menu)
  })
  created.on('double-click', () => showMainWindowFromTray())
  // Hint and notices are tray balloons; clicking one shows the window.
  tray.on('balloon-click', () => showMainWindowFromTray())
  desktopNotices.attachTray(tray)
}

app.on('child-process-gone', (_event, details) => {
  console.error('Child process gone:', details)
  const networkLike =
    details.type === 'Utility' &&
    (details.name === 'Network Service' ||
      details.serviceName?.toLowerCase().includes('network') ||
      details.reason === 'crashed')
  if (!networkLike && details.type !== 'GPU') return
  // May fire before createWindow() finishes (e.g. during early session work) —
  // queue recovery so the first load is retried once the window exists.
  recoverRendererAfterNetworkFault()
})

let previewCacheSweepRunning = false
/** After a refused Recycle Bin move (files already moved back) no more sweeps run in this process. */
let previewCacheSweepStopped = false

/** The preview cache size limit, off the startup path; logs only what the user should see. */
async function runPreviewCacheSweep(): Promise<void> {
  if (isQuitting || previewCacheSweepRunning || previewCacheSweepStopped) return
  previewCacheSweepRunning = true
  try {
    const run = withOpenInventoryDb((database) => sweepPreviewCache(database, {
      cacheRoot: mediaCacheRootPath(),
      trash: (folder) => shell.trashItem(folder),
      log: (message) => console.warn(message)
    }))
    const result = run ? await run : null
    if (result?.status === 'failed') previewCacheSweepStopped = true
  } catch (err) {
    console.warn('[preview-cache] Cache limit failed:', err instanceof Error ? err.message : String(err))
  } finally {
    previewCacheSweepRunning = false
  }
}

function schedulePreviewCacheSweep(): void {
  setTimeout(() => {
    void runPreviewCacheSweep()
    setInterval(() => void runPreviewCacheSweep(), PREVIEW_CACHE_SWEEP_INTERVAL_MS).unref()
  }, PREVIEW_CACHE_SWEEP_DELAY_MS).unref()
}

/** Hover videos are no longer stored; the old video-previews/ cache goes once the app has started. */
function scheduleVideoPreviewCacheCleanup(): void {
  setTimeout(() => {
    if (isQuitting) return
    removeVideoPreviewCache(mediaCacheRoots(), (message) => console.warn(message)).catch((err) =>
      console.warn('[preview-cache] Old hover video cache cleanup failed:', err instanceof Error ? err.message : String(err)))
  }, VIDEO_PREVIEW_CLEANUP_DELAY_MS).unref()
}

app.whenReady().then(() => {
  installPermissionGuard(session.defaultSession)
  if (!gotSingleInstanceLock) return
  Menu.setApplicationMenu(null)
  // safeStorage is usable after ready; the key is opened (and v1 -> v2 sealed) before initIpc
  // builds the client pool. Never throws: a blob that does not open is `unreadable`.
  try {
    installApiKeyCrypto(createSafeStorageCrypto(safeStorage, { localStateFile: join(app.getPath('userData'), 'Local State') }))
  } catch (err) {
    console.warn('[settings] API key protection could not start:', err instanceof Error ? err.name : 'error')
  }
  // Open (or recover) the library DB before anything else reads it.
  if (!openInventory()) {
    app.exit(0)
    return
  }
  // Before initIpc and the queue restore, so the DB queue rows are the whole queue.
  try {
    const pruned = pruneStaleBrowseCardCache()
    if (pruned.status === 'pruned') console.warn(`[inventory] Browse cache cleanup: ${pruned.deleted} unused card(s) deleted; copy before it: ${pruned.copyDir}`)
    else if (pruned.status === 'failed') console.warn(`[inventory] Browse cache cleanup: ${pruned.error}`)
    else if (pruned.reason === 'too-many') console.warn(`[inventory] Browse cache cleanup skipped: ${pruned.candidates} of ${pruned.total} cards look unused (over ${BROWSE_CACHE_PRUNE_MAX_SHARE * 100} %)`)
    else if (pruned.reason === 'clock') console.warn('[inventory] Browse cache cleanup skipped: the clock is behind the newest cached card')
  } catch (err) {
    console.warn('[inventory] Browse cache cleanup failed:', err instanceof Error ? err.message : String(err))
  }
  // Kept Forgotten preview copies no row refers to (a stopped Forget that was declined); best effort.
  void removeUnreferencedForgottenPreviews().then(
    (removed) => { if (removed) console.warn(`[inventory] Forgotten previews: ${removed} unused copy(ies) removed`) },
    (err) => console.warn('[inventory] Forgotten preview cleanup failed:', err instanceof Error ? err.message : String(err)))

  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['*://image.civitai.com/*', '*://image.civitai.red/*'] },
    (details, callback) => {
      details.requestHeaders.Referer = /civitai\.red/i.test(details.url)
        ? 'https://civitai.red/'
        : 'https://civitai.com/'
      callback({ requestHeaders: details.requestHeaders })
    }
  )

  initIpc()
  try {
    registerMediaProtocol()
    registerPreviewProtocol()
  } catch (err) {
    console.error('Media protocol registration failed:', err)
  }
  const startupSettings = getSettings()
  // A read-only settings session runs on defaults; it must not switch the OS login item.
  if (!getSettingsStorageState().readOnly) applyLaunchAtLogin(startupSettings.launchAtLogin)
  createWindow()
  schedulePreviewCacheSweep()
  scheduleVideoPreviewCacheCleanup()
  createTray()
  screen.on('display-removed', () => keepWindowOnScreen())
  screen.on('display-metrics-changed', () => keepWindowOnScreen())
  mainErrorDialog.setReady()
  // In the UI language (after a reset to defaults, the default locale).
  const settingsNotice = settingsRepairNotice(settingsRepair, dialogTexts())
  if (settingsNotice) {
    void dialog
      .showMessageBox({ type: 'warning', title: 'Night Harvest', noLink: true, buttons: [dialogTexts().ok], ...settingsNotice })
      .catch((err) => console.error('[settings] Repair notice failed:', err))
  }

  if (pendingNetworkRecovery) {
    recoverRendererAfterNetworkFault()
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
    else showMainWindowFromTray()
  })
})

app.on('window-all-closed', () => {
  if (tray) return
  flushDownloadQueuePersist()
  stopScheduler()
  closeInventory()
  if (process.platform !== 'darwin') app.quit()
})
