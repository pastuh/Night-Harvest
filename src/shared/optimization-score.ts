import type { ActivityLogVerbosity } from './activity-log-policy'
import type { ResultsDisplayMode, ResultsPageSize } from './results-display'
import type {
  AppSettingsPublic,
  DownloadStripLayout,
  DownloadStripVisibility,
  UiMode
} from './types'

/** Settings the optimization slider may change. */
export type OptimizationSettingsSlice = Pick<
  AppSettingsPublic,
  | 'updateBrowseOnCrawl'
  | 'downloadStripVisibility'
  | 'downloadStripLayout'
  | 'activityLogVerbosity'
  | 'uiMode'
  | 'resultsDisplayMode'
  | 'downloadConcurrency'
  | 'downloadStreams'
  | 'browseVideoPreviews'
  | 'resultsPageSize'
> & { reduceAnimations: boolean } & Partial<Pick<AppSettingsPublic, OptimizationMemoryKey>>

/**
 * What the slider remembers in the settings (optional keys, no migration), so a later Settings visit can
 * undo a step: the activity log level before Off (90+) and the user's own Reduce animations before a 60+ step.
 */
type OptimizationMemoryKey = 'optimizationLogBefore' | 'optimizationOwnReduceAnimations'

export type OptimizationChangeField = Exclude<keyof OptimizationSettingsSlice, OptimizationMemoryKey>

/** Key under settings.optimization.changes.* */
export type OptimizationChangeKey =
  | 'uiExtended'
  | 'uiMinimal'
  | 'displayAuto'
  | 'displayLazy'
  | 'displayPages'
  | 'stripAlways'
  | 'stripBrowseLibrary'
  | 'stripBrowse'
  | 'stripOff'
  | 'layoutGrid'
  | 'layoutRow'
  | 'layoutMinimal'
  | 'logMinimal'
  | 'logNormal'
  | 'logVerbose'
  | 'logCustom'
  | 'logOff'
  | 'concurrency'
  | 'streams'
  | 'liveBrowseOn'
  | 'liveBrowseOff'
  | 'reduceAnimationsOn'
  | 'reduceAnimationsOff'
  | 'videoPreviewsOff'
  | 'pageSize'

export interface OptimizationChange {
  field: OptimizationChangeField
  changeKey: OptimizationChangeKey
  vars?: Record<string, string | number>
}

type OptimizationFactorId =
  | 'uiMode'
  | 'resultsDisplay'
  | 'downloadStrip'
  | 'downloadStripLayout'
  | 'activityLog'
  | 'downloadConcurrency'
  | 'downloadStreams'
  | 'liveBrowse'

interface OptimizationFactor {
  id: OptimizationFactorId
  points: number
  max: number
}

interface OptimizationScore {
  /** 0–100 UI smoothness (higher = snappier). */
  score: number
  factors: OptimizationFactor[]
}

interface LeverLevel<T> {
  /** Unlock when the slider reaches this step (0 = Comfort, 100 = Low load). */
  unlockAt: number
  value: T
}

/**
 * Every lever only lowers the load toward Low load, and each step changes at least one fixed
 * lever, so the settings of a step map back to that step. Downloads never go above the defaults 2 x 2.
 *   10 strip Browse + Library · 20 Interface Minimal · 30 strip Row · 40 Lazy scroll, strip Browse only
 *   50 Live Browse off (+ page size 60) · 60 strip Minimal (+ Reduce animations on, video previews off)
 *   70 strip hidden · 80 1 parallel download · 90 activity log Off · 100 results Pages
 */
const UI_MODE_LEVELS: LeverLevel<UiMode>[] = [
  { unlockAt: 0, value: 'extended' },
  { unlockAt: 20, value: 'minimal' }
]

const RESULTS_DISPLAY_LEVELS: LeverLevel<ResultsDisplayMode>[] = [
  { unlockAt: 0, value: 'autoAdvance' },
  { unlockAt: 40, value: 'lazy' },
  { unlockAt: 100, value: 'pages' }
]

const STRIP_VISIBILITY_LEVELS: LeverLevel<DownloadStripVisibility>[] = [
  { unlockAt: 0, value: 'always' },
  { unlockAt: 10, value: 'browseAndLibrary' },
  { unlockAt: 40, value: 'browse' },
  { unlockAt: 70, value: 'off' }
]

const STRIP_LAYOUT_LEVELS: LeverLevel<DownloadStripLayout>[] = [
  { unlockAt: 0, value: 'grid' },
  { unlockAt: 30, value: 'horizontal' },
  { unlockAt: 60, value: 'minimal' }
]

/**
 * Never above the defaults (2 parallel downloads x 2 connections). A step value is an upper bound,
 * never above the user's current value either (a 1 x 1 profile stays 1 x 1 at every step).
 */
