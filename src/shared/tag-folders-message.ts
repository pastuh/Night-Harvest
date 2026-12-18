// The Tag folders progress (`tagFolders:reconcileProgress`, ipc/library-edits)
// leaves main as a code. `message` keeps the frozen English (fallback for an unknown code); `messageMsg` carries the
// code and its values, and the renderer shows the text in the UI language (`src/renderer/src/utils/tag-folders-message.ts`,
// keys `tagFoldersProgress.*`). Do not edit a sentence here: en.ts must render the same text.
// `{name}` is the model name (data). Nothing is stored.

export const TAG_FOLDERS_TEXT = {
  moving: 'Moving tag folders…',
  movingCount: 'Moving tag folders… {current}/{total}',
  movingModel: 'Moving tag folders… {current}/{total} · {name}',
  doneMoved: 'Tag folders: moved {moved}',
  doneMovedSkipped: 'Tag folders: moved {moved}, skipped {skipped}'
} as const

export type TagFoldersCode = keyof typeof TAG_FOLDERS_TEXT

export interface TagFoldersMessage {
  code: TagFoldersCode
  vars?: Record<string, string | number>
}

interface TagFoldersReconcileProgressBase {
  phase: string
  current: number
  total: number
  moved?: number
}

/** `message` never leaves main without its code (and the reverse). */
export type TagFoldersReconcileProgress = TagFoldersReconcileProgressBase & {
  message: string
  messageMsg: TagFoldersMessage
}

function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole))
}

/** The progress line for a code: frozen English in `message`, the code for the renderer in `messageMsg`. */
export function tagFoldersMessage(
  code: TagFoldersCode,
  vars: Record<string, string | number> = {}
): { message: string; messageMsg: TagFoldersMessage } {
  const messageMsg: TagFoldersMessage = { code }
  if (Object.keys(vars).length) messageMsg.vars = { ...vars }
  return { message: fill(TAG_FOLDERS_TEXT[code], vars), messageMsg }
}
