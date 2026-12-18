/**
 * Chromium's default User-Agent names the app and Electron ("… NightHarvest/0.1.0 Chrome/… Electron/45.7.0 …"),
 * and it goes with every window, image and preview request. Without those two tokens it is the plain Chrome string.
 */
export function neutralUserAgent(userAgent: string): string {
  return userAgent
    .replace(/\s+Electron\/\S+/g, '')
    .replace(/(\(KHTML, like Gecko\)) .*? (Chrome\/)/, '$1 $2')
    .trim()
}

/** Before any window or request: later sessions, windows and `net.fetch` use the fallback. */
export function installNeutralUserAgent(app: { userAgentFallback: string }): void {
  app.userAgentFallback = neutralUserAgent(app.userAgentFallback)
}
