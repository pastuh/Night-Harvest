import { mkdirSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import { getSettings, getTagRules } from './settings-store'
import { FORGOTTEN_PREVIEWS_FOLDER } from './forget-capture'

/** Default when Settings → media cache folder is empty. */
function defaultMediaCacheRoot(): string {
  return join(app.getPath('userData'), 'cache')
}

/** Root for the preview disk cache (Settings override or userData/cache). */
function getMediaCacheRoot(): string {
  const custom = getSettings().mediaCacheFolder?.trim()
  const root = custom || defaultMediaCacheRoot()
  mkdirSync(root, { recursive: true })
  return root
}

/** Media cache root path only; never creates it. */
export function mediaCacheRootPath(): string {
  return getSettings().mediaCacheFolder?.trim() || defaultMediaCacheRoot()
}

/** Preview cache folder path only; never creates it (preview-cache.ts creates it once, async). */
export function previewCacheDirPath(): string {
  return join(mediaCacheRootPath(), 'previews')
}

export function getPreviewCacheDir(): string {
  const dir = join(getMediaCacheRoot(), 'previews')
  mkdirSync(dir, { recursive: true })
  return dir
}

/** The configured and the default cache root, each once; never creates them. */
export function mediaCacheRoots(): string[] {
  return [...new Set([getSettings().mediaCacheFolder?.trim() || '', defaultMediaCacheRoot()])].filter(Boolean)
}

let mediaRootsCache: { at: number; roots: string[] } | null = null

type Settings = ReturnType<typeof getSettings>

const cleanFolders = (folders: unknown[]): string[] =>
  folders.map((folder) => (typeof folder === 'string' ? folder.trim() : '')).filter(Boolean)

/** Library output folders and tag-rule folders. */
function libraryFolders(settings: Settings): string[] {
  return cleanFolders([
    settings.loraOutputFolder,
    settings.checkpointOutputFolder,
    settings.defaultOutputFolder,
    ...getTagRules().map((rule) => rule.folderPath)
  ])
}

/** `<root>/<sub>` of the configured and the default cache root. */
function cacheSubfolders(settings: Settings, subs: string[]): string[] {
  const cacheRoots = new Set([settings.mediaCacheFolder?.trim() || '', defaultMediaCacheRoot()])
  return cleanFolders([...cacheRoots].filter(Boolean).flatMap((root) => subs.map((sub) => join(root, sub))))
}

/**
 * Folders media:// may serve from: library output and tag folders, the preview cache
 * (the configured and the default cache root; no video-previews/, hover videos play from
 * their remote URL and the old folder is removed after startup), and userData/forgotten-previews,
 * the kept preview copies of Forgotten cards. Reading settings hits the disk, so
 * the list is kept for two seconds. Never creates or probes a folder.
 */
export function getMediaAllowedRoots(): string[] {
  if (mediaRootsCache && Date.now() - mediaRootsCache.at < 2000) return mediaRootsCache.roots
  const settings = getSettings()
  const roots = [...libraryFolders(settings), ...cacheSubfolders(settings, ['previews']), join(app.getPath('userData'), FORGOTTEN_PREVIEWS_FOLDER)]
  mediaRootsCache = { at: Date.now(), roots: [...new Set(roots)] }
  return mediaRootsCache.roots
}

/** Folders of the `shell:showInFolder` policy: library roots, and the caches it refuses. Read fresh, never created. */
export function getShowInFolderFolders(): { libraryRoots: string[]; cacheFolders: string[] } {
  const settings = getSettings()
  // The old video-previews/ stays refused while a leftover of it may still exist.
  return { libraryRoots: libraryFolders(settings), cacheFolders: cacheSubfolders(settings, ['previews', 'video-previews']) }
}