const CONCURRENCY_LEVELS: LeverLevel<number>[] = [
  { unlockAt: 0, value: 2 },
  { unlockAt: 80, value: 1 }
]

const STREAMS_LEVELS: LeverLevel<number>[] = [{ unlockAt: 0, value: 2 }]

/** The Live Browse grid only at the comfort steps. */
const LIVE_BROWSE_LEVELS: LeverLevel<boolean>[] = [
  { unlockAt: 0, value: true },
  { unlockAt: 50, value: false }
]

/** Steps that change a setting only on one side. */
const LOG_OFF_AT = 90
const REDUCE_ANIMATIONS_AT = 60
const VIDEO_PREVIEWS_OFF_AT = 60
const PAGE_SIZE_AT = 50
const LOW_PAGE_SIZE: ResultsPageSize = 60

/** Even steps every 10. */
export const OPTIMIZATION_STEPS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100] as const

function pickLevel<T>(levels: LeverLevel<T>[], step: number): T {
  let chosen = levels[0]!
  for (const level of levels) {
    if (step >= level.unlockAt) chosen = level
  }
  return chosen.value
}

function clampScore(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)))
}

/** The levers whose value is the same for every baseline at a step. */
function fixedLevers(step: number) {
  return {
    uiMode: pickLevel(UI_MODE_LEVELS, step),
    resultsDisplayMode: pickLevel(RESULTS_DISPLAY_LEVELS, step),
    downloadStripVisibility: pickLevel(STRIP_VISIBILITY_LEVELS, step),
    downloadStripLayout: pickLevel(STRIP_LAYOUT_LEVELS, step),
    downloadConcurrency: pickLevel(CONCURRENCY_LEVELS, step),
    downloadStreams: pickLevel(STREAMS_LEVELS, step),
    updateBrowseOnCrawl: pickLevel(LIVE_BROWSE_LEVELS, step)
  }
}

/**
 * The settings of a slider step. `baseline` = the settings before this slider gesture: the one-sided levers keep it
 * (video previews are never turned on, the page size never raised; the activity log changes only into or out
 * of Off: leaving 90+ restores the level before, or Minimal; Reduce animations set by a step of 60+ is turned off
 * again below 60, a user's own setting is kept). Downloads are at most the step's values and never above the
 * baseline. The level before Off and the own Reduce animations are kept in the settings (optimizationLogBefore,
 * optimizationOwnReduceAnimations), so leaving 90+ / 60+ in a later Settings visit restores them too.
 */
export function settingsForOptimizationStep(
  step: number,
  baseline: OptimizationSettingsSlice
): OptimizationSettingsSlice {
  const s = nearestOptimizationRing(step)
  const baselineStep = optimizationStepForSettings(baseline)
  const fixed = fixedLevers(s)
  const logOff = baseline.activityLogVerbosity === 'off'
  const logBefore = logOff ? baseline.optimizationLogBefore : baseline.activityLogVerbosity
  const restoredLog: ActivityLogVerbosity = logOff ? (baseline.optimizationLogBefore ?? 'minimal') : baseline.activityLogVerbosity
  // A 60+ step holds Reduce animations on: the user's own choice is the remembered one (absent = off).
  const ownReduce =
    baselineStep !== null && baselineStep >= REDUCE_ANIMATIONS_AT
      ? baseline.optimizationOwnReduceAnimations === true
      : baseline.reduceAnimations
  const out: OptimizationSettingsSlice = {
    ...fixed,
    downloadConcurrency: Math.min(baseline.downloadConcurrency, fixed.downloadConcurrency),
    downloadStreams: Math.min(baseline.downloadStreams, fixed.downloadStreams),
    activityLogVerbosity: s >= LOG_OFF_AT ? 'off' : restoredLog,
    reduceAnimations: s >= REDUCE_ANIMATIONS_AT ? true : ownReduce,
    browseVideoPreviews: s >= VIDEO_PREVIEWS_OFF_AT ? false : baseline.browseVideoPreviews,
    resultsPageSize:
      s >= PAGE_SIZE_AT
        ? (Math.min(baseline.resultsPageSize, LOW_PAGE_SIZE) as ResultsPageSize)
        : baseline.resultsPageSize
  }
  const logMemory = s >= LOG_OFF_AT ? logBefore : baseline.optimizationLogBefore
  if (logMemory !== undefined && logMemory !== 'off') out.optimizationLogBefore = logMemory
  const reduceMemory = s >= REDUCE_ANIMATIONS_AT ? ownReduce : baseline.optimizationOwnReduceAnimations
  if (reduceMemory !== undefined) out.optimizationOwnReduceAnimations = reduceMemory
  return out
}

