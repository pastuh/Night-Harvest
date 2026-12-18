// The error texts IPC handlers throw that a page shows leave main as this frozen
// English (`throw new Error(ipcError(code))`). The renderer gets `Error invoking remote method '<channel>': Error: <text>`
// and shows it in lt / pl (`src/renderer/src/utils/ipc-error.ts`); en shows the error as sent. Do not edit a sentence
// here: en.ts `ipcError.*` must render the same text.
// The same for errors thrown outside `src/main/ipc/*` that reach a page; `{name}` placeholders are
// filled from vars (data such as a path, shown as sent in every language).
import { fill, resolver } from './main-reasons'

export const IPC_ERROR_TEXT = {
  outputFolderForType: 'Set the output folder for this model type in Settings first',
  outputFoldersRequired: 'Set LoRA and Checkpoint folders in Settings first',
  modelForgotten: 'This model was permanently forgotten',
  versionForgotten: 'This model/version was permanently forgotten',
  idsRequired: 'modelId and versionId are required',
  versionOtherModel: 'Version does not belong to the selected model',
  previewArgsRequired: 'versionId and imageUrl are required',
  forgetSelectionRequired: 'A model or version must be selected',
  forgetInProgress: 'Forget is already in progress',
  forgetDriveOffline: 'Cannot forget files on an unavailable drive: {path}',
  deleteFilesFailed: 'Could not delete some files — {details}',
  versionForgottenNoAdd: 'This model/version was forgotten and cannot be added again',
  previewNoModelPath: 'Library record has no model path',
  previewDownloadFailed: 'Could not download the selected preview image',
  networkOffline: 'Network offline — waiting before retrying Civitai',
  modelNoVersionsYet: 'Model {modelId} exists on {domain} but the API returned no versions yet',
  hashVerifyKeyRequired: 'API key required for hash verification'
} as const

export type IpcErrorCode = keyof typeof IPC_ERROR_TEXT
type Vars = Record<string, string | number>

const IPC_WRAPPER_RE = /^Error invoking remote method '[^']+': (?:Error: )?/

/** Main-process producer: the frozen English error text (placeholders filled from vars). */
export function ipcError(code: IpcErrorCode, vars: Vars = {}): string {
  return fill(IPC_ERROR_TEXT[code], vars)
}

/** The text main threw, without the Electron IPC wrapper (trimmed). */
export function ipcErrorInner(message: string): string {
  return message.replace(IPC_WRAPPER_RE, '').trim()
}

const resolveInner = resolver<IpcErrorCode>(IPC_ERROR_TEXT)

/** The code (and placeholder values) of a thrown IPC error (wrapper or not), or null for other text. */
export function resolveIpcError(message: string): { code: IpcErrorCode; vars: Vars } | null {
  return resolveInner(ipcErrorInner(message))
}
