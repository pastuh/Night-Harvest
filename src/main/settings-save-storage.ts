interface OutputFolderSettings {
  loraOutputFolder: string
  checkpointOutputFolder: string
}

/**
 * What a settings save does about output storage.
 * - `incomplete`: a folder is empty (first setup or a cleared field). Do not pause.
 * - `draft`: only a folder edited in this save is unreachable (typing, typo). Do not pause.
 * - `pause`: a folder that was not edited is unreachable, so its drive really disappeared.
 * - `ok`: both folders are reachable.
 */
type SettingsSaveStorageDecision =
  | { action: 'ok' }
  | { action: 'incomplete' }
  | { action: 'draft'; message: string }
  | { action: 'pause'; message: string }

/** `describeUnreachable` returns a user message when the folder root is unreachable, else null. */
export function decideSettingsSaveStorage(
  prev: OutputFolderSettings,
  next: OutputFolderSettings,
  describeUnreachable: (folder: string) => string | null
): SettingsSaveStorageDecision {
  const keys = ['loraOutputFolder', 'checkpointOutputFolder'] as const
  if (keys.some((key) => !next[key].trim())) return { action: 'incomplete' }
  let draftMessage: string | null = null
  for (const key of keys) {
    const folder = next[key].trim()
    const message = describeUnreachable(folder)
    if (!message) continue
    if (folder === prev[key].trim()) return { action: 'pause', message }
    draftMessage ??= message
  }
  return draftMessage ? { action: 'draft', message: draftMessage } : { action: 'ok' }
}