/** Downloads match a step when they are at most its values (the slider never raises them). */
const AT_MOST_LEVERS: ReadonlySet<string> = new Set(['downloadConcurrency', 'downloadStreams'])

/**
 * The step whose settings these are, or null (Custom). The fixed levers differ between every two steps, so at
 * most one step matches; downloads are read as "at most", so the highest step whose values hold wins (with 1
 * parallel download already, 70 and 80 write the same settings and 80 is shown). The one-sided levers must hold what
 * that step guarantees.
 */
export function optimizationStepForSettings(slice: OptimizationSettingsSlice): number | null {
  for (const step of [...OPTIMIZATION_STEPS].reverse()) {
    const fixed = fixedLevers(step)
    const fixedMatch = (Object.keys(fixed) as (keyof typeof fixed)[]).every((k) =>
      AT_MOST_LEVERS.has(k) ? (slice[k] as number) <= (fixed[k] as number) : fixed[k] === slice[k]
    )
    if (!fixedMatch) continue
    if ((slice.activityLogVerbosity === 'off') !== (step >= LOG_OFF_AT)) continue
    if (step >= REDUCE_ANIMATIONS_AT && !slice.reduceAnimations) continue
    if (step >= VIDEO_PREVIEWS_OFF_AT && slice.browseVideoPreviews) continue
    if (step >= PAGE_SIZE_AT && slice.resultsPageSize > LOW_PAGE_SIZE) continue
    return step
  }
  return null
}

/** The levers only (the slider's memory keys are not a setting the user sees change). */
export function optimizationSlicesEqual(a: OptimizationSettingsSlice, b: OptimizationSettingsSlice): boolean {
  return DIFF_ORDER.every((k) => a[k] === b[k])
}

const UI_KEYS: Record<UiMode, OptimizationChangeKey> = { extended: 'uiExtended', minimal: 'uiMinimal' }
const DISPLAY_KEYS: Record<ResultsDisplayMode, OptimizationChangeKey> = {
  autoAdvance: 'displayAuto',
  lazy: 'displayLazy',
  pages: 'displayPages'
}
const STRIP_KEYS: Record<DownloadStripVisibility, OptimizationChangeKey> = {
  always: 'stripAlways',
  browseAndLibrary: 'stripBrowseLibrary',
  browse: 'stripBrowse',
  off: 'stripOff'
}
const LAYOUT_KEYS: Record<DownloadStripLayout, OptimizationChangeKey> = {
  grid: 'layoutGrid',
  horizontal: 'layoutRow',
  minimal: 'layoutMinimal'
}
const LOG_KEYS: Record<ActivityLogVerbosity, OptimizationChangeKey> = {
  off: 'logOff',
  minimal: 'logMinimal',
  normal: 'logNormal',
  verbose: 'logVerbose',
  custom: 'logCustom'
}

function changeFor(field: OptimizationChangeField, value: OptimizationSettingsSlice[OptimizationChangeField]): OptimizationChange {
  switch (field) {
    case 'uiMode':
      return { field, changeKey: UI_KEYS[value as UiMode] }
    case 'resultsDisplayMode':
      return { field, changeKey: DISPLAY_KEYS[value as ResultsDisplayMode] }
    case 'downloadStripVisibility':
      return { field, changeKey: STRIP_KEYS[value as DownloadStripVisibility] }
    case 'downloadStripLayout':
      return { field, changeKey: LAYOUT_KEYS[value as DownloadStripLayout] }
    case 'activityLogVerbosity':
      return { field, changeKey: LOG_KEYS[value as ActivityLogVerbosity] }
    case 'downloadConcurrency':
      return { field, changeKey: 'concurrency', vars: { n: value as number } }
    case 'downloadStreams':
      return { field, changeKey: 'streams', vars: { n: value as number } }
    case 'updateBrowseOnCrawl':
      return { field, changeKey: value ? 'liveBrowseOn' : 'liveBrowseOff' }
    case 'reduceAnimations':
      return { field, changeKey: value ? 'reduceAnimationsOn' : 'reduceAnimationsOff' }
    case 'browseVideoPreviews':
      // The slider only turns video previews off.
      return { field, changeKey: 'videoPreviewsOff' }
    case 'resultsPageSize':
      return { field, changeKey: 'pageSize', vars: { n: value as number } }
  }
}

const DIFF_ORDER: OptimizationChangeField[] = [
  'uiMode',
  'resultsDisplayMode',
  'resultsPageSize',
  'downloadStripVisibility',
  'downloadStripLayout',
  'activityLogVerbosity',
  'downloadConcurrency',
  'downloadStreams',
  'updateBrowseOnCrawl',
  'reduceAnimations',
  'browseVideoPreviews'
]

