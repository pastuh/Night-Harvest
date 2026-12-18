// The tag ban apply status (`HiddenTagApplyProgress.message`, scheduler
// `onTagPolicyChanged`) leaves main as a code. `message` keeps the frozen English (fallback for an unknown code);
// `messageMsg` carries the code and its values, and the renderer shows the text in the UI language
// (`src/renderer/src/utils/tag-apply-message.ts`, keys `tagApply.*`). Do not edit a sentence here: en.ts must render
// the same text. `{tags}` is data (the tag names, joined with ", "). Nothing is stored.

export const TAG_APPLY_TEXT = {
  purging: 'Removing queue items matching: {tags}…',
  scanStart: 'Scanning browse gallery for tag policy ({total} models)…',
  scanning: 'Scanning gallery… {scanned}/{total} · {matched} matched',
  cleanup: 'Removing stale tag skips…',
  refresh: 'Refreshing Browse gallery…',
  doneRemoved: 'Done — removed {tags}',
  doneRemovedQueued: 'Done — removed {tags} · queued {queued}',
  doneBlocked: 'Done — {matched} models for Missing review, {purged} removed from queue',
  doneBlockedStale: 'Done — {matched} models for Missing review, {purged} removed from queue, {stale} stale cleared',
  donePolicy: 'Done — tag policy updated'
} as const

export type TagApplyCode = keyof typeof TAG_APPLY_TEXT

export interface TagApplyMessage {
  code: TagApplyCode
  vars?: Record<string, string | number>
}

/**
 * Either both (a status from main) or neither (the Tags tab's own start state, before main reports): `message` never
 * leaves main without its code.
 */
export type TagApplyMessageFields =
  | { message: string; messageMsg: TagApplyMessage }
  | { message?: undefined; messageMsg?: undefined }

function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole))
}

/** The status for a code: frozen English in `message`, the code for the renderer in `messageMsg`. */
export function tagApplyMessage(
  code: TagApplyCode,
  vars: Record<string, string | number> = {}
): { message: string; messageMsg: TagApplyMessage } {
  const messageMsg: TagApplyMessage = { code }
  if (Object.keys(vars).length) messageMsg.vars = { ...vars }
  return { message: fill(TAG_APPLY_TEXT[code], vars), messageMsg }
}
