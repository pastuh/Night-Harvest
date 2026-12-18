// The status bar process line (`CrawlProgressPayload.detail`) leaves main as a
// code. `detail` keeps the frozen English sentence (fallback for an unknown code, logs); `detailMsg` carries the code,
// its values and the search scope, and the renderer shows the text in the UI language
// (`src/renderer/src/utils/crawl-detail.ts`, keys `crawlDetail.*`). Do not edit a sentence here: en.ts must render the
// same text. `{name}` placeholders are filled from `vars`.

export const CRAWL_DETAIL_TEXT = {
  peekSearching: 'Newest peek — searching Civitai…',
  scanSearching: 'Manual scan — searching Civitai…',
  catalogWaiting: 'Catalog search — waiting for Civitai…',
  startupPeek: 'Startup peek — searching Civitai…',
  newestPage: 'Newest page — searching Civitai…',
  firstCatalogPage: 'First catalog page — searching Civitai…',
  fetchingModel: 'Fetching model {id}…',
  queuedBehind: 'Queued — waiting for “{prior}” to finish…',
  queuedBehindSearch: 'Queued — waiting for “catalog/search GET /models” to finish…',
  queuedBehindPrior: 'Queued — waiting for prior Browse API call…',
  apiPause: 'Short API pause (~{seconds}s)…',
  waitingModelDetails: 'Waiting for Civitai model details…',
  waitingSearch: 'Waiting for Civitai search response…',
  responseReceived: 'Civitai response received — processing…',
  retry: 'Civitai retry {attempt}/{attempts}…',
  searching: 'Searching Civitai ({scope})…',
  searchingCatalog: 'Searching Civitai catalog ({scope})…',
  gotPage: 'Got {count} on this API page — processing…',
  checkingQueue: 'Checking queue {pct}%',
  noModelsOnPage: 'No models on this page',
  buildingCards: 'Building Browse cards…',
  tagSearch: 'Extra tag search {step}/{total}: “{tag}”',
  tagPrep: 'Preparing {total} tag searches…',
  downloadStarting: 'Download starting…',
  catalogDone: 'Catalog done',
  nextOtherDomain: 'Next: search other domain…',
  nextCatalogContinues: 'Next: this page done — catalog continues…'
} as const

export type CrawlDetailCode = keyof typeof CRAWL_DETAIL_TEXT

/** The crawl-lane label of the catalog search request (`civitai-client.ts`); `queuedBehindSearch` names it. */
export const CRAWL_SEARCH_LABEL = 'catalog/search GET /models'

/** One part of the search scope in `searching` / `searchingCatalog`; values are data (shown as sent). */
export type CrawlScopePart =
  | { kind: 'tag'; value: string }
  | { kind: 'query'; value: string }
  | { kind: 'sort'; value: string }
  | { kind: 'modelType'; value: string }

export interface CrawlDetailMessage {
  code: CrawlDetailCode
  vars?: Record<string, string | number>
  scope?: CrawlScopePart[]
}

/** Either both (a status line) or neither: `detail` never leaves main without its code. */
export type CrawlDetailFields =
  | { detail: string; detailMsg: CrawlDetailMessage }
  | { detail?: undefined; detailMsg?: undefined }

/** English scope parts; en.ts `crawlDetail.scope*` / `sort*` render the same. */
export const CRAWL_SCOPE_TEXT = {
  tag: 'tag “{tag}”',
  query: 'query “{query}”',
  ruleFilters: 'rule filters'
} as const

function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole))
}

function scopeEnglish(scope: readonly CrawlScopePart[]): string {
  if (!scope.length) return CRAWL_SCOPE_TEXT.ruleFilters
  return scope
    .map((part) =>
      part.kind === 'tag'
        ? fill(CRAWL_SCOPE_TEXT.tag, { tag: part.value })
        : part.kind === 'query'
          ? fill(CRAWL_SCOPE_TEXT.query, { query: part.value })
          : part.value
    )
    .join(' · ')
}

/** The status line for a code: frozen English in `detail`, the code for the renderer in `detailMsg`. */
export function crawlDetail(
  code: CrawlDetailCode,
  vars: Record<string, string | number> = {},
  scope?: CrawlScopePart[]
): { detail: string; detailMsg: CrawlDetailMessage } {
  const all = scope ? { ...vars, scope: scopeEnglish(scope) } : vars
  const detailMsg: CrawlDetailMessage = { code }
  if (Object.keys(vars).length) detailMsg.vars = { ...vars }
  if (scope) detailMsg.scope = scope.map((part) => ({ ...part }))
  return { detail: fill(CRAWL_DETAIL_TEXT[code], all), detailMsg }
}
