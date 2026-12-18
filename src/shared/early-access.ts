import type { CivitaiClient } from './civitai-client'
import type { CivitaiModel, CivitaiModelVersion, DeferredDownload } from './types'
import type { ClassifiedDownloadFailure } from './download-errors'
import { downloadReason, type DownloadReasonCode } from './download-reasons'
import { isCloudflareOrRateLimitError } from './network-retry'

export interface CivitaiVersionMini {
  checkPermission?: boolean
  requireAuth?: boolean
  earlyAccessEndsAt?: string | null
  availability?: string
  downloadUrls?: string[]
  sfwOnly?: boolean
  additionalResourceCharge?: boolean
  freeTrialLimit?: number | null
  weightsLocked?: boolean
  /**
   * Paid-access gate — usually only present on GET /model-versions/{id}; the mini endpoint
   * omits this field. When `permanent=true` the version stays behind a paywall with no
   * scheduled public unlock; auto-retry must stay off until the user pays Civitai directly.
   */
  paidAccess?: { permanent?: boolean; endsAt?: string | null }
}

export function isVersionEarlyAccess(version: {
  availability?: string
  earlyAccessEndsAt?: string | null
  checkPermission?: boolean
  additionalResourceCharge?: boolean
  paidAccess?: { permanent?: boolean; endsAt?: string | null }
}): boolean {
  return earlyAccessFromMini(version).isEarlyAccess
}

export function isEarlyAccessActive(endsAt: string | null | undefined): boolean {
  if (!endsAt) return false
  return new Date(endsAt).getTime() > Date.now()
}

export function earlyAccessReason(endsAt?: string | null): { reason: string; reasonCode: DownloadReasonCode } {
  // Pay now (Buzz/sub) OR wait until public unlock. Without an unlock time (rare / Private / stale
  // until enrich) only paying remains.
  return downloadReason(endsAt && isEarlyAccessActive(endsAt) ? 'earlyAccessCanWait' : 'earlyAccessPaid')
}

export function formatEarlyAccessReason(endsAt?: string | null): string {
  return earlyAccessReason(endsAt).reason
}

/** True when early access has a future public unlock (can wait instead of paying). */
export function canWaitForDeferredUnlock(
  entry: Pick<DeferredDownload, 'failureKind' | 'earlyAccessEndsAt'>
): boolean {
  return (
    entry.failureKind === 'early_access' &&
    Boolean(entry.earlyAccessEndsAt) &&
    isEarlyAccessActive(entry.earlyAccessEndsAt)
  )
}

function isWaitableEarlyAccess(endsAt?: string | null): boolean {
  return Boolean(endsAt && isEarlyAccessActive(endsAt))
}

/**
 * Browse/Library corner badge: waitable unlock vs paywalled.
 * `keyVersionIds`: deferred rows that are a key / access problem (401, 403 other). Without early access
 * metadata such a row is not "Paid" (label the card by its row, do not guess early access).
 */
export function accessGateBadgeKind(
  model: { isEarlyAccess?: boolean; earlyAccessEndsAt?: string | null; versionId?: number },
  opts?: { awaitingAccess?: boolean; waitVersionIds?: Set<number>; keyVersionIds?: { has(versionId: number): boolean } }
): 'early' | 'paid' | null {
  const versionId = model.versionId ?? 0
  if (versionId > 0 && opts?.waitVersionIds?.has(versionId)) return 'early'
  if (opts?.awaitingAccess) {
    return !model.isEarlyAccess && versionId > 0 && opts.keyVersionIds?.has(versionId) ? null : 'paid'
  }
  if (!model.isEarlyAccess) return null
  return isWaitableEarlyAccess(model.earlyAccessEndsAt) ? 'early' : 'paid'
}

