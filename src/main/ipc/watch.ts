// The watch IPC handlers of initIpc; module state through ctx.
import { ipcMain } from 'electron'
import type {
  WatchRule,
  WatchRuleSearchOptions,
  WatchRuleTestResult,
  CivitaiDomain
} from '../../shared/types'
import { resolveSearchDomains, domainLabel } from '../../shared/utils'
import { sanitizeCrawlCursor } from '../../shared/civitai-pagination'
import { sendToRenderer } from '../window-notify'
import { queueAction } from '../queue-action'
import {
  getSettings,
  outputFoldersConfigured
} from '../settings-store'
import type { IpcContext } from './context'
import { activityMessage, activityPart, activityJoin } from '../../shared/activity-message'
import { ipcError } from '../../shared/ipc-errors'

export function registerWatchIpc(ctx: IpcContext): void {
  ipcMain.handle(
    'watch:test',
    async (
      _e,
      rule: WatchRule,
      options: WatchRuleSearchOptions = {}
    ): Promise<WatchRuleTestResult> => {
      const domainNote = activityPart(
        options.domainCursors
          ? 'manualBrowseLoadMore'
          : options.cursor || (options.page ?? 1) !== 1
            ? 'manualBrowseLoadMore'
            : resolveSearchDomains(getSettings().domain).length > 1
              ? 'manualBrowseBothDomains'
              : 'manualBrowsePreview'
      )
      ctx.scheduler.log(
        'info',
        activityMessage('manualBrowse', { note: domainNote, rule: rule.name }),
        rule.id,
        { source: 'manual' }
      )
      let enumsData: { ModelType: string[]; BaseModel: string[] } = { ModelType: [], BaseModel: [] }
      try {
        enumsData = await ctx.clientPool.primary().getEnums()
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        ctx.scheduler.log('warn', activityMessage('enumsUnavailable', { error: msg }), rule.id, {
          source: 'manual'
        })
      }
      const enums = {
        modelTypes: enumsData.ModelType,
        baseModels: enumsData.BaseModel,
        sortOptions: ['Newest', 'Most Downloaded', 'Highest Rated']
      }

      const allDomains = resolveSearchDomains(getSettings().domain)
      const domainCursors = options.domainCursors
      const hasDomainCursors = domainCursors && Object.keys(domainCursors).length > 0

      type FetchPlan = { domain: CivitaiDomain; cursor?: string; page?: number }
      let fetchPlan: FetchPlan[]

      if (hasDomainCursors) {
        fetchPlan = allDomains
          .filter((d) => domainCursors![d])
          .map((d) => ({
            domain: d,
            cursor: sanitizeCrawlCursor(domainCursors![d]) ?? undefined
          }))
          .filter((p) => p.cursor)
      } else if (options.cursor) {
        const clean = sanitizeCrawlCursor(options.cursor)
        fetchPlan = clean
          ? [{ domain: ctx.clientPool.primaryDomain(), cursor: clean }]
          : allDomains.map((d) => ({ domain: d, page: options.page ?? 1 }))
      } else {
        fetchPlan = allDomains.map((d) => ({ domain: d, page: options.page ?? 1 }))
      }

      if (!fetchPlan.length) {
        return ctx.emptyBrowseResult(enums)
      }

      try {
        const pageResults = await Promise.all(
          fetchPlan.map(async ({ domain, cursor, page }) => {
            const pageOpts: WatchRuleSearchOptions = {
              apiTag: options.apiTag,
              cursor,
              page: cursor ? undefined : page
            }
            const result = await ctx.fetchWatchRuleTestPageSafe(domain, rule, pageOpts, enums)
            return result ? { domain, result } : null
          })
        )

        const pages = pageResults.filter((p): p is { domain: CivitaiDomain; result: WatchRuleTestResult } =>
          Boolean(p)
        )
        if (!pages.length) return ctx.emptyBrowseResult(enums)

        if (pages.length === 1) {
          const result = ctx.mergeWatchRuleBrowsePages(pages, enums)
          ctx.scheduler.seedBrowseModels(rule.id, result.sampleModels)
          return result
        }

        if (hasDomainCursors) {
          ctx.scheduler.log(
          'info',
          activityMessage('loadMore', {
            pages: activityJoin(pages.map((p) => activityPart('loadMorePage', { domain: domainLabel(p.domain), count: p.result.sampleModels.length })), 'comma')
          }),
          rule.id,
            { source: 'manual' }
          )
        }

        const result = ctx.mergeWatchRuleBrowsePages(pages, enums)
        ctx.scheduler.seedBrowseModels(rule.id, result.sampleModels)
        return result
      } finally {
        sendToRenderer(() => ctx.mainWindow, 'crawl:progress', null)
      }
    }
  )

  ipcMain.handle('watch:queueAll', queueAction(ctx, async (_e, rule: WatchRule) => {
    if (!outputFoldersConfigured()) {
      throw new Error(ipcError('outputFoldersRequired'))
    }
    return ctx.scheduler.queueAllForRule(rule)
  }))
}
