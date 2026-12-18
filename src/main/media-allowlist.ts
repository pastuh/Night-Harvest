import { posix, win32 } from 'path'

/** File types the renderer shows through media:// (library previews, preview and video caches). */
const MEDIA_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  'jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'bmp', 'mp4', 'webm', 'mov', 'm4v'
])

/**
 * Absolute, normalised, comparable path; null for anything that is not a plain absolute path.
 * Also the path rule of `shell:showInFolder` (show-in-folder-policy.ts).
 */
export function normalizeMediaPath(filePath: string, platform: NodeJS.Platform = process.platform): string | null {
  const value = typeof filePath === 'string' ? filePath.trim() : ''
  if (!value || value.includes('\0')) return null
  if (platform !== 'win32') return value.startsWith('/') ? posix.resolve(value) : null
  // \\?\ and \\.\ skip Win32 normalisation; a colon after the drive names an alternate data stream.
  if (/^[\\/]{2}[?.](?:[\\/]|$)/.test(value)) return null
  const drive = /^[A-Za-z]:[\\/]/.test(value)
  const unc = /^[\\/]{2}[^\\/]+[\\/][^\\/]+/.test(value)
  if (!drive && !unc) return null
  if (value.slice(drive ? 2 : 0).includes(':')) return null
  return win32.resolve(value).toLowerCase()
}

export function isInside(file: string, root: string, sep: string): boolean {
  const prefix = root.endsWith(sep) ? root : root + sep
  return file.length > prefix.length && file.startsWith(prefix)
}

/** True when `filePath` is an image or video strictly inside one of `roots`. */
export function isAllowedMediaPath(
  filePath: string,
  roots: readonly string[],
  platform: NodeJS.Platform = process.platform
): boolean {
  const file = normalizeMediaPath(filePath, platform)
  if (!file) return false
  const api = platform === 'win32' ? win32 : posix
  const ext = api.extname(file).slice(1).toLowerCase()
  if (!MEDIA_FILE_EXTENSIONS.has(ext)) return false
  return roots.some((root) => {
    const normalized = normalizeMediaPath(root, platform)
    return normalized !== null && isInside(file, normalized, api.sep)
  })
}
