import type { WatchRuleTestModel } from '../../../shared/types'

type CardCheck = (m: WatchRuleTestModel) => boolean

export interface BrowseHeaderToggleChecks {
  isAwaiting: CardCheck
  isAwaitingConfirm?: CardCheck
  isSkipped: CardCheck
  hasPolicyTag: CardCheck
  showAwaitingConfirm: boolean
  showSkipped: boolean
  showBlocked: boolean
}

export interface BrowseHeaderToggleAvailability {
  hideOwned: boolean
  hideBanned: boolean
  hideAwaiting: boolean
  showAwaitingConfirm: boolean
  showSkipped: boolean
  showBlocked: boolean
}

/**
 * Whether each Browse header toggle has at least one card. A toggle stops checking cards once it has one, and
 * the walk stops once every toggle has one.
 */
export function browseHeaderToggleAvailability(
  models: readonly WatchRuleTestModel[],
  checks: BrowseHeaderToggleChecks
): BrowseHeaderToggleAvailability {
  let owned = false
  let banned = false
  let awaiting = false
  let awaitingConfirm = checks.showAwaitingConfirm
  let skipped = checks.showSkipped
  let blocked = checks.showBlocked
  for (const m of models) {
    if (owned && banned && awaiting && awaitingConfirm && skipped && blocked) break
    if (!owned && m.inInventory) owned = true
    if (!banned && m.isBanned) banned = true
    if (!awaiting && (m.isAccessChecking || checks.isAwaiting(m))) awaiting = true
    if (!awaitingConfirm && checks.isAwaitingConfirm?.(m)) awaitingConfirm = true
    if (!skipped && checks.isSkipped(m)) skipped = true
    if (!blocked && checks.hasPolicyTag(m)) blocked = true
  }
  return {
    hideOwned: owned,
    hideBanned: banned,
    hideAwaiting: awaiting,
    showAwaitingConfirm: awaitingConfirm,
    showSkipped: skipped,
    showBlocked: blocked
  }
}

/**
 * Missing cards not in the download pipeline yet, and how many of those a Paused / Banned tag holds back – one
 * walk over the cards.
 */
export function browseNotQueuedCounts(
  models: readonly WatchRuleTestModel[],
  isAwaiting: CardCheck,
  pipelineVersionIds: ReadonlySet<number>,
  hasPolicyTag: CardCheck
): { notQueuedMissing: number; blockedBySkipTag: number } {
  let notQueuedMissing = 0
  let blockedBySkipTag = 0
  for (const m of models) {
    if (m.inInventory || m.isBanned || isAwaiting(m) || pipelineVersionIds.has(m.versionId)) continue
    notQueuedMissing++
    if (hasPolicyTag(m)) blockedBySkipTag++
  }
  return { notQueuedMissing, blockedBySkipTag }
}
