// Since Electron 43 a dialog without defaultPath opens in Downloads; before, Windows reopened the last
// folder. The app keeps that folder itself (folder picks; the settings file for export and import), in a small file
// in the app data folder. A missing folder or a damaged file means no default (Electron's own); nothing throws.
import { existsSync, readFileSync, statSync, writeFileSync } from 'fs'
import { dirname, isAbsolute, join } from 'path'

export const DIALOG_FOLDERS_FILE = 'dialog-folders.json'

export type DialogFolderKind = 'folder' | 'settingsFile'

export interface DialogFolders {
  /** The remembered folder when it still exists, else undefined. */
  defaultFolder(kind: DialogFolderKind): string | undefined
  /** Remembers a picked folder. */
  rememberFolder(kind: DialogFolderKind, folder: string): void
  /** Remembers the folder of a picked file. */
  rememberFile(kind: DialogFolderKind, file: string): void
}

export function createDialogFolders(dataDir: () => string): DialogFolders {
  const file = (): string => join(dataDir(), DIALOG_FOLDERS_FILE)
  const read = (): Partial<Record<DialogFolderKind, unknown>> => {
    try {
      const parsed: unknown = JSON.parse(readFileSync(file(), 'utf8'))
      return parsed && typeof parsed === 'object' ? (parsed as Partial<Record<DialogFolderKind, unknown>>) : {}
    } catch {
      return {}
    }
  }
  const remember = (kind: DialogFolderKind, folder: string): void => {
    if (typeof folder !== 'string' || !isAbsolute(folder)) return
    try {
      writeFileSync(file(), JSON.stringify({ ...read(), [kind]: folder }))
    } catch {
      /* best effort: the next dialog opens in Electron's default folder */
    }
  }
  return {
    defaultFolder(kind) {
      const folder = read()[kind]
      if (typeof folder !== 'string' || !isAbsolute(folder)) return undefined
      try {
        return existsSync(folder) && statSync(folder).isDirectory() ? folder : undefined
      } catch {
        return undefined
      }
    },
    rememberFolder: remember,
    rememberFile(kind, picked) {
      if (typeof picked === 'string') remember(kind, dirname(picked))
    }
  }
}

/** A file name placed in the remembered folder, or the bare name when there is none. */
export function withFolder(folder: string | undefined, name: string): string {
  return folder ? join(folder, name) : name
}
