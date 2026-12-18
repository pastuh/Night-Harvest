import { readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'fs'
import { basename, dirname, join, relative as relativePath } from 'path'
import type { ApiKeyCheckResult, ApiKeyStorageMode, CivitaiDomain } from '../shared/types'
import { getApiBase } from '../shared/utils'
import { BACKUP_DIR_NAME, SETTINGS_FILE, SETTINGS_STORE_NAME } from './data-backup'

// The API key at rest. The store file holds a top-level
// `secureApiKey: { scheme, data }` sealed by the OS (Electron safeStorage: DPAPI on Windows, with the wrapping key in
// the profile's "Local State") and `settings.apiKey: ''`. The crypto is injected (`ApiKeyCrypto`), so Node tests use a
// fake and nothing here imports electron. No function logs, returns or throws a key value.

/** Storage switch (default: 'protected'): 'plain' writes a readable key back as plain text at the next start. */
export const API_KEY_STORAGE: ApiKeyStorageMode = 'protected'
/** Switch (default: true): scrub the plain key from app-owned settings copies after a verified protected write. */
export const SCRUB_PLAINTEXT_COPIES = true
export const SECURE_API_KEY_SCHEME = 'safestorage-v1'
/** The app's folder before the rename (bootstrap-user-data.ts); only reported, never modified. */
const LEGACY_USER_DATA_DIR = 'civitai-swarm-downloader'
const USER_DATA_DIR = 'civitai-night-harvest'

export interface ApiKeyCrypto {
  available(): boolean
  encrypt(text: string): Buffer
  decrypt(data: Buffer): string
}

export interface SecureApiKey {
  scheme: typeof SECURE_API_KEY_SCHEME
  data: string
}

type SafeStorageLike = {
  isEncryptionAvailable(): boolean
  encryptString(text: string): Buffer
  decryptString(data: Buffer): string
}

/**
 * Whether Chromium's "Local State" on disk already holds the safeStorage key (`os_crypt.encrypted_key`). Measured:
 * a new key is kept in memory and written about 10 s after start or at `app.quit()`; after
 * `app.exit()` or a crash inside that window a blob sealed with it never opens again.
 */
function localStateHoldsKey(localStateFile: string): boolean {
  try {
    const parsed = JSON.parse(readFileSync(localStateFile, 'utf8')) as { os_crypt?: { encrypted_key?: unknown } }
    const key = parsed?.os_crypt?.encrypted_key
    return typeof key === 'string' && key.length > 0
  } catch {
    return false
  }
}

/**
 * Electron safeStorage as the adapter; only usable after `ready` on Windows. With
 * `localStateFile`, sealing waits until that file holds the key (a fresh profile seals at a later start).
 */
export function createSafeStorageCrypto(safeStorage: SafeStorageLike, options: { localStateFile?: string } = {}): ApiKeyCrypto {
  let keyOnDisk = options.localStateFile === undefined
  return {
    available: () => {
      try {
        if (!safeStorage.isEncryptionAvailable()) return false
      } catch {
        return false
      }
      if (!keyOnDisk && options.localStateFile !== undefined) keyOnDisk = localStateHoldsKey(options.localStateFile)
      return keyOnDisk
    },
    encrypt: (text) => safeStorage.encryptString(text),
    decrypt: (data) => safeStorage.decryptString(data)
  }
}

export function isSecureApiKey(value: unknown): value is SecureApiKey {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  return v.scheme === SECURE_API_KEY_SCHEME && typeof v.data === 'string' && v.data.length > 0
}

/** Seals the key and opens it again; throws (without the value) when the round trip does not give the key back. */
export function sealApiKey(crypto: ApiKeyCrypto, key: string): SecureApiKey {
  const sealed: SecureApiKey = { scheme: SECURE_API_KEY_SCHEME, data: Buffer.from(crypto.encrypt(key)).toString('base64') }
  const opened = openSecureApiKey(crypto, sealed)
  if (opened.kind !== 'ok' || opened.key !== key) throw new Error('The sealed API key did not open to the same key')
  return sealed
}

type OpenedApiKey = { kind: 'ok'; key: string } | { kind: 'unreadable' } | { kind: 'absent' }

/** Never throws: a blob of another account or PC, a corrupted blob or unavailable encryption is `unreadable`. */
export function openSecureApiKey(crypto: ApiKeyCrypto, value: unknown): OpenedApiKey {
  if (value === undefined || value === null) return { kind: 'absent' }
  if (!isSecureApiKey(value)) return { kind: 'unreadable' }
  try {
    const key = crypto.decrypt(Buffer.from(value.data, 'base64'))
    return typeof key === 'string' && key.length > 0 ? { kind: 'ok', key } : { kind: 'unreadable' }
  } catch {
    return { kind: 'unreadable' }
  }
}

/** A JSON string literal after `"apiKey":`, closed, or cut off at the end of a damaged file. */
const API_KEY_VALUE = /("apiKey"\s*:\s*)"((?:[^"\\]|\\.)*)("|$)/g

/** Sets every non-empty `apiKey` string value to `""`; every other byte stays. */
export function scrubApiKeyText(text: string): { text: string; scrubbed: number } {
  let scrubbed = 0
  const out = text.replace(API_KEY_VALUE, (match, head: string, value: string, close: string) => {
    if (value === '') return match
    scrubbed++
    return `${head}"${close === '"' ? '"' : ''}`
  })
  return { text: out, scrubbed }
}

/** The app-owned settings copies under userData: every snapshot's settings file and the `*.broken-*.json` files. */
function settingsCopies(userDataDir: string): string[] {
  const out: string[] = []
  const backups = join(userDataDir, BACKUP_DIR_NAME)
  try {
    for (const entry of readdirSync(backups, { withFileTypes: true })) {
      if (entry.isDirectory()) out.push(join(backups, entry.name, SETTINGS_FILE))
    }
  } catch {
    // No backups folder.
  }
  try {
    for (const name of readdirSync(userDataDir)) {
      if (name.startsWith(`${SETTINGS_STORE_NAME}.broken-`) && name.endsWith('.json')) out.push(join(userDataDir, name))
    }
  } catch {
    // userData not listable: nothing to scrub.
  }
  return out
}

const relative = (root: string, file: string): string => relativePath(root, file).split('\\').join('/')

/**
 * Scrubs the plain key value in the app-owned settings copies; written through a temp file and a rename.
 * Returns relative file names only.
 */
export function scrubPlaintextKeyCopies(userDataDir: string): { scrubbed: string[]; failed: string[] } {
  const scrubbed: string[] = []
  const failed: string[] = []
  for (const file of settingsCopies(userDataDir)) {
    let text: string
    try {
      // latin1 maps every byte to one char and back, so invalid UTF-8 in a damaged copy survives.
      text = readFileSync(file, 'latin1')
    } catch {
      continue
    }
    const result = scrubApiKeyText(text)
    if (result.scrubbed === 0) continue
    const temp = `${file}.scrub-tmp`
    try {
      writeFileSync(temp, result.text, 'latin1')
      renameSync(temp, file)
      scrubbed.push(relative(userDataDir, file))
    } catch {
      try {
        rmSync(temp, { force: true })
      } catch {
        // Nothing to clean up.
      }
      failed.push(relative(userDataDir, file))
    }
  }
  return { scrubbed, failed }
}

/**
 * Whether the pre-rename folder next to userData holds a settings file with a non-empty key (yes/no only; never
 * modified). null when userData is not the default folder (an isolated or fixture profile) or there is no file.
 */
export function legacyCopyHoldsKey(userDataDir: string): boolean | null {
  if (basename(userDataDir) !== USER_DATA_DIR) return null
  let text: string
  try {
    text = readFileSync(join(dirname(userDataDir), LEGACY_USER_DATA_DIR, SETTINGS_FILE), 'utf8')
  } catch {
    return null
  }
  return scrubApiKeyText(text).scrubbed > 0
}

interface ApiKeyCheckOptions {
  apiKey: string
  domain: CivitaiDomain
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

/** Test key: exactly one `/me` request, no retry, no pacing queue; the result never holds the key. */
export async function checkApiKeyOnce(options: ApiKeyCheckOptions): Promise<ApiKeyCheckResult> {
  if (!options.apiKey) return { outcome: 'none' }
  const doFetch = options.fetchImpl ?? fetch
  let res: Response
  try {
    res = await doFetch(`${getApiBase(options.domain)}/me`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${options.apiKey}` },
      signal: AbortSignal.timeout(options.timeoutMs ?? 20_000)
    })
  } catch {
    return { outcome: 'unreachable' }
  }
  const httpStatus = res.status
  if (httpStatus === 401 || httpStatus === 403) return { outcome: 'rejected', httpStatus }
  if (httpStatus === 429) return { outcome: 'limited', httpStatus }
  if (!res.ok) return { outcome: 'error', httpStatus }
  try {
    const me = (await res.json()) as { username?: unknown; tier?: unknown }
    return {
      outcome: 'ok',
      ...(typeof me?.username === 'string' ? { civitaiUsername: me.username } : {}),
      ...(typeof me?.tier === 'string' ? { civitaiUserTier: me.tier } : {})
    }
  } catch {
    return { outcome: 'ok' }
  }
}
