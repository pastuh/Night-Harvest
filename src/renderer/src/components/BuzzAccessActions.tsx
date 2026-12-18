import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { intlLocale } from '../../../shared/locale'
import type { AccessAttemptRequest } from '../../../shared/types'
import { useI18n, type MessageKey, type TranslateFn } from '../i18n/context'
import { downloadReasonText } from '../utils/download-reason'
import { getQueueRateLimitedUntil, subscribeDownloadQueue } from '../utils/download-queue-store'
import { isAppHidden } from '../utils/app-visibility'
import {
  BUZZ_RETRY_AFTER_REFUSAL_MS,
  deriveBuzzView,
  getBuzzEntry,
  markSentToBrowser,
  queueItemsForVersion,
  queueItemsKey,
  requestBuzzAccess,
  subscribeBuzzAccess,
  type BuzzNote
} from '../utils/buzz-access-store'

interface Props {
  /** One version only: there is no bulk access action. */
  request: AccessAttemptRequest
  /** This version on Civitai, opened in the user's browser for `Buy on Civitai`. */
  pageUrl: string
  /** Advertised unlock time, for the not unlocked line when the 403 named none. */
  earlyAccessEndsAt?: string
  /** Civitai username of the API key (cached from GET /me); unknown -> "the account of your API key". */
  civitaiUser?: string
  onOpenSettings?: () => void
  variant?: 'row' | 'card'
  /** Shown instead when another queue item (a normal download) owns this version. */
  fallback?: ReactNode
}

type FocusTarget = 'access' | 'cancel' | null

