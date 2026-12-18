import type { CrawlDetailCode, CrawlScopePart } from '../../../shared/crawl-detail'
import { intlLocale, type AppLocale } from '../../../shared/locale'
import type { CrawlProgressPayload } from '../../../shared/types'
import type { MessageKey, TranslateFn } from '../i18n/context'

// Every code main sends has a key (compile-time complete); en renders the frozen English of
// src/shared/crawl-detail.ts.
const CODE_KEY: Record<CrawlDetailCode, MessageKey> = {
  peekSearching: 'crawlDetail.peekSearching',
  scanSearching: 'crawlDetail.scanSearching',
  catalogWaiting: 'crawlDetail.catalogWaiting',
  startupPeek: 'crawlDetail.startupPeek',
  newestPage: 'crawlDetail.newestPage',
  firstCatalogPage: 'crawlDetail.firstCatalogPage',
  fetchingModel: 'crawlDetail.fetchingModel',
  queuedBehind: 'crawlDetail.queuedBehind',
  queuedBehindSearch: 'crawlDetail.queuedBehindSearch',
  queuedBehindPrior: 'crawlDetail.queuedBehindPrior',
  apiPause: 'crawlDetail.apiPause',
  waitingModelDetails: 'crawlDetail.waitingModelDetails',
  waitingSearch: 'crawlDetail.waitingSearch',
  responseReceived: 'crawlDetail.responseReceived',
  retry: 'crawlDetail.retry',
  searching: 'crawlDetail.searching',
  searchingCatalog: 'crawlDetail.searchingCatalog',
  gotPage: 'crawlDetail.gotPage',
  checkingQueue: 'crawlDetail.checkingQueue',
  noModelsOnPage: 'crawlDetail.noModelsOnPage',
  buildingCards: 'crawlDetail.buildingCards',
  tagSearch: 'globalStatus.processTagSearch',
  tagPrep: 'globalStatus.processTagPrep',
  downloadStarting: 'globalStatus.processDownloadStarting',
  catalogDone: 'globalStatus.processCatalogDone',
  nextOtherDomain: 'crawlDetail.nextOtherDomain',
  nextCatalogContinues: 'crawlDetail.nextCatalogContinues'
}

/** Civitai sort values (`CivitaiSort`) in the app's words; another value is shown as sent. */
const SORT_KEY: Record<string, MessageKey> = {
  Newest: 'crawlDetail.sortNewest',
  'Most Downloaded': 'crawlDetail.sortMostDownloaded',
  'Highest Rated': 'crawlDetail.sortHighestRated'
}

function scopeText(t: TranslateFn, scope: readonly CrawlScopePart[]): string {
  if (!scope.length) return t('crawlDetail.scopeRuleFilters')
  return scope
    .map((part) => {
      if (part.kind === 'tag') return t('crawlDetail.scopeTag', { tag: part.value })
      if (part.kind === 'query') return t('crawlDetail.scopeQuery', { query: part.value })
      if (part.kind === 'sort' && Object.prototype.hasOwnProperty.call(SORT_KEY, part.value)) return t(SORT_KEY[part.value])
      return part.value
    })
    .join(' · ')
}

/**
 * The status bar process line for a main crawl status in the UI language. A known code reads its key; no code or an
 * unknown one shows the sent English text; nothing sent → null.
 */
export function crawlDetailText(
  t: TranslateFn,
  payload: CrawlProgressPayload | null | undefined,
  locale: AppLocale = 'en'
): string | null {
  const sent = payload?.detail?.trim()
  if (!sent) return null
  const msg = payload?.detailMsg
  const key = msg && Object.prototype.hasOwnProperty.call(CODE_KEY, msg.code) ? CODE_KEY[msg.code] : undefined
  if (!msg || !key) return sent
  const vars: Record<string, string | number> = { ...msg.vars }
  if (typeof vars.seconds === 'number' && locale !== 'en') {
    vars.seconds = vars.seconds.toLocaleString(intlLocale(locale, undefined), { maximumFractionDigits: 1 })
  }
  if (msg.scope) vars.scope = scopeText(t, msg.scope)
  return t(key, vars)
}