function earlyAccessFromMini(mini: CivitaiVersionMini): {
  isEarlyAccess: boolean
  endsAt?: string
} {
  const avail = mini.availability?.toLowerCase().replace(/[\s_-]/g, '')
  const endsAt = mini.earlyAccessEndsAt ?? undefined
  const endsActive = endsAt && isEarlyAccessActive(endsAt) ? endsAt : undefined

  // `paidAccess.permanent=true` (only present on full version endpoint) → permanent paywall
  // with no scheduled public unlock. `paidAccess.endsAt` may also carry the EA unlock time
  // even when the mini's `earlyAccessEndsAt` is missing.
  const paidPermanent = mini.paidAccess?.permanent === true
  const paidAccessEndsAt = mini.paidAccess?.endsAt ?? undefined
  const paidAccessEndsActive =
    paidAccessEndsAt && isEarlyAccessActive(paidAccessEndsAt) ? paidAccessEndsAt : undefined
  // `paidGate` = real access restriction. `additionalResourceCharge` alone is NOT included —
  // it only marks an extra Buzz cost on a public download and must not be treated as a gate.
  // Past `paidAccess.endsAt` must NOT keep the row forever (that was locking unlocked models).
  const paidGate =
    mini.checkPermission === true || paidPermanent || Boolean(paidAccessEndsActive)

  // Waitable early-access unlock (future endsAt) — gated until this timestamp fires,
  // whether or not an additional Buzz / require-auth gate also applies.
  if (endsActive) {
    return { isEarlyAccess: true, endsAt: endsActive }
  }
  if (paidAccessEndsActive) {
    return { isEarlyAccess: true, endsAt: paidAccessEndsActive }
  }

  // Expired unlock window — if a paid / Buzz / require-auth gate is still set the model is NOT
  // yet public, so the watcher must not re-queue on a 403 that is guaranteed to fail until the
  // user pays. Without a paid gate, treat the model as public again (matches isVersionEarlyAccess).
  if (endsAt && !endsActive) {
    if (paidGate) return { isEarlyAccess: true }
    return { isEarlyAccess: false }
  }

  // No unlock time, but a paid / Buzz / require-auth / permanent-paid-access gate alone —
  // keep the row in Awaiting access. Blind auto-retry without a live API check would 401/403.
  // When the creator clears the gate, enrichDeferredDownloads sees Public and calls onUnlocked
  // so the watcher re-queues automatically.
  if (paidGate) {
    return { isEarlyAccess: true }
  }

  // EarlyAccess availability without endsAt — paid gate without a public unlock timestamp (rare).
  if (avail === 'earlyaccess') {
    return { isEarlyAccess: true, endsAt: endsAt }
  }

  return { isEarlyAccess: false }
}

/** A sparse latest-version search row may carry its access status only on the parent. */
export function modelVersionAccess(model: CivitaiModel, version: CivitaiModelVersion): {
  isEarlyAccess: boolean
  endsAt?: string
} {
  const access = earlyAccessFromMini(version)
  if (access.isEarlyAccess) return access
  const versionHasStatus =
    Boolean(version.availability?.trim()) || version.earlyAccessEndsAt != null ||
    version.paidAccess != null || version.checkPermission != null
  if (!versionHasStatus && model.modelVersions?.[0]?.id === version.id) {
    return earlyAccessFromMini(model)
  }
  return access
}

export async function checkVersionEarlyAccess(
  client: CivitaiClient,
  versionId: number,
  timeoutMs = 8000
): Promise<{ isEarlyAccess: boolean; endsAt?: string }> {
  const timeout = new Promise<{ isEarlyAccess: boolean }>((resolve) => {
    setTimeout(() => resolve({ isEarlyAccess: false }), timeoutMs)
  })
  const check = (async () => {
    const mini = await client.getVersionMini(versionId, { pace: 'interactive' })
    return earlyAccessFromMini(mini)
  })()
  try {
    return await Promise.race([check, timeout])
  } catch {
    return { isEarlyAccess: false }
  }
}