/** The key glyph of `I have access` (inline stroke SVG like the card badges; decorative). */
function KeyIcon() {
  return (
    <svg className="buzz-access-btn-icon" viewBox="0 0 16 16" width="12" height="12" aria-hidden>
      <circle cx="5.25" cy="10.75" r="2.75" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M7.2 8.8 13 3m-2.3 2.3 1.6 1.6M9.2 6.8l1.3 1.3" fill="none" stroke="currentColor" strokeWidth="1.4"
        strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function formatWait(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  return minutes > 0 ? `${minutes}:${String(seconds % 60).padStart(2, '0')}` : `${seconds} s`
}

function noteText(t: TranslateFn, note: BuzzNote, now: number): string {
  if (note.kind === 'error') return t('buzz.noteError')
  if (note.kind === 'throttled') return t('buzz.noteThrottled', { seconds: Math.max(1, Math.ceil((note.until - now) / 1000)) })
  if (note.kind === 'stopped') {
    const keys: Partial<Record<typeof note.reason, MessageKey>> = {
      paused: 'buzz.stoppedPaused',
      limited: 'buzz.stoppedLimited',
      disk_full: 'buzz.stoppedDiskFull',
      unavailable: 'buzz.stoppedUnavailable',
      removed: 'buzz.stoppedRemoved',
      skipped: 'buzz.stoppedSkipped'
    }
    const key = keys[note.reason]
    return key ? t(key) : ''
  }
  const keys: Record<typeof note.reason, MessageKey> = {
    invalid: 'buzz.noteInvalid',
    no_key: 'buzz.noteNoKey',
    no_folder: 'buzz.noteNoFolder',
    legacy_path: 'buzz.noteLegacyPath',
    busy: 'buzz.noteBusy',
    in_library: 'buzz.noteInLibrary',
    blocked: 'buzz.noteBlocked',
    forgotten: 'buzz.noteForgotten',
    too_many_waiting: 'buzz.noteTooManyWaiting'
  }
  return t(keys[note.reason])
}

/** The access states for one early access / paid version; a normal queue item owning it stays with the host. */
export function BuzzAccessActions({
  request,
  pageUrl,
  earlyAccessEndsAt,
  civitaiUser,
  onOpenSettings,
  variant = 'row',
  fallback = null
}: Props) {
  const { t, locale } = useI18n()
  const versionId = request.versionId
  const entry = useSyncExternalStore(subscribeBuzzAccess, () => getBuzzEntry(versionId))
  // The queue-wide wait after a 429 gates every version; `Try now` in the banner ends it.
  const limitedUntil = useSyncExternalStore(subscribeDownloadQueue, getQueueRateLimitedUntil)
  useSyncExternalStore(subscribeDownloadQueue, () => queueItemsKey(versionId))
  const view = deriveBuzzView(entry, queueItemsForVersion(versionId))
  const hintId = useId()
  const lockedId = useId()
  const accessRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const focusTarget = useRef<FocusTarget>(null)

  const note = entry?.note
  const retryAfterRefusal = view.state === 'not_unlocked' ? (entry?.startedAt ?? 0) + BUZZ_RETRY_AFTER_REFUSAL_MS : 0
  const gateUntil = Math.max(limitedUntil, note?.kind === 'throttled' ? note.until : 0, retryAfterRefusal)
  const [now, setNow] = useState(() => Date.now())
  const ticking = gateUntil > now
  useEffect(() => {
    if (!ticking) return
    // No countdown re-render while the window is hidden (the next tick after a show catches up).
    const timer = setInterval(() => {
      if (!isAppHidden()) setNow(Date.now())
    }, 1000)
    return () => clearInterval(timer)
  }, [ticking])
  useEffect(() => {
    if (gateUntil > Date.now()) setNow(Date.now())
  }, [gateUntil])

  // Keep keyboard focus on the action that replaced the one just pressed.
  useEffect(() => {
    const target = focusTarget.current
    if (!target) return
    const node = target === 'cancel' ? cancelRef.current : accessRef.current
    if (node) {
      node.focus()
      focusTarget.current = null
    }
  })

  if (view.state === 'queue') return <>{fallback}</>

  const user = civitaiUser?.trim()
  const withUser = (key: MessageKey, noUserKey: MessageKey) => (user ? t(key, { user }) : t(noUserKey))
  const gated = gateUntil > now
  const gateLabel = (label: string) => (gated ? t('buzz.gatedLabel', { label, countdown: formatWait(gateUntil - now) }) : label)

  const ask = () => {
    if (gated) return
    focusTarget.current = 'cancel'
    void requestBuzzAccess(request)
  }
  const buy = () => {
    focusTarget.current = 'access'
    markSentToBrowser(versionId)
    void window.api.openExternal(pageUrl)
  }
  const cancel = () => {
    focusTarget.current = 'access'
    void window.api.cancelDownload(versionId)
  }

  // `locked` has no visible line and no icon (every host shows the paid / Early access badge). Its sentence
  // stays reachable without hover: visually hidden in the live status line, described-by on both buttons, Buy title.
  const lockedText = view.state === 'locked' ? withUser('buzz.lineLocked', 'buzz.lineLockedNoUser') : ''
  // A card's narrow row shows the short `Buy`; its accessible name and tooltip keep `Buy on Civitai`
  // (the name contains the visible word). The wide Model details row keeps the full label.
  const shortBuy = variant === 'card'
  const buyButton = (primary: boolean) => (
    <button
      type="button"
      className={`btn-sm${primary ? ' primary' : ''}`}
      title={[lockedText, shortBuy ? t('buzz.buyOnCivitai') : '', t('buzz.buyHint')].filter(Boolean).join('\n')}
      aria-label={shortBuy ? t('buzz.buyOnCivitai') : undefined}
      aria-describedby={lockedText ? lockedId : undefined}
      onClick={buy}
    >
      {shortBuy ? t('buzz.buy') : t('buzz.buyOnCivitai')}
    </button>
  )
  // `I have access` carries a key icon; beside a primary `Buy on Civitai` it is the bordered secondary.
  const accessButton = (primary: boolean, label?: string) => (
    <button
      ref={accessRef}
      type="button"
      className={`btn-sm buzz-access-btn${primary ? ' primary' : ' buzz-access-secondary'}`}
      title={withUser('buzz.downloadWithAccessHint', 'buzz.downloadWithAccessHintNoUser')}
      aria-describedby={lockedText ? `${lockedId} ${hintId}` : hintId}
      aria-disabled={gated || undefined}
      data-buzz-action="access"
      onClick={ask}
    >
      {label === undefined ? <KeyIcon /> : null}
      {gateLabel(label ?? t('buzz.downloadWithAccess'))}
    </button>
  )
  const cancelButton = (
    <button ref={cancelRef} type="button" className="btn-sm" onClick={cancel} data-buzz-action="cancel">
      {t('buzz.cancel')}
    </button>
  )

  let line = ''
  let tag = ''
  let actions: ReactNode = null
  let busy = false
  const deadline = entry?.deadline ?? earlyAccessEndsAt
  const freeOn = deadline && Date.parse(deadline) > now
    ? t('buzz.freeOn', { date: new Date(deadline).toLocaleDateString(intlLocale(locale, 'en-US')) })
    : ''

  switch (view.state) {
    case 'locked':
      actions = <>{buyButton(true)}{accessButton(false)}</>
      break
    case 'sent':
      line = withUser('buzz.lineSent', 'buzz.lineSentNoUser')
      actions = (
        <>
          {accessButton(true)}
          <button type="button" className="btn-sm" title={t('buzz.buyHint')} onClick={buy}>
            {t('buzz.openCivitaiAgain')}
          </button>
        </>
      )
      break
    case 'waiting':
    case 'asking':
      busy = true
      line = view.state === 'waiting' ? t('buzz.lineWaiting') : t('buzz.lineAsking')
      actions = (
        <>
          <button type="button" className="btn-sm primary" aria-disabled="true" tabIndex={-1} data-buzz-action="asking">
            <span className="buzz-access-spinner" aria-hidden />
            {t('buzz.downloadWithAccess')}
          </button>
          {cancelButton}
        </>
      )
      break
    case 'not_unlocked':
      line = [withUser('buzz.lineNotUnlocked', 'buzz.lineNotUnlockedNoUser'), freeOn].filter(Boolean).join(' ')
      actions = <>{buyButton(true)}{accessButton(false, t('buzz.tryAgain'))}</>
      break
    case 'key':
      line = t('buzz.lineKey')
      // No secondary action here; `Try again` lets a fixed key be used in this session (main throttle still applies).
      actions = (
        <>
          {onOpenSettings ? (
            <button type="button" className="btn-sm primary" onClick={onOpenSettings}>
              {t('buzz.openSettings')}
            </button>
          ) : null}
          {accessButton(!onOpenSettings, t('buzz.tryAgain'))}
        </>
      )
      break
    case 'limited':
      line = t('buzz.lineLimited')
      actions = accessButton(true, t('buzz.tryAgain'))
      break
    case 'no_answer':
      line = t('buzz.lineNoAnswer')
      actions = accessButton(true, t('buzz.tryAgain'))
      break
    case 'gone':
      line = t('buzz.lineGone')
      actions = accessButton(true, t('buzz.tryAgain'))
      break
    case 'unlocked': {
      tag = withUser('buzz.tagUnlocked', 'buzz.tagUnlockedNoUser')
      const item = view.item
      if (item?.status === 'downloading') {
        const percent = item.totalBytes > 0 ? Math.floor((item.bytesReceived / item.totalBytes) * 100) : 0
        line = t('buzz.progress', { percent })
        actions = cancelButton
      } else if (item) {
        line = downloadReasonText(t, item)
      }
      break
    }
  }

  const noteLine = note && note.kind !== 'throttled' ? noteText(t, note, now) : ''
  const showSettings = note?.kind === 'rejected' && (note.reason === 'no_key' || note.reason === 'no_folder') && onOpenSettings

  return (
    <div
      className={`buzz-access buzz-access--${variant}`}
      data-buzz-state={view.state}
      data-buzz-version={versionId}
      aria-busy={busy || undefined}
    >
      {tag ? <span className="buzz-access-tag">{tag}</span> : null}
      <p
        className={`buzz-access-line${lockedText && !noteLine ? ' buzz-access-line--sr' : ''}`}
        role="status"
        aria-live="polite"
      >
        {lockedText ? (
          <span id={lockedId} className="buzz-access-sr">
            {lockedText}
          </span>
        ) : null}
        {line || null}
        {noteLine ? <span className="buzz-access-note"> {noteLine}</span> : null}
      </p>
      <span id={hintId} className="buzz-access-hint">
        {withUser('buzz.downloadWithAccessHint', 'buzz.downloadWithAccessHintNoUser')}
      </span>
      {actions || showSettings ? (
        <div className="buzz-access-actions">
          {actions}
          {showSettings ? (
            <button type="button" className="btn-sm" onClick={onOpenSettings}>
              {t('buzz.openSettings')}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
