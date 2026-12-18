import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'fs'
import { join } from 'path'
import { formatWithOptions } from 'util'

/**
 * Persistent main-process log with redaction before every write.
 * Kept free of Electron imports so it can be tested in plain Node.
 */

export type FileLogLevel = 'info' | 'warn' | 'error'

export const REDACTED = '[REDACTED]'
export const LOG_FILE = 'main.log'
const LOG_MAX_BYTES = 1024 * 1024
/** Rotated files kept next to main.log (main.1.log is the newest). */
const LOG_FILES_KEPT = 3
const LOG_MAX_ENTRY_CHARS = 16_000

const MIN_SECRET_LENGTH = 6
const SENSITIVE_NAME = /sig|token|auth|key|cred|policy|verify|secret|pass|session|cookie/i
const QUERY_PARAM = /(&amp;|%26|%3F|[?&;])([^=&\s"'<>#?%]+)(=|%3D)((?:(?!%26)[^&\s"'<>#])*)/gi
const BEARER = /\bBearer\s+(?!\[REDACTED\])[A-Za-z0-9._~+/=-]+/gi
const HEADER_FIELD = /\b(authorization|proxy-authorization|x-api-key|cookie|set-cookie)(["']?\s*[:=]\s*["']?)(?!\[REDACTED\])([^"'\r\n,}&]+)/gi
const NAMED_FIELD =
  /(["']?)(api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|secret)\1(\s*[:=]\s*)(?!["']?\[REDACTED\])("[^"]*"|'[^']*'|[^\s,;&}\]]+)/gi
const URL_USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)[^/\s@"'<>]+@/gi

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Removes the given secrets, Authorization/Bearer values and signed-URL tokens from `text`. */
export function redactLogText(text: string, secrets: readonly string[] = []): string {
  let out = text
  for (const raw of secrets) {
    const secret = typeof raw === 'string' ? raw.trim() : ''
    if (secret.length < MIN_SECRET_LENGTH) continue
    for (const form of new Set([secret, encodeURIComponent(secret)])) {
      out = out.replace(new RegExp(escapeRegExp(form), 'g'), REDACTED)
    }
  }
  out = out.replace(URL_USERINFO, `$1${REDACTED}@`)
  out = out.replace(QUERY_PARAM, (match, sep: string, name: string, eq: string) =>
    SENSITIVE_NAME.test(name) ? `${sep}${name}${eq}${REDACTED}` : match
  )
  out = out.replace(BEARER, `Bearer ${REDACTED}`)
  out = out.replace(HEADER_FIELD, `$1$2${REDACTED}`)
  out = out.replace(NAMED_FIELD, (_m, quote: string, name: string, sep: string, value: string) => {
    const q = value.startsWith('"') ? '"' : value.startsWith("'") ? "'" : ''
    return `${quote}${name}${quote}${sep}${q}${REDACTED}${q}`
  })
  return out
}

/** console-style formatting: errors keep their stack, objects are shown one level deep per line. */
export function formatLogArgs(args: readonly unknown[]): string {
  try {
    // No inspect string cut: a cut key would no longer match the secret. Entries are cut after redaction.
    return formatWithOptions({ depth: 4, breakLength: Infinity, maxStringLength: Infinity }, ...args)
  } catch {
    return args.map((a) => { try { return String(a) } catch { return '[unprintable]' } }).join(' ')
  }
}

interface FileLoggerOptions {
  dir: string
  fileName?: string
  maxBytes?: number
  keep?: number
  maxEntryChars?: number
  now?: () => Date
  /** Current secrets to remove (the API key). Read on every write; failures fall back to the last list. */
  secrets?: () => readonly string[]
}

interface FileLogger {
  readonly dir: string
  readonly file: string
  write(level: FileLogLevel, source: string, message: string): void
}

export function createFileLogger(options: FileLoggerOptions): FileLogger {
  const dir = options.dir
  const fileName = options.fileName ?? LOG_FILE
  const file = join(dir, fileName)
  const maxBytes = options.maxBytes ?? LOG_MAX_BYTES
  const keep = Math.max(0, options.keep ?? LOG_FILES_KEPT)
  const maxEntryChars = options.maxEntryChars ?? LOG_MAX_ENTRY_CHARS
  const now = options.now ?? (() => new Date())
  const stem = fileName.replace(/\.log$/i, '')
  const rotated = (n: number): string => join(dir, `${stem}.${n}.log`)

  let size: number | null = null
  let lastSecrets: readonly string[] = []
  let writing = false

  const currentSecrets = (): readonly string[] => {
    if (writing || !options.secrets) return lastSecrets
    writing = true
    try {
      const list = options.secrets()
      if (Array.isArray(list)) lastSecrets = list.filter((s) => typeof s === 'string')
    } catch {
      /* keep the last known list */
    } finally {
      writing = false
    }
    return lastSecrets
  }

  const rotate = (): void => {
    if (keep === 0) {
      rmSync(file, { force: true })
    } else {
      rmSync(rotated(keep), { force: true })
      for (let n = keep - 1; n >= 1; n--) {
        if (existsSync(rotated(n))) renameSync(rotated(n), rotated(n + 1))
      }
      renameSync(file, rotated(1))
    }
    size = 0
  }

  const formatEntry = (level: FileLogLevel, source: string, message: string): string => {
    let text = redactLogText(String(message), currentSecrets())
    if (text.length > maxEntryChars) text = `${text.slice(0, maxEntryChars)} … [truncated]`
    const body = text.replace(/\r?\n/g, '\n    ')
    return `${now().toISOString()} [${level.toUpperCase()}] [${redactLogText(source)}] ${body}\n`
  }

  return {
    dir,
    file,
    write(level, source, message) {
      try {
        const entry = formatEntry(level, source, message)
        const bytes = Buffer.byteLength(entry)
        if (size === null) {
          mkdirSync(dir, { recursive: true })
          size = existsSync(file) ? statSync(file).size : 0
        }
        if (size > 0 && size + bytes > maxBytes) rotate()
        appendFileSync(file, entry)
        size += bytes
      } catch {
        // A log must never break the app. Re-read the size next time in case the file changed.
        size = null
      }
    }
  }
}

type ConsoleLike = Pick<Console, 'warn' | 'error'>

/** Copies console.warn/error into the file log; the original methods still run. Returns a restore function. */
export function captureConsole(logger: FileLogger, target: ConsoleLike = console): () => void {
  const original = { warn: target.warn, error: target.error }
  target.warn = (...args: unknown[]) => {
    logger.write('warn', 'console', formatLogArgs(args))
    original.warn.apply(target, args)
  }
  target.error = (...args: unknown[]) => {
    logger.write('error', 'console', formatLogArgs(args))
    original.error.apply(target, args)
  }
  return () => {
    target.warn = original.warn
    target.error = original.error
  }
}

let active: FileLogger | null = null
let restoreConsole: (() => void) | null = null
let secretsProvider: () => readonly string[] = () => []

/** Late-bound so the bootstrap can install the log before the settings store may be imported. */
export function setLogSecretsProvider(provider: () => readonly string[]): void {
  secretsProvider = provider
}

export function installFileLog(
  options: Omit<FileLoggerOptions, 'secrets'> & { console?: ConsoleLike }
): FileLogger {
  uninstallFileLog()
  const { console: target, ...rest } = options
  const logger = createFileLogger({ ...rest, secrets: () => secretsProvider() })
  active = logger
  restoreConsole = captureConsole(logger, target ?? console)
  return logger
}

export function uninstallFileLog(): void {
  restoreConsole?.()
  restoreConsole = null
  active = null
}

/** Writes to the installed file log; a no-op before installFileLog. */
export function fileLog(level: FileLogLevel, source: string, ...args: unknown[]): void {
  active?.write(level, source, formatLogArgs(args))
}

export function logFolder(): string | null {
  return active?.dir ?? null
}

export function logFilePath(): string | null {
  return active?.file ?? null
}

/** The secrets the file log removes; also used for "Copy diagnostics". */
export function logSecrets(): readonly string[] {
  try {
    const list = secretsProvider()
    return Array.isArray(list) ? list.filter((s) => typeof s === 'string') : []
  } catch {
    return []
  }
}