export async function refineDeferredFailure(
  client: CivitaiClient,
  versionId: number,
  classified: ClassifiedDownloadFailure
): Promise<ClassifiedDownloadFailure & { earlyAccessEndsAt?: string }> {
  if (!classified.defer || !classified.kind) return classified
  if (classified.kind !== 'auth' && classified.kind !== 'forbidden') return classified

  try {
    const mini = await client.getVersionMini(versionId, { pace: 'interactive' })
    let ea = earlyAccessFromMini(mini)
    // Mini can omit paidAccess, availability or the unlock deadline. Check the full version
    // before keeping an auth/forbidden failure that could actually be an access gate.
    if (!ea.isEarlyAccess) {
      try {
        const version = await client.getModelVersion(versionId, { pace: 'interactive' })
        ea = earlyAccessFromMini({ ...mini, ...version })
      } catch {
        /* keep mini classification (full version lookup failed) */
      }
    }
    // Upgrade to early_access whenever the API reports any kind of gating — a waitable
    // early-access window (availability or future `endsAt`) OR a paid / Buzz / require-auth /
    // permanent-paid-access gate. `kind=early_access` with no `endsAt` makes
    // `shouldAutoRetryDeferred` return false, so the row sits in Awaiting access instead of
    // cycling 401/403 every watcher tick; the user can still Retry manually once they have
    // paid, and the watcher will pick up real unlock for free once the API clears the gate
    // flags.
    if (ea.isEarlyAccess) {
      return {
        defer: true,
        kind: 'early_access',
        ...earlyAccessReason(ea.endsAt),
        earlyAccessEndsAt: ea.endsAt
      }
    }
  } catch {
    /* keep original auth/forbidden classification */
  }

  return classified
}

/**
 * The Early access page groups its rows: a future unlock to wait for, a key / login refusal (auth,
 * forbidden: checked only when the user presses Retry), and everything else that has no unlock date yet.
 */
export function awaitingAccessGroup(
  entry: Pick<DeferredDownload, 'failureKind' | 'earlyAccessEndsAt'>
): 'wait' | 'buy' | 'key' {
  if (canWaitForDeferredUnlock(entry)) return 'wait'
  return entry.failureKind === 'auth' || entry.failureKind === 'forbidden' ? 'key' : 'buy'
}

/**
 * A passed unlock date is checked a few times, not once and not forever. The first check
 * waits 2 minutes (a PC clock ahead of Civitai, a mini that turns over late), then two rarer ones.
 */
export const EA_CATCH_UP_SLOT_OFFSETS_MS = [2 * 60_000, 30 * 60_000, 6 * 60 * 60_000] as const
export const EA_CATCH_UP_BATCH = 40
export const EA_CATCH_UP_PORTION = 10

/**
 * The check slot an unconfirmed Early access row is due for now, or null. The slots count from the unlock date, or
 * from the epoch `epochMs` (first start of a build with this check) when that is later: an older build's enrich
 * already moved `lastAttemptAt` past many dates without ever confirming one. A row checked after a slot waits for
 * the next one; after the last slot it joins the slow 7-day rotation (`isEarlyAccessRotationDue`).
 */
export function earlyAccessCatchUpSlot(
  row: Pick<DeferredDownload, 'failureKind' | 'earlyAccessEndsAt' | 'accessConfirmedAt' | 'lastAttemptAt'>,
  epochMs: number,
  nowMs: number
): number | null {
  if (row.failureKind !== 'early_access' || row.accessConfirmedAt) return null
  const endsMs = Date.parse(row.earlyAccessEndsAt ?? '')
  if (!Number.isFinite(endsMs) || endsMs > nowMs) return null
  const anchor = Math.max(endsMs, Number.isFinite(epochMs) ? epochMs : 0)
  const lastMs = Date.parse(row.lastAttemptAt ?? '') || 0
  let due: number | null = null
  for (const offset of EA_CATCH_UP_SLOT_OFFSETS_MS) {
    const at = anchor + offset
    if (at <= nowMs && lastMs < at) due = at
  }
  return due
}

/** Due rows, oldest unlock date first, at most `limit`; `isBlocked` rows (banned / forgotten: no write lands) never. */
export function selectEarlyAccessCatchUp<T extends DeferredDownload>(
  rows: T[],
  epochMs: number,
  nowMs: number,
  limit: number,
  isBlocked: (row: T) => boolean = () => false
): T[] {
  return rows
    .filter((row) => earlyAccessCatchUpSlot(row, epochMs, nowMs) !== null && !isBlocked(row))
    .sort((a, b) =>
      earlyAccessCatchUpChecksDone(a, epochMs) - earlyAccessCatchUpChecksDone(b, epochMs) ||
      Date.parse(a.earlyAccessEndsAt ?? '') - Date.parse(b.earlyAccessEndsAt ?? '') || a.versionId - b.versionId)
    .slice(0, Math.max(0, limit))
}

