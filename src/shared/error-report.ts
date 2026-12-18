// One shape for errors shown in the error dialogs, written to the file log and copied as diagnostics.

export type ErrorReportSource = 'main' | 'renderer'
export type ErrorReportKind = 'render' | 'error' | 'unhandledrejection' | 'uncaughtException' | 'unhandledRejection'

export interface ErrorReport {
  source: ErrorReportSource
  kind: ErrorReportKind
  message: string
  stack?: string
  /** React component stack (ErrorBoundary only). */
  componentStack?: string
}

export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  platform: string
  arch: string
  osRelease: string
}

export const ERROR_REPORT_LIMITS = { message: 2000, stack: 8000, componentStack: 4000 }

const KINDS: readonly ErrorReportKind[] = ['render', 'error', 'unhandledrejection', 'uncaughtException', 'unhandledRejection']

/** Removes secrets from report text (the main process passes its log redaction). */
type RedactText = (text: string) => string

// A secret cut by a length limit keeps its first characters, which redaction no longer
// recognises. So text is redacted before the cut, and a word cut in the middle is dropped, which also
// covers the renderer, where the key list is not available.
const SEPARATOR = /[\s"'`<>(){},;]/
const TRAILING_WORD = /[^\s"'`<>(){},;]{1,512}$/

function redactSafely(text: string, redact?: RedactText): string {
  if (!redact) return text
  try {
    return redact(text)
  } catch {
    return text
  }
}

/** Redacts, then cuts to `max` characters without keeping part of a word. */
export function capText(text: string, max: number, redact?: RedactText, marker = ' … [truncated]'): string {
  const safe = redactSafely(text, redact)
  if (safe.length <= max) return safe
  const kept = safe.slice(0, max)
  return `${SEPARATOR.test(safe[max]) ? kept : kept.replace(TRAILING_WORD, '').trimEnd()}${marker}`
}

function cap(text: string, max: number, redact?: RedactText): string {
  return capText(text, max, redact)
}

function describe(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}`
  if (typeof value === 'string') return value
  try {
    const json = JSON.stringify(value)
    if (typeof json === 'string') return json
  } catch {
    /* circular or exotic */
  }
  try {
    return String(value)
  } catch {
    return 'Unknown error'
  }
}

export function errorReportFrom(
  source: ErrorReportSource,
  kind: ErrorReportKind,
  error: unknown,
  componentStack?: string | null,
  redact?: RedactText
): ErrorReport {
  const stack = error instanceof Error && typeof error.stack === 'string' ? error.stack : undefined
  const report: ErrorReport = {
    source,
    kind,
    message: cap(describe(error) || 'Unknown error', ERROR_REPORT_LIMITS.message, redact)
  }
  if (stack) report.stack = cap(stack, ERROR_REPORT_LIMITS.stack, redact)
  if (componentStack) report.componentStack = cap(componentStack, ERROR_REPORT_LIMITS.componentStack, redact)
  return report
}

/** Checks a report that came over IPC. `source` is set by the receiver, never taken from the payload. */
export function sanitizeErrorReport(payload: unknown, source: ErrorReportSource, redact?: RedactText): ErrorReport | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const raw = payload as Record<string, unknown>
  const kind = KINDS.includes(raw.kind as ErrorReportKind) ? (raw.kind as ErrorReportKind) : 'error'
  const message = typeof raw.message === 'string' && raw.message.trim() ? raw.message : 'Unknown error'
  const report: ErrorReport = { source, kind, message: cap(message, ERROR_REPORT_LIMITS.message, redact) }
  if (typeof raw.stack === 'string' && raw.stack) report.stack = cap(raw.stack, ERROR_REPORT_LIMITS.stack, redact)
  if (typeof raw.componentStack === 'string' && raw.componentStack) {
    report.componentStack = cap(raw.componentStack, ERROR_REPORT_LIMITS.componentStack, redact)
  }
  return report
}
