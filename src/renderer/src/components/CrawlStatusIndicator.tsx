// 'loading' = the app is still loading its boot lists (Library, Updates); Harvest waits for them (red spinner).
type CrawlLiveState = 'loading' | 'active-download' | 'active-crawl-only' | 'stopped'

import { useT } from '../i18n/context'

export function getCrawlLiveState(params: {
  loading?: boolean
  nightMode: boolean
  crawlAutoDownload: boolean
  hasOutputFolder: boolean
  enabledRulesCount: number
}): CrawlLiveState {
  const { loading, nightMode, crawlAutoDownload, hasOutputFolder, enabledRulesCount } = params
  // 'loading' says Harvest starts after the lists, so only when Harvest would run; otherwise stopped.
  if (!nightMode || !hasOutputFolder || enabledRulesCount === 0) return 'stopped'
  if (loading) return 'loading'
  return crawlAutoDownload ? 'active-download' : 'active-crawl-only'
}

interface Props {
  state: CrawlLiveState
  scanning?: boolean
  compact?: boolean
}

export function CrawlStatusIndicator({ state, scanning, compact }: Props) {
  const t = useT()
  const label =
    state === 'loading'
      ? t('crawlStatus.loading')
      : state === 'active-download'
        ? t('crawlStatus.activeDownload')
        : state === 'active-crawl-only'
          ? t('crawlStatus.activeCrawlOnly')
          : t('crawlStatus.stopped')
  const title =
    scanning && state !== 'stopped' && state !== 'loading' ? t('crawlStatus.apiRunning', { label }) : label

  return (
    <span
      className={`crawl-status-indicator crawl-status-${state}${scanning ? ' scanning' : ''}`}
      title={title}
      role="status"
      aria-label={title}
    >
      {state === 'stopped' ? (
        <span className="crawl-status-led" aria-hidden />
      ) : (
        <span className="crawl-status-spinner" aria-hidden />
      )}
      {!compact && <span className="crawl-status-text">{label}</span>}
    </span>
  )
}