/**
 * Rows the slots never reach again are re-checked slowly instead: a few per pass, each at most once every 7 days.
 */
export const EA_ROTATION_BATCH = 5
export const EA_ROTATION_INTERVAL_MS = 7 * 24 * 60 * 60_000

/**
 * True when an unconfirmed Early access row is due for the slow rotation: it has no usable unlock date (none or
 * unparsable), or its date passed and all its catch-up slots are spent (still locked after them), and its last check
 * is at least 7 days old. A future date waits for its own slots.
 */
export function isEarlyAccessRotationDue(
  row: Pick<DeferredDownload, 'failureKind' | 'earlyAccessEndsAt' | 'accessConfirmedAt' | 'lastAttemptAt'>,
  epochMs: number,
  nowMs: number
): boolean {
  if (row.failureKind !== 'early_access' || row.accessConfirmedAt) return false
  const lastMs = Date.parse(row.lastAttemptAt ?? '') || 0
  const endsMs = Date.parse(row.earlyAccessEndsAt ?? '')
  if (Number.isFinite(endsMs)) {
    if (endsMs > nowMs) return false
    const anchor = Math.max(endsMs, Number.isFinite(epochMs) ? epochMs : 0)
    if (lastMs < anchor + EA_CATCH_UP_SLOT_OFFSETS_MS[EA_CATCH_UP_SLOT_OFFSETS_MS.length - 1]) return false
  }
  return nowMs - lastMs >= EA_ROTATION_INTERVAL_MS
}

/** Rotation-due rows, oldest check first, at most `limit`; `isBlocked` rows never. */
export function selectEarlyAccessRotation<T extends DeferredDownload>(
  rows: T[],
  epochMs: number,
  nowMs: number,
  limit: number,
  isBlocked: (row: T) => boolean = () => false
): T[] {
  return rows
    .filter((row) => isEarlyAccessRotationDue(row, epochMs, nowMs) && !isBlocked(row))
    .sort((a, b) => ((Date.parse(a.lastAttemptAt ?? '') || 0) - (Date.parse(b.lastAttemptAt ?? '') || 0)) || a.versionId - b.versionId)
    .slice(0, Math.max(0, limit))
}

export function isCivitaiNotFoundError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return /\bCivitai API 404\b/.test(msg)
}

/**
 * How a catch-up check failed. `throttled` (429, Cloudflare, no HTTP answer: network / timeout) stops
 * the pass and spends no check; `server` (5xx) stops the pass but moves that row on, so one broken version cannot
 * stall every pass; `refused` (another 4xx) moves the row on and the pass goes on.
 */
export function catchUpErrorKind(err: unknown): 'not_found' | 'throttled' | 'server' | 'refused' {
  const msg = err instanceof Error ? err.message : String(err)
  if (isCivitaiNotFoundError(err)) return 'not_found'
  if (isCloudflareOrRateLimitError(msg)) return 'throttled'
  const status = /\bCivitai API (\d{3})\b/.exec(msg)
  if (!status) return 'throttled'
  return Number(status[1]) >= 500 ? 'server' : 'refused'
}

/** Checks a row already had since its anchor (rows asked fewer times go first). */
export function earlyAccessCatchUpChecksDone(
  row: Pick<DeferredDownload, 'earlyAccessEndsAt' | 'lastAttemptAt'>,
  epochMs: number
): number {
  const anchor = Math.max(Date.parse(row.earlyAccessEndsAt ?? '') || 0, Number.isFinite(epochMs) ? epochMs : 0)
  const lastMs = Date.parse(row.lastAttemptAt ?? '') || 0
  return EA_CATCH_UP_SLOT_OFFSETS_MS.filter((offset) => anchor + offset <= lastMs).length
}

/**
 * Civitai's full version response has no `availability`, and the mini says Public also
 * during early access. An early access row is public once the mini explicitly clears `checkPermission` and the full
 * response explicitly carries `paidAccess` (null or a passed, non-permanent gate; active gates are caught by the caller).
 */
