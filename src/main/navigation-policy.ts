/**
 * URL rules for the main window.
 * Pure functions: no Electron import, so they can be unit-tested in Node.
 */

const CIVITAI_HOSTS = ['civitai.com', 'civitai.red']

type ExternalUrlAction = 'open' | 'confirm' | 'block'

function parse(url: string): URL | null {
  try {
    return new URL(url)
  } catch {
    return null
  }
}

function normalizeFilePath(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname).replace(/\\/g, '/').toLowerCase()
  } catch {
    // Malformed escapes: never treat as the app page (navigation handlers must not throw).
    return null
  }
}

/**
 * True when `url` is the app's own renderer page.
 * Dev: same origin as the Vite dev server. Production: the same `file:` path (query and hash ignored).
 */
export function isAppUrl(url: string, appUrl: string): boolean {
  const target = parse(url)
  const app = parse(appUrl)
  if (!target || !app) return false
  if (app.protocol === 'file:') {
    if (target.protocol !== 'file:' || target.host !== app.host) return false
    const targetPath = normalizeFilePath(target.pathname)
    return targetPath !== null && targetPath === normalizeFilePath(app.pathname)
  }
  return target.origin !== 'null' && target.origin === app.origin
}

export function isCivitaiHttpsUrl(url: string): boolean {
  const target = parse(url)
  if (!target || target.protocol !== 'https:' || target.username || target.password) return false
  const host = target.hostname.toLowerCase()
  return CIVITAI_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`))
}

/** https Civitai links open directly, other https links need a confirm, everything else is blocked. */
export function classifyExternalUrl(url: string): ExternalUrlAction {
  const target = parse(url)
  if (!target || target.protocol !== 'https:' || !target.hostname) return 'block'
  return isCivitaiHttpsUrl(url) ? 'open' : 'confirm'
}
