import { existsSync, statSync } from 'fs'
import { unlink } from 'fs/promises'
import { execFileSync } from 'child_process'
import { shell } from 'electron'
import type { InventoryRecord } from '../shared/types'
import type { NoRecycleBinFile } from '../shared/model-actions'
import { forgetFileReason } from '../shared/main-reasons'
import { sidecarPathForModel } from './model-sidecar'
import { isOutputPathRootReachable } from './output-paths'
import { ipcError } from '../shared/ipc-errors'

async function yieldMain(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

type FileTriple = Pick<InventoryRecord, 'modelPath' | 'previewPath' | 'swarmPath'>

/** How Forget removes files. Tests inject a fake so nothing reaches the real Recycle Bin. */
export type FileRemoval = {
  trash(filePath: string): Promise<void>
  unlink(filePath: string): Promise<void>
  /** A known reason this path has no Recycle Bin, or null; `trash` still has the final word. */
  noRecycleBinReason(filePath: string): string | null
}

export const NETWORK_DRIVE_REASON = forgetFileReason('networkDrive')
export const REMOVABLE_DRIVE_REASON = forgetFileReason('removableDrive')

const driveTypeCache = new Map<string, { at: number; type: string }>()

/** `fsutil fsinfo drivetype X:` text, e.g. "X: - Remote/Network Drive"; '' when it cannot be read. */
function windowsDriveType(letter: string): string {
  const cached = driveTypeCache.get(letter)
  if (cached && Date.now() - cached.at < 15_000) return cached.type
  let type = ''
  try {
    type = execFileSync('fsutil.exe', ['fsinfo', 'drivetype', `${letter}:`], {
      timeout: 1200, encoding: 'utf8', windowsHide: true, maxBuffer: 4096
    })
  } catch { /* unknown: Electron's trashItem refuses non-recyclable items, so fall through to it */ }
  driveTypeCache.set(letter, { at: Date.now(), type })
  return type
}

export function recycleBinBlockReason(
  filePath: string,
  driveType: (letter: string) => string = windowsDriveType,
  platform: NodeJS.Platform = process.platform
): string | null {
  if (platform !== 'win32') return null
  const normalized = filePath.replace(/\//g, '\\')
  if (/^\\\\\?\\UNC\\/i.test(normalized) || /^\\\\(?![?.]\\)/.test(normalized)) return NETWORK_DRIVE_REASON
  const letter = /^(?:\\\\[?.]\\)?([A-Za-z]):/.exec(normalized)?.[1]
  if (!letter) return null
  const type = driveType(letter.toUpperCase())
  if (/remote|network/i.test(type)) return NETWORK_DRIVE_REASON
  if (/removable/i.test(type)) return REMOVABLE_DRIVE_REASON
  return null
}

export const defaultFileRemoval: FileRemoval = {
  trash: (filePath) => shell.trashItem(filePath),
  unlink,
  noRecycleBinReason: (filePath) => recycleBinBlockReason(filePath)
}

function versionFilePaths(record: FileTriple): string[] {
  return [...new Set([record.modelPath, record.previewPath, record.swarmPath,
    ...(record.modelPath ? [sidecarPathForModel(record.modelPath), `${record.modelPath}.civitai.json`] : [])].filter(Boolean))]
}

const fileKey = (file: string) => process.platform === 'win32' ? file.replace(/\\/g, '/').toLowerCase() : file

/** Paths Forget may remove for this record; throws before anything changes when a drive is offline. */
export function versionPathsToRemove(record: FileTriple, protectedPaths?: ReadonlySet<string>): string[] {
  const paths = versionFilePaths(record).filter(file => !protectedPaths?.has(fileKey(file)))
  const offline = paths.find(file => !isOutputPathRootReachable(file))
  if (offline) throw new Error(ipcError('forgetDriveOffline', { path: offline }))
  return paths
}

/** Existing files that are known up front to have no Recycle Bin (one entry per file). */
export function filesWithoutRecycleBin(paths: string[], removal: FileRemoval = defaultFileRemoval): NoRecycleBinFile[] {
  const seen = new Set<string>()
  const blocked: NoRecycleBinFile[] = []
  for (const file of paths) {
    if (seen.has(fileKey(file)) || !existsSync(file)) continue
    seen.add(fileKey(file))
    const reason = removal.noRecycleBinReason(file)
    if (reason) blocked.push({ path: file, reason })
  }
  return blocked
}

type RemoveFilesOutcome = { trashed: number; deleted: number; noRecycleBin: NoRecycleBinFile[] }

/**
 * Moves each file to the Recycle Bin. A file that cannot go there is deleted permanently only with
 * `allowPermanentDelete`; otherwise it is left in place and reported in `noRecycleBin`.
 */
export async function removeFiles(
  paths: string[],
  options: { allowPermanentDelete?: boolean; removal?: FileRemoval } = {}
): Promise<RemoveFilesOutcome> {
  const removal = options.removal ?? defaultFileRemoval
  const outcome: RemoveFilesOutcome = { trashed: 0, deleted: 0, noRecycleBin: [] }
  const errors: string[] = []

  for (const filePath of paths) {
    if (!existsSync(filePath)) continue
    try {
      if (!statSync(filePath).isFile()) throw new Error('not a file')
    } catch (err) {
      errors.push(`${filePath}: ${err instanceof Error ? err.message : String(err)}`)
      continue
    }
    let reason = removal.noRecycleBinReason(filePath)
    if (!reason) {
      try {
        await removal.trash(filePath)
        outcome.trashed++
        await yieldMain()
        continue
      } catch (err) {
        reason = forgetFileReason('trashFailed', { error: err instanceof Error ? err.message : String(err) })
      }
    }
    if (!options.allowPermanentDelete) {
      outcome.noRecycleBin.push({ path: filePath, reason })
      continue
    }
    try {
      await removal.unlink(filePath)
      outcome.deleted++
    } catch (err) {
      errors.push(`${filePath}: ${err instanceof Error ? err.message : String(err)}`)
    }
    await yieldMain()
  }

  if (errors.length) {
    throw new Error(ipcError('deleteFilesFailed', { details: errors.join('; ') }))
  }
  return outcome
}

export function protectedVersionPaths(records: FileTriple[]): Set<string> {
  return new Set(records.flatMap(versionFilePaths).map(fileKey))
}
