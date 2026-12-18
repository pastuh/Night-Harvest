import { posix, win32 } from 'path'
import { isInside, normalizeMediaPath } from './media-allowlist'

/**
 * What `shell:showInFolder` may show. A plain absolute path (the
 * media:// path rule without its file-type check) that equals or lies inside a library root (output folders, tag-rule
 * folders) or equals the modelPath of a library record. Preview and video caches are refused even inside a root, and
 * before the record check (a record stored in a cache folder is refused too). The comparison is on text only: junctions,
 * symlinks, 8.3 names and Windows trailing dot / space trimming are not resolved; the worst case is Explorer showing a
 * linked or parent folder (`showItemInFolder` opens nothing).
 */
type ShowInFolderRefusal = 'not-a-path' | 'cache-folder' | 'outside-library' | 'records-unavailable' | 'scope-unavailable'

type ShowInFolderVerdict = { ok: true; path: string } | { ok: false; reason: ShowInFolderRefusal }

interface ShowInFolderScope {
  libraryRoots: readonly string[]
  cacheFolders: readonly string[]
  /** Read only for a path outside every library root. */
  recordPaths: () => Iterable<string>
}

function equalOrInside(file: string, folders: readonly string[], platform: NodeJS.Platform): boolean {
  const sep = platform === 'win32' ? win32.sep : posix.sep
  return folders.some((folder) => {
    const root = normalizeMediaPath(folder, platform)
    return root !== null && (file === root || isInside(file, root, sep))
  })
}

export function decideShowInFolder(
  filePath: unknown,
  scope: ShowInFolderScope,
  platform: NodeJS.Platform = process.platform
): ShowInFolderVerdict {
  const file = typeof filePath === 'string' ? normalizeMediaPath(filePath, platform) : null
  if (file === null) return { ok: false, reason: 'not-a-path' }
  const shown = platform === 'win32' ? win32.resolve((filePath as string).trim()) : posix.resolve((filePath as string).trim())
  if (equalOrInside(file, scope.cacheFolders, platform)) return { ok: false, reason: 'cache-folder' }
  if (equalOrInside(file, scope.libraryRoots, platform)) return { ok: true, path: shown }
  try {
    for (const record of scope.recordPaths()) {
      if (typeof record === 'string' && normalizeMediaPath(record, platform) === file) return { ok: true, path: shown }
    }
  } catch {
    return { ok: false, reason: 'records-unavailable' }
  }
  return { ok: false, reason: 'outside-library' }
}

/** The handler body: shows an allowed path; a refusal shows nothing and logs one line without the path. */
export function showInFolderWith(
  filePath: unknown,
  deps: { scope: () => ShowInFolderScope; show: (path: string) => void; warn: (line: string) => void },
  platform: NodeJS.Platform = process.platform
): boolean {
  let verdict: ShowInFolderVerdict
  try {
    verdict = decideShowInFolder(filePath, deps.scope(), platform)
  } catch {
    verdict = { ok: false, reason: 'scope-unavailable' }
  }
  if (!verdict.ok) {
    deps.warn(`[shell] showInFolder refused: ${verdict.reason}`)
    return false
  }
  deps.show(verdict.path)
  return true
}
