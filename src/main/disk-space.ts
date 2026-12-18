import { existsSync, statfsSync } from 'fs'
import { dirname, parse, resolve } from 'path'
import { NOT_ENOUGH_SPACE_PREFIX } from '../shared/download-errors'

// Free-space checks before multi-GB downloads and before the pre-migration DB copy.
// Unknown free space (statfs error, unusual file system) never blocks: the write itself still
// fails with ENOSPC, which the download queue treats as a full disk too.

export type StatfsFn = (path: string) => { bavail: number | bigint; bsize: number | bigint }

/** Kept free after a model download so Windows and the library DB still have room. */
export const DOWNLOAD_FREE_SPACE_RESERVE_BYTES = 1024 ** 3
/** Kept free after the pre-migration copy of the library DB. */
export const MIGRATION_FREE_SPACE_RESERVE_BYTES = 64 * 1024 ** 2

function nearestExisting(dir: string): string | null {
  let current = resolve(dir)
  for (;;) {
    if (existsSync(current)) return current
    const parent = dirname(current)
    if (parent === current) return null
    current = parent
  }
}

/** Free bytes for this user on the volume holding `dir` (or its nearest existing parent); null when unknown. */
export function freeSpaceBytes(dir: string, statfs: StatfsFn = statfsSync): number | null {
  try {
    const target = nearestExisting(dir)
    if (!target) return null
    const stats = statfs(target)
    const free = Number(stats.bavail) * Number(stats.bsize)
    return Number.isFinite(free) && free >= 0 ? free : null
  } catch {
    return null
  }
}

/** Drive or share root used to group paths on the same volume. */
function volumeKey(dir: string): string {
  const root = parse(resolve(dir)).root
  return process.platform === 'win32' ? root.toLowerCase() : root
}

function formatSpace(bytes: number): string {
  const gb = bytes / 1024 ** 3
  if (gb >= 1) return `${gb.toFixed(1)} GB`
  return `${Math.max(0, Math.round(bytes / 1024 ** 2))} MB`
}

interface FreeSpaceCheck {
  ok: boolean
  freeBytes: number | null
  requiredBytes: number
  message?: string
  /** The formatted values of `message`, for a reason code. */
  parts?: { root: string; needed: string; reserve: string; free: string }
}

interface FreeSpaceCheckOptions {
  dir: string
  neededBytes: number
  reserveBytes: number
  /** Completes "Not enough free space on D:\ …", for example "to download this model". */
  purpose: string
  /** Extra text after the amounts, for example what the user should do. */
  advice?: string
  statfs?: StatfsFn
  /** Overrides the free-space reading (tests). */
  freeBytes?: number | null
}

export function checkFreeSpace(options: FreeSpaceCheckOptions): FreeSpaceCheck {
  const requiredBytes = Math.max(0, options.neededBytes) + options.reserveBytes
  const freeBytes = options.freeBytes !== undefined ? options.freeBytes : freeSpaceBytes(options.dir, options.statfs)
  if (freeBytes === null || freeBytes >= requiredBytes) return { ok: true, freeBytes, requiredBytes }
  const root = parse(resolve(options.dir)).root || options.dir
  const parts = { root, needed: formatSpace(requiredBytes), reserve: formatSpace(options.reserveBytes), free: formatSpace(freeBytes) }
  return {
    ok: false,
    freeBytes,
    requiredBytes,
    parts,
    message:
      `${NOT_ENOUGH_SPACE_PREFIX} on ${root} ${options.purpose}: needs ${parts.needed} ` +
      `(including a ${parts.reserve} reserve), ${parts.free} free.` +
      (options.advice ? ` ${options.advice}` : '')
  }
}

/**
 * Bytes still to come for downloads in progress, so two parallel downloads cannot both count the same
 * free space. Bytes a download has already written are no longer free, so they are not reserved again.
 */
export class SpaceReservations {
  private entries = new Map<string, { volume: string; bytes: number; received: number }>()

  add(key: string, dir: string, bytes: number): void {
    this.entries.set(key, { volume: volumeKey(dir), bytes: Math.max(0, bytes), received: 0 })
  }

  /** Bytes of this download written so far; a restarted transfer reports from 0 again. */
  setReceived(key: string, received: number): void {
    const entry = this.entries.get(key)
    if (entry) entry.received = Math.max(0, received)
  }

  remove(key: string): void {
    this.entries.delete(key)
  }

  bytesOnVolume(dir: string, exceptKey?: string): number {
    const volume = volumeKey(dir)
    let total = 0
    for (const [key, entry] of this.entries) {
      if (key !== exceptKey && entry.volume === volume) total += Math.max(0, entry.bytes - entry.received)
    }
    return total
  }
}
