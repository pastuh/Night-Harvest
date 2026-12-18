import { useEffect, useState, useSyncExternalStore } from 'react'
import { intlLocale } from '../../../shared/locale'
import { useI18n } from '../i18n/context'
import { getQueueRateLimitedUntil, subscribeDownloadQueue } from '../utils/download-queue-store'
import { isAppHidden } from '../utils/app-visibility'

function subscribeOnline(listener: () => void): () => void {
  window.addEventListener('online', listener)
  window.addEventListener('offline', listener)
  return () => {
    window.removeEventListener('online', listener)
    window.removeEventListener('offline', listener)
  }
}

const getOnline = () => navigator.onLine

function formatLeft(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

interface Props {
  /** One click: ask main to end the queue-wide wait now (`download:clearRateLimit`). */
  onTryNow: () => void
}

/**
 * One line above the tabs while downloads cannot reach Civitai — no connection (wins), or the
 * queue-wide wait after a 429 with its end time, a countdown and `Try now`. Offline is shown only.
 */
export function NetworkStatusBanner({ onTryNow }: Props) {
  const { locale, t } = useI18n()
  const online = useSyncExternalStore(subscribeOnline, getOnline)
  const until = useSyncExternalStore(subscribeDownloadQueue, getQueueRateLimitedUntil)
  const [now, setNow] = useState(() => Date.now())
  const limited = until > now
  useEffect(() => {
    if (until > 0) setNow(Date.now())
  }, [until])
  useEffect(() => {
    if (!limited) return
    // No countdown re-render while the window is hidden (the next tick after a show catches up).
    const timer = setInterval(() => {
      if (!isAppHidden()) setNow(Date.now())
    }, 1000)
    return () => clearInterval(timer)
  }, [limited])

  if (!online) {
    return (
      <div className="network-status-banner network-status-banner-offline" role="status" data-network-banner="offline">
        {t('network.offline')}
      </div>
    )
  }
  if (!limited) return null
  const time = new Date(until).toLocaleTimeString(intlLocale(locale, 'en-US'), { hour: '2-digit', minute: '2-digit' })
  return (
    <div className="network-status-banner network-status-banner-limited" data-network-banner="limited">
      {/* The countdown stays outside the live region, so it is not read out every second. */}
      <span role="status">{t('network.rateLimited', { time })}</span>
      <span className="network-status-banner-left" aria-hidden="true">{formatLeft(until - now)}</span>
      <button type="button" className="btn-sm" title={t('network.tryNowHint')} onClick={onTryNow}>
        {t('network.tryNow')}
      </button>
    </div>
  )
}