function confirmsEarlyAccessEnded(
  item: Pick<DeferredDownload, 'failureKind'>,
  mini: CivitaiVersionMini,
  fullVersion: CivitaiModelVersion
): boolean {
  const usage = fullVersion.usageControl?.trim().toLowerCase()
  return item.failureKind === 'early_access' && mini.checkPermission === false && mini.weightsLocked !== true &&
    fullVersion.status === 'Published' && (!usage || usage === 'download') &&
    Object.prototype.hasOwnProperty.call(fullVersion, 'paidAccess')
}

export async function enrichDeferredDownloads(
  client: CivitaiClient,
  items: DeferredDownload[],
  persist: (item: DeferredDownload) => void,
  maxChecks = 80,
  /**
   * Called after the full version API confirms a gate is gone and no future deadline remains. Return false when the
   * caller refused the unlock (the row stays in the result; the caller bumps its check time).
   */
  onUnlocked?: (versionId: number, checked: DeferredDownload) => boolean | void,
  options?: {
    /** Set false for metadata-only callers that must not unlock/re-queue rows. */
    allowUnlock?: boolean
    /** Full-version probe budget of this call (default: min(30, max(10, maxChecks / 4))). */
    maxFullVersionProbes?: number
    /** Default true: also fetch Civitai tags for up to 24 rows without tags. */
    backfillTags?: boolean
    /**
     * A Civitai 404 for this version. The row is not persisted here; the caller decides (Missing or
     * a bump). Without it a 404 is skipped like any other error.
     */
    onNotFound?: (item: DeferredDownload) => Promise<void> | void
    /** Any other API error ends the call without persisting that row (unless `onError` says go on). */
    stopOnError?: boolean
    /** With stopOnError: decides per failed row; the caller moves the row on itself. Default 'stop'. */
    onError?: (item: DeferredDownload, err: unknown) => 'stop' | 'continue'
    onStop?: (err: unknown) => void
  }
): Promise<DeferredDownload[]> {
  const allowUnlock = options?.allowUnlock !== false
  // Auth / forbidden rows are checked only when the user presses Retry. Oldest check first.
  const ordered = items
    .filter((item) => item.failureKind === 'early_access')
    .sort((a, b) => (Date.parse(a.lastAttemptAt) || 0) - (Date.parse(b.lastAttemptAt) || 0))

  const byVersion = new Map(items.map((i) => [i.versionId, i]))
  let checks = 0
  // Bound full-version confirmations. A mini response alone never unlocks a deferred row.
  let fullVersionProbes = 0
  const maxFullVersionProbes =
    options?.maxFullVersionProbes ?? Math.min(30, Math.max(10, Math.floor(maxChecks / 4)))
  const stop = (item: DeferredDownload, err: unknown): boolean => {
    if (!options?.stopOnError) return false
    if ((options.onError?.(item, err) ?? 'stop') === 'continue') return false
    options.onStop?.(err)
    return true
  }
  /** True when the call must stop (the not-found follow-up itself was throttled: no answer, no spent check). */
  const handleNotFound = async (item: DeferredDownload): Promise<boolean> => {
    try {
      await options?.onNotFound?.(item)
      return false
    } catch (err) {
      if (!options?.stopOnError) return false
      options.onStop?.(err)
      return true
    }
  }
  for (const item of ordered) {
    // Leave unchecked rows' timestamps untouched so they lead the next maintenance pass.
    if (checks >= maxChecks || fullVersionProbes >= maxFullVersionProbes) break
    checks++
    let mini: CivitaiVersionMini
    try {
      mini = await client.getVersionMini(item.versionId, { pace: 'background' })
    } catch (err) {
      if (isCivitaiNotFoundError(err) && options?.onNotFound) {
        if (await handleNotFound(item)) break
        continue
      }
      if (stop(item, err)) break
      continue
    }
    let ea = earlyAccessFromMini(mini)
    let confirmedPublic = false
    let permanentGate = mini.paidAccess?.permanent === true
    const patch: Partial<DeferredDownload> = {
      additionalResourceCharge: mini.additionalResourceCharge,
      freeTrialLimit: mini.freeTrialLimit ?? undefined,
      // Bump so the next pass rotates to other rows instead of rechecking the same gate.
      lastAttemptAt: new Date().toISOString()
    }
    // A sparse mini response can look public while the full response still carries a
    // future deadline or paid gate. Confirm all access fields before clearing the row.
    // A passed date still gated without a new date asks the full response whether the gate is
    // permanent, so a permanent paywall stops being checked.
    const passedDateStillGated = ea.isEarlyAccess && !ea.endsAt && Boolean(item.earlyAccessEndsAt)
    const needsFullVersion =
      fullVersionProbes < maxFullVersionProbes &&
      (!ea.isEarlyAccess || !(item.baseModel || '').trim() || passedDateStillGated)
    if (needsFullVersion) {
      fullVersionProbes++
      let fullVersion: CivitaiModelVersion | null = null
      try {
        fullVersion = await client.getModelVersion(item.versionId, { pace: 'background' })
      } catch (err) {
        if (isCivitaiNotFoundError(err) && options?.onNotFound) {
          if (await handleNotFound(item)) break
          continue
        }
        if (stop(item, err)) break
        // With stopOnError the caller already moved this row on (onError 'continue'); nothing else is written.
        if (options?.stopOnError) continue
        /* Uncertain access stays deferred; an unavailable lookup is not an unlock. */
      }
      if (fullVersion) {
        if (!ea.isEarlyAccess) {
          ea = earlyAccessFromMini({ ...mini, ...fullVersion })
          confirmedPublic = fullVersion.id === item.versionId && !ea.isEarlyAccess &&
            confirmsEarlyAccessEnded(item, mini, fullVersion)
        }
        if (fullVersion.paidAccess?.permanent === true) permanentGate = true
        const bm = fullVersion.baseModel?.trim()
        if (bm && !(item.baseModel || '').trim()) {
          patch.baseModel = bm
        }
      }
    }
    if (ea.isEarlyAccess) {
      const next = {
        ...item,
        ...patch,
        failureKind: 'early_access' as const,
        accessConfirmedAt: undefined,
        reason: formatEarlyAccessReason(ea.endsAt),
        // A permanent paywall has no unlock date to wait for: drop the passed one.
        earlyAccessEndsAt: ea.endsAt ?? (permanentGate ? undefined : item.earlyAccessEndsAt)
      }
      persist(next)
      byVersion.set(item.versionId, next)
    } else if (allowUnlock && confirmedPublic) {
      // Public again (or never gated) — drop stale Waiting row; caller may re-queue.
      if (onUnlocked?.(item.versionId, item) !== false) byVersion.delete(item.versionId)
    } else {
      // Unconfirmed or metadata-only: retain the gate and rotate to another row next pass.
      const next = { ...item, ...patch }
      persist(next)
      byVersion.set(item.versionId, next)
    }
  }

  // Backfill Civitai tags for older deferred rows (plan Tag folders before download).
  let tagFetches = 0
  const maxTagFetches = options?.backfillTags === false ? 0 : 24
  for (const item of byVersion.values()) {
    if (tagFetches >= maxTagFetches) break
    if (item.civitaiTags && item.civitaiTags.length > 0) continue
    if (item.modelId <= 0) continue
    tagFetches++
    try {
      const model = await client.getModel(item.modelId, { pace: 'background' })
      const tags = model.tags ?? []
      if (!tags.length) continue
      const next = { ...item, civitaiTags: tags, modelName: model.name || item.modelName }
      persist(next)
      byVersion.set(item.versionId, next)
    } catch {
      /* skip */
    }
  }

  return items.map((i) => byVersion.get(i.versionId)).filter((i): i is DeferredDownload => Boolean(i))
}

/** Interrupted transfers may be retried from the strip; access gates belong in Early access. */
export function shouldShowDeferredInDownloadStrip(
  entry: Pick<DeferredDownload, 'failureKind' | 'earlyAccessEndsAt'>
): boolean {
  return entry.failureKind === 'interrupted' && !isEarlyAccessActive(entry.earlyAccessEndsAt)
}
