import type {
  MaintenanceJobKind,
  MaintenanceLastResult,
  MaintenanceRunning,
  MismatchRequeueOutcome,
  SlugSyncResult
} from '../../../shared/maintenance'
import type { LibraryHashVerifyResult, VideoPreviewSyncResult } from '../../../shared/types'
import { domainLabel } from '../../../shared/utils'
import type { TranslateFn } from '../i18n/context'
import { modelNameText } from './civitai-labels'

/** Every text of the Settings maintenance actions goes through i18n. */
export function maintenanceJobLabel(t: TranslateFn, kind: MaintenanceJobKind): string {
  switch (kind) {
    case 'sync':
      return t('settings.maintenance.jobSync')
    case 'rename':
      return t('settings.maintenance.jobRename')
    case 'hashVerify':
      return t('settings.maintenance.jobHashVerify')
    case 'videoSync':
      return t('settings.maintenance.jobVideoSync')
  }
}

export function maintenanceBusyText(t: TranslateFn, kind: MaintenanceJobKind): string {
  return t('settings.maintenance.busy', { job: maintenanceJobLabel(t, kind) })
}

export function maintenanceProgressText(t: TranslateFn, running: MaintenanceRunning): string | null {
  const p = running.progress
  if (!p) return null
  if (running.kind === 'hashVerify') {
    return p.phase === 'hashing'
      ? t('settings.maintenance.hashPhaseHashing', { current: p.current, total: p.total })
      : t('settings.maintenance.hashPhaseApi', { current: p.current, total: p.total })
  }
  return t('settings.maintenance.progress', { current: p.current, total: p.total })
}

const errorsNote = (t: TranslateFn, count: number): string =>
  count > 0 ? ` · ${t('settings.maintenance.errorCount', { count })}` : ''

/** Status line first (failed / cancelled where), then the job's own summary. */
export function maintenanceLastText<R>(
  t: TranslateFn,
  last: MaintenanceLastResult<R> | undefined,
  describe: (result: R) => string
): string | null {
  if (!last) return null
  if (last.status === 'failed') return t('settings.maintenance.failed', { message: last.error ?? '?' })
  const body = last.result !== undefined ? describe(last.result) : ''
  if (last.status !== 'cancelled') return body || null
  const stop = last.stoppedAt
    ? t('settings.maintenance.cancelledAt', { current: last.stoppedAt.current, total: last.stoppedAt.total, name: modelNameText(last.stoppedAt.modelName, t) })
    : t('settings.maintenance.cancelledEarly')
  return body ? `${stop}\n${body}` : stop
}

export function renameResultText(t: TranslateFn, result: SlugSyncResult, formatLabel: string): string {
  const notes =
    errorsNote(t, result.errors.length) +
    (result.repaired > 0 ? ` · ${t('settings.notes.slugSyncRepaired', { repaired: result.repaired })}` : '') +
    (result.skipped > 0 ? ` · ${t('settings.notes.slugSyncSkipped', { skipped: result.skipped })}` : '')
  let text = t('settings.notes.slugSyncDone', {
    format: formatLabel,
    renamed: result.renamed,
    matched: result.matched,
    failed: result.failed,
    errors: notes
  })
  if (result.samples.length > 0 && result.renamed > 0) {
    text += `\n${result.samples.map((s) => `${s.from} → ${s.to}`).join('\n')}`
  }
  if (result.errors.length > 0) {
    text += `\n${result.errors.slice(0, 5).join('\n')}`
    if (result.errors.length > 5) text += `\n${t('settings.maintenance.moreErrors', { count: result.errors.length - 5 })}`
  }
  return text
}

export function hashResultText(t: TranslateFn, result: LibraryHashVerifyResult): string {
  const domains = result.apiDomains.length > 0 ? result.apiDomains.map((d) => domainLabel(d)).join(', ') : '—'
  let text =
    t('settings.maintenance.hashDone', {
      hashed: result.hashed,
      checked: result.checked,
      domains,
      matched: result.matched,
      mismatched: result.mismatched,
      unknown: result.unknownOnCivitai
    }) + errorsNote(t, result.errors.length)
  if (result.cursor?.restarted) text += `\n${t('settings.maintenance.hashRestarted')}`
  return text
}

export function videoSyncResultText(t: TranslateFn, result: VideoPreviewSyncResult): string {
  let text = t('settings.notes.videoPreviewSyncDone', {
    checked: result.checked,
    withVideo: result.withVideo,
    withoutVideo: result.withoutVideo
  })
  if (result.pending > 0) text += ` · ${t('settings.notes.videoPreviewSyncPending', { count: result.pending })}`
  return text + errorsNote(t, result.errors.length)
}

export function hashCursorText(t: TranslateFn, cursor: { checked: number; total: number }): string {
  if (cursor.total <= 0 || cursor.checked <= 0) return t('settings.maintenance.hashCursorNone')
  if (cursor.checked >= cursor.total) return t('settings.maintenance.hashCursorDone', { total: cursor.total })
  return t('settings.maintenance.hashCursor', { checked: cursor.checked, total: cursor.total })
}

export function redownloadOutcomeText(t: TranslateFn, outcome: MismatchRequeueOutcome): string {
  switch (outcome.status) {
    case 'queued':
      return t('settings.maintenance.redownloadQueued')
    case 'notQueued':
      return t('settings.maintenance.redownloadNotQueued')
    case 'notQueuedKept':
      return t('settings.maintenance.redownloadNotQueuedKept', { path: outcome.copyPath })
    case 'busy':
      return t('settings.maintenance.redownloadBusy')
    case 'gone':
      return t('settings.maintenance.redownloadGone')
    case 'blocked':
      return t('settings.maintenance.redownloadBlocked')
    case 'moveFailed':
      return t('settings.maintenance.redownloadMoveFailed', { message: outcome.message })
  }
}
