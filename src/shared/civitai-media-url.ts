// The Civitai media host check shared by main (every download hop) and the renderer (a remote
// <video> src is used only for these hosts).

const CIVITAI_DOMAINS = ['civitai.com', 'civitai.red']

/** https on civitai.com / civitai.red or one of their subdomains, default port, no user info. */
export function isCivitaiMediaUrl(raw: string): boolean {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port !== '') return false
  const host = url.hostname.toLowerCase()
  return CIVITAI_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`))
}
