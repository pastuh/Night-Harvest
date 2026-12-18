import type { BrowserWindow } from 'electron'
import { classifyExternalUrl, isAppUrl } from './navigation-policy'

interface NavigationGuardDeps {
  /** The renderer URL the window is allowed to stay on (dev server origin or the built index.html). */
  appUrl: () => string
  openExternal: (url: string) => Promise<void>
  /** Resolves true when the user agrees to open a non-Civitai https link; must show the full URL. */
  confirmOpen: (url: string) => Promise<boolean>
}

/** Opens `url` in the system browser only when the external URL policy allows it. */
async function openExternalWithPolicy(url: string, deps: NavigationGuardDeps): Promise<boolean> {
  const action = classifyExternalUrl(url)
  if (action === 'block') {
    console.warn('Blocked external URL:', url)
    return false
  }
  if (action === 'confirm' && !(await deps.confirmOpen(url))) return false
  await deps.openExternal(url)
  return true
}

/**
 * The main window never leaves the app page, and new windows are never created.
 * Link clicks and window.open requests go through the external URL policy instead.
 */
export function installNavigationGuard(win: BrowserWindow, deps: NavigationGuardDeps): void {
  const route = (url: string): void => {
    void openExternalWithPolicy(url, deps).catch((err) => console.warn('openExternal failed:', err))
  }

  win.webContents.on('will-navigate', (event, url) => {
    if (isAppUrl(url, deps.appUrl())) return
    event.preventDefault()
    route(url)
  })

  win.webContents.on('will-redirect', (event, url) => {
    if (isAppUrl(url, deps.appUrl())) return
    event.preventDefault()
    console.warn('Blocked redirect away from the app:', url)
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    route(url)
    return { action: 'deny' }
  })
}
