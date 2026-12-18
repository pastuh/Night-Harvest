import { closeSync, fstatSync, openSync, readSync } from 'fs'
import type { AppInfo, ErrorReport } from '../shared/error-report'
import { sanitizeErrorReport } from '../shared/error-report'
import type { FileLogLevel } from './file-log'
import { redactLogText } from './file-log'

// The text behind "Copy diagnostics" and the renderer-error path into the file log.
// No Electron imports, so it runs in plain Node tests.

const LOG_TAIL_LINES = 80
const LOG_TAIL_BYTES = 64 * 1024
const RECENT_ERRORS_KEPT = 5

/** The last `maxLines` lines of the log, reading at most `maxBytes` from its end. '' when unreadable. */
export function readLogTail(file: string, maxLines = LOG_TAIL_LINES, maxBytes = LOG_TAIL_BYTES): string {
  let fd: number | null = null
  try {
    fd = openSync(file, 'r')
    const size = fstatSync(fd).size
    const length = Math.min(size, maxBytes)
    const buffer = Buffer.alloc(length)
    readSync(fd, buffer, 0, length, size - length)
    let lines = buffer.toString('utf8').split(/\r?\n/)
    if (length < size) lines = lines.slice(1) // the first line was cut by the byte limit
    while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
    return lines.slice(-maxLines).join('\n')
  } catch {
    return ''
  } finally {
    if (fd !== null) {
      try { closeSync(fd) } catch { /* ignore */ }
    }
  }
}

function indent(text: string): string {
  return text.replace(/\r?\n/g, '\n    ')
}

/** One error as log text: message, stack and component stack. */
function formatErrorReport(report: ErrorReport): string {
  const parts = [report.message]
  if (report.stack && report.stack !== report.message) parts.push(report.stack)
  if (report.componentStack) parts.push(`Component stack:${report.componentStack.startsWith('\n') ? '' : '\n'}${report.componentStack}`)
  return parts.join('\n')
}

interface DiagnosticsInput {
  app: AppInfo
  now: Date
  errors: readonly ErrorReport[]
  logFile: string | null
  logTail: string
  secrets: readonly string[]
}

/** Plain text for a bug report. Everything goes through the same redaction as the file log. */
export function buildDiagnosticsReport(input: DiagnosticsInput): string {
  const { app } = input
  const lines = [
    `${app.name} ${app.version}`,
    `Electron ${app.electron} · Chrome ${app.chrome} · Node ${app.node}`,
    `OS: ${app.platform} ${app.arch} ${app.osRelease}`,
    `Time: ${input.now.toISOString()}`,
    ''
  ]
  if (input.errors.length === 0) {
    lines.push('Errors: No error was recorded in this session.')
  } else {
    lines.push(`Errors (${input.errors.length}, oldest first):`)
    input.errors.forEach((error, i) => {
      lines.push(`${i + 1}. [${error.source}:${error.kind}] ${indent(formatErrorReport(error))}`)
    })
  }
  lines.push('', `Log file: ${input.logFile ?? 'not available'}`)
  if (input.logTail) lines.push('Last log lines:', input.logTail)
  return redactLogText(lines.join('\n'), input.secrets)
}

interface RecentErrors {
  add(report: ErrorReport): void
  list(): ErrorReport[]
  /** The recent errors plus `extra`, unless the same error is already among them. */
  with(extra: ErrorReport | null | undefined): ErrorReport[]
}

const sameError = (a: ErrorReport, b: ErrorReport): boolean =>
  a.source === b.source && a.kind === b.kind && a.message === b.message && (a.stack ?? '') === (b.stack ?? '')

export function createRecentErrors(keep = RECENT_ERRORS_KEPT): RecentErrors {
  const items: ErrorReport[] = []
  return {
    add(report) {
      items.push(report)
      while (items.length > keep) items.shift()
    },
    list: () => [...items],
    with(extra) {
      if (!extra || items.some((item) => sameError(item, extra))) return [...items]
      return [...items, extra]
    }
  }
}

interface RendererErrorSinkOptions {
  write: (level: FileLogLevel, source: string, message: string) => void
  /** Called with every accepted report (for "Copy diagnostics"). */
  remember?: (report: ErrorReport) => void
  /** Applied before the report is capped. */
  redact?: (text: string) => string
  now?: () => number
  limit?: number
  windowMs?: number
}

/** Accepts renderer reports from IPC: checks and caps them, rate limits a flood, writes them to the file log. */
export function createRendererErrorSink(options: RendererErrorSinkOptions): (payload: unknown) => void {
  const now = options.now ?? (() => Date.now())
  const limit = options.limit ?? 20
  const windowMs = options.windowMs ?? 60_000
  let windowStart = -Infinity
  let count = 0
  let dropped = 0
  return (payload) => {
    const report = sanitizeErrorReport(payload, 'renderer', options.redact)
    if (!report) return
    const t = now()
    if (t - windowStart >= windowMs) {
      windowStart = t
      count = 0
    }
    if (count >= limit) {
      dropped++
      return
    }
    count++
    options.remember?.(report)
    let text = formatErrorReport(report)
    if (dropped > 0) {
      text += `\n(${dropped} renderer errors were not logged: more than ${limit} per ${Math.round(windowMs / 1000)} s)`
      dropped = 0
    }
    options.write('error', `renderer:${report.kind}`, text)
  }
}
