import { net, protocol } from 'electron'
import { pathToFileURL } from 'url'
import { previewRequestRemoteUrl } from '../shared/preview-cache-url'
import { cachePreviewUrl } from './preview-cache'

/** Share the browser's network stack and cache entry with the download worker. */
export function cachePreviewForDisplay(url: string, interactive = true): Promise<string | null> {
  return cachePreviewUrl(url, { interactive, fetcher: (input, init) => net.fetch(String(input), init) })
}

export async function handlePreviewRequest(request: Request): Promise<Response> {
  const remote = previewRequestRemoteUrl(request.url)
  if (!remote) return new Response('Invalid preview URL', { status: 400 })
  let path: string | null = null
  try {
    path = await cachePreviewForDisplay(remote)
  } catch { /* direct fallback */ }
  if (path) return net.fetch(pathToFileURL(path).href)
  // A read-only/full cache folder must not prevent the original image displaying.
  return net.fetch(remote, { headers: {
    Referer: remote.includes('image.civitai.red') ? 'https://civitai.red/' : 'https://civitai.com/'
  } })
}

export function registerPreviewProtocol(): void {
  protocol.handle('preview', handlePreviewRequest)
}
