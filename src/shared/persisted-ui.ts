// Renderer state kept by main as top-level keys of the settings file,
// next to tagRules (not settings: not in the schema, not on the save path, no scheduler effect).

/**
 * Preserve filters also survives a restart. `false` makes the prefs session-only again: the Settings label says
 * "this session", a stored `viewPrefs` is ignored and removed at the next load, saves write nothing.
 */
export const PERSIST_VIEW_PREFS = true

/** Tag Folders row labels; the key is the pin key of the original Civitai / pool tag (matching stays on the key). */
export type TagDisplayNames = Record<string, string>

// Early access joins as `awaiting`, Incomplete as `incomplete` (additive; an older
// build drops them at its next save).
export const VIEW_PREFS_PAGES = ['library', 'browse', 'missing', 'pending', 'awaiting', 'incomplete'] as const
export type ViewPrefsPage = (typeof VIEW_PREFS_PAGES)[number]
/** Stored as sent; the renderer coerces each page against its defaults when it reads them. */
export type StoredViewPrefs = Partial<Record<ViewPrefsPage, object>>

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Only non-empty string labels; anything else reads as no label. */
export function normalizeTagDisplayNames(raw: unknown): TagDisplayNames {
  const out: TagDisplayNames = {}
  if (!isPlainObject(raw)) return out
  for (const [key, label] of Object.entries(raw)) {
    if (!key || key === '__proto__' || typeof label !== 'string') continue
    const trimmed = label.trim()
    if (trimmed) out[key] = trimmed
  }
  return out
}

/** The stored page entries that are plain objects; `null` when there is nothing usable. */
export function normalizeStoredViewPrefs(raw: unknown): StoredViewPrefs | null {
  if (!isPlainObject(raw)) return null
  const out: StoredViewPrefs = {}
  for (const page of VIEW_PREFS_PAGES) {
    const value = raw[page]
    if (isPlainObject(value)) out[page] = JSON.parse(JSON.stringify(value)) as Record<string, unknown>
  }
  return Object.keys(out).length > 0 ? out : null
}
