/**
 * Renderer Content-Security-Policy, added to index.html by electron.vite.config.ts.
 * https images and video stay allowed (description images from any https host).
 * Local files reach the page only through media: and preview:, which the main process checks.
 * The renderer fetches nothing itself; all network and disk access goes through IPC.
 * `inlineScriptHashes` ('sha256-…') allow only the exact inline scripts of the served index.html
 * (in development the React Refresh preamble; none in a build).
 */
export function rendererContentSecurityPolicy(
  mode: 'production' | 'development',
  inlineScriptHashes: readonly string[] = []
): string {
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': ["'self'", ...inlineScriptHashes.map((hash) => `'${hash}'`)],
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': ["'self'", 'data:', 'blob:', 'media:', 'preview:', 'https:'],
    'media-src': ["'self'", 'blob:', 'media:', 'preview:', 'https:'],
    'font-src': ["'self'", 'data:'],
    // Development only: the Vite HMR websocket.
    'connect-src': mode === 'development' ? ["'self'", 'ws://localhost:*', 'ws://127.0.0.1:*'] : ["'self'"],
    'object-src': ["'none'"],
    'frame-src': ["'none'"],
    'worker-src': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': ["'none'"]
  }
  return Object.entries(directives).map(([name, values]) => `${name} ${values.join(' ')}`).join('; ')
}