export function diffOptimizationSettings(
  before: OptimizationSettingsSlice,
  after: OptimizationSettingsSlice
): OptimizationChange[] {
  return DIFF_ORDER.filter((field) => before[field] !== after[field]).map((field) => changeFor(field, after[field]))
}

function scoreStrip(v: DownloadStripVisibility | undefined): number {
  if (v === 'off') return 14
  if (v === 'browse') return 9
  if (v === 'browseAndLibrary') return 5
  return 0
}

function scoreStripLayout(v: DownloadStripLayout | undefined): number {
  if (v === 'minimal') return 10
  if (v === 'horizontal') return 5
  return 0
}

function scoreDisplay(v: ResultsDisplayMode | undefined): number {
  if (v === 'pages') return 10
  if (v === 'lazy') return 5
  return 0
}

function scoreLog(v: ActivityLogVerbosity | undefined): number {
  if (v === 'off') return 10
  return 0
}

function scoreParallel(n: number, softMax: number): number {
  const clamped = Math.min(softMax, Math.max(1, n))
  if (softMax <= 1) return 8
  return Math.round(8 * (1 - (clamped - 1) / (softMax - 1)))
}

/**
 * UI friendliness from current settings (0–100). Only places the thumb when the settings match no step (Custom);
 * a matching step is shown as that step.
 */
export function computeOptimizationScore(s: {
  updateBrowseOnCrawl?: boolean
  downloadStripVisibility?: DownloadStripVisibility
  downloadStripLayout?: DownloadStripLayout
  activityLogVerbosity?: ActivityLogVerbosity
  uiMode?: UiMode
  resultsDisplayMode?: ResultsDisplayMode
  downloadConcurrency?: number
  downloadStreams?: number
}): OptimizationScore {
  const factors: OptimizationFactor[] = [
    { id: 'uiMode', points: (s.uiMode ?? 'minimal') === 'minimal' ? 8 : 0, max: 8 },
    { id: 'resultsDisplay', points: scoreDisplay(s.resultsDisplayMode), max: 10 },
    { id: 'downloadStrip', points: scoreStrip(s.downloadStripVisibility), max: 14 },
    { id: 'downloadStripLayout', points: scoreStripLayout(s.downloadStripLayout), max: 10 },
    { id: 'activityLog', points: scoreLog(s.activityLogVerbosity), max: 10 },
    {
      id: 'downloadConcurrency',
      points: scoreParallel(s.downloadConcurrency ?? 2, 4),
      max: 8
    },
    {
      id: 'downloadStreams',
      points: scoreParallel(Math.min(8, s.downloadStreams ?? 2), 8),
      max: 8
    },
    {
      id: 'liveBrowse',
      points: s.updateBrowseOnCrawl === true ? 0 : 32,
      max: 32
    }
  ]

  const raw = factors.reduce((sum, f) => sum + f.points, 0)
  const max = factors.reduce((sum, f) => sum + f.max, 0)
  const score = max > 0 ? Math.round((raw / max) * 100) : 0
  return { score, factors }
}

export function nearestOptimizationRing(score: number): number {
  const s = clampScore(score)
  let best: number = OPTIMIZATION_STEPS[0]
  let bestDist = Math.abs(s - best)
  for (const ring of OPTIMIZATION_STEPS) {
    const d = Math.abs(s - ring)
    if (d < bestDist) {
      best = ring
      bestDist = d
    }
  }
  return best
}

export function sliceOptimizationSettings(
  s: Partial<OptimizationSettingsSlice> | Partial<AppSettingsPublic>
): OptimizationSettingsSlice {
  return {
    updateBrowseOnCrawl: s.updateBrowseOnCrawl ?? false,
    downloadStripVisibility: s.downloadStripVisibility ?? 'off',
    downloadStripLayout: s.downloadStripLayout ?? 'minimal',
    activityLogVerbosity: s.activityLogVerbosity ?? 'minimal',
    uiMode: s.uiMode ?? 'minimal',
    resultsDisplayMode: s.resultsDisplayMode ?? 'autoAdvance',
    downloadConcurrency: s.downloadConcurrency ?? 2,
    downloadStreams: s.downloadStreams ?? 2,
    browseVideoPreviews: s.browseVideoPreviews ?? false,
    resultsPageSize: s.resultsPageSize ?? 100,
    reduceAnimations: s.reduceAnimations === true,
    ...(s.optimizationLogBefore !== undefined ? { optimizationLogBefore: s.optimizationLogBefore } : {}),
    ...(s.optimizationOwnReduceAnimations !== undefined
      ? { optimizationOwnReduceAnimations: s.optimizationOwnReduceAnimations }
      : {})
  }
}
