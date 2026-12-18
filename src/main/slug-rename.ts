import { basename, dirname, join } from 'path'
import { access, mkdir, readFile, rename } from 'fs/promises'
import type { InventoryRecord, LibrarySyncProgress, SlugFormat } from '../shared/types'
import { busyAction } from '../shared/busy-action'
import { RENAME_PLAN_SAMPLES, type SlugRenamePlan, type SlugSyncResult } from '../shared/maintenance'
import { buildModelSlug, resolveUniqueSlug, slugifySegment } from '../shared/utils'
import * as inventory from './inventory'
import { repairBrokenInventoryPaths, resetLibraryDiskSyncCache } from './library-sync'

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

async function ensureDir(dir: string): Promise<void> {
  if (!(await pathExists(dir))) await mkdir(dir, { recursive: true })
}

async function readSwarmTitle(record: InventoryRecord): Promise<unknown> {
  if (!record.swarmPath || !(await pathExists(record.swarmPath))) return undefined
  try {
    const swarm = JSON.parse(await readFile(record.swarmPath, 'utf-8')) as Record<string, unknown>
    return swarm['modelspec.title']
  } catch {
    return undefined
  }
}

async function resolveRecordTitles(record: InventoryRecord): Promise<{ modelName: string; versionName: string }> {
  let modelName = record.modelName
  let versionName = record.versionName
  const title = await readSwarmTitle(record)
  if (typeof title === 'string') {
    const dash = title.lastIndexOf(' - ')
    if (dash > 0) {
      const m = title.slice(0, dash).trim()
      const v = title.slice(dash + 3).trim()
      if (m) modelName = m
      if (v) versionName = v
    } else if (title.trim()) {
      modelName = title.trim()
    }
  }
  return { modelName, versionName }
}

async function displayTitleFromRecord(record: InventoryRecord): Promise<string | null> {
  const title = await readSwarmTitle(record)
  return typeof title === 'string' && title.trim() ? title.trim() : null
}

async function targetSlugForRecord(record: InventoryRecord, slugFormat: SlugFormat): Promise<string> {
  const { modelName, versionName } = await resolveRecordTitles(record)
  if (slugFormat === 'versionName') {
    const display = await displayTitleFromRecord(record)
    if (display) {
      const slug = slugifySegment(display)
      if (slug) return slug
    }
  }
  return buildModelSlug(slugFormat, modelName, versionName, record.baseModel, record.author)
}

async function moveRequiredModelFile(from: string, to: string): Promise<void> {
  if (from === to) return
  const fromExists = await pathExists(from)
  const toExists = await pathExists(to)
  if (fromExists && toExists) throw new Error(`Target file already exists: ${to}`)
  if (fromExists) {
    await ensureDir(dirname(to))
    await rename(from, to)
    return
  }
  if (!toExists) throw new Error(`Model file not found: ${from}`)
}

async function moveOptionalSidecar(from: string, to: string): Promise<void> {
  if (from === to) return
  if (!(await pathExists(from))) return
  if (await pathExists(to)) return
  await ensureDir(dirname(to))
  await rename(from, to)
}

async function renameRecordSlug(record: InventoryRecord, targetSlug: string): Promise<InventoryRecord> {
  const existingSlugs = inventory.getSlugsInFolder(record.outputFolder).filter((s) => s !== record.slug)
  const slug = resolveUniqueSlug(targetSlug, existingSlugs)
  if (slug === record.slug) return record

  const ext = basename(record.modelPath).includes('.')
    ? basename(record.modelPath).split('.').pop()
    : 'safetensors'

  const newModelPath = join(record.outputFolder, `${slug}.${ext}`)
  const newPreviewPath = join(record.outputFolder, `${slug}.preview.jpg`)
  const newSwarmPath = join(record.outputFolder, `${slug}.swarm.json`)

  await moveRequiredModelFile(record.modelPath, newModelPath)
  await moveOptionalSidecar(record.previewPath, newPreviewPath)
  await moveOptionalSidecar(record.swarmPath, newSwarmPath)

  const updated: InventoryRecord = {
    ...(inventory.getVersion(record.versionId) ?? record),
    slug,
    modelPath: newModelPath,
    previewPath: newPreviewPath,
    swarmPath: newSwarmPath
  }
  inventory.addVersion(updated)
  return updated
}

const modelExt = (record: InventoryRecord): string | undefined =>
  basename(record.modelPath).includes('.') ? basename(record.modelPath).split('.').pop() : 'safetensors'

/**
 * Dry run: what `syncLibrarySlugs` would do, in the same order and with the same free-name rule. Reads the
 * Swarm titles and checks paths only: no file, inventory row or setting is written.
 */
export async function planLibrarySlugRename(
  slugFormat: SlugFormat,
  options: { signal?: AbortSignal } = {}
): Promise<SlugRenamePlan> {
  const records = [...inventory.getAllVersions()].sort((a, b) => a.versionId - b.versionId)
  const slugsByFolder = new Map<string, string[]>()
  for (const record of records) {
    const list = slugsByFolder.get(record.outputFolder) ?? []
    list.push(record.slug)
    slugsByFolder.set(record.outputFolder, list)
  }
  const plan: SlugRenamePlan = { format: slugFormat, total: records.length, toRename: 0, matched: 0, skipped: 0, blocked: 0, samples: [] }
  for (const record of records) {
    if (options.signal?.aborted) break
    let target: string
    try {
      target = await targetSlugForRecord(record, slugFormat)
    } catch {
      plan.blocked++
      continue
    }
    if (target === record.slug) {
      plan.matched++
      continue
    }
    const folderSlugs = slugsByFolder.get(record.outputFolder) ?? []
    const others = folderSlugs.filter((s) => s !== record.slug)
    const slug = resolveUniqueSlug(target, others)
    if (slug === record.slug) {
      plan.skipped++
      continue
    }
    const newModelPath = join(record.outputFolder, `${slug}.${modelExt(record)}`)
    const fromExists = await pathExists(record.modelPath)
    const toExists = await pathExists(newModelPath)
    if (fromExists === toExists) {
      plan.blocked++
      continue
    }
    plan.toRename++
    if (plan.samples.length < RENAME_PLAN_SAMPLES) plan.samples.push({ name: record.modelName, from: record.slug, to: slug })
    slugsByFolder.set(record.outputFolder, [...others, slug])
  }
  return plan
}

let slugSyncRun: Promise<SlugSyncResult> | null = null

/** One rename run at a time; a second call while one runs gets the running one's result. */
export function syncLibrarySlugs(
  slugFormat: SlugFormat,
  onProgress?: (p: LibrarySyncProgress) => void,
  signal?: AbortSignal
): Promise<SlugSyncResult> {
  slugSyncRun ??= runLibrarySlugSync(slugFormat, onProgress, signal).finally(() => {
    slugSyncRun = null
  })
  return slugSyncRun
}

async function runLibrarySlugSync(
  slugFormat: SlugFormat,
  onProgress?: (p: LibrarySyncProgress) => void,
  signal?: AbortSignal
): Promise<SlugSyncResult> {
  let renamed = 0
  let matched = 0
  let skipped = 0
  let failed = 0
  const errors: string[] = []
  const samples: Array<{ name: string; from: string; to: string }> = []
  let stoppedAt: SlugSyncResult['stoppedAt']
  let cancelled = false

  await repairBrokenInventoryPaths()

  const records = [...inventory.getAllVersions()].sort((a, b) => a.versionId - b.versionId)
  const total = records.length

  for (let i = 0; i < records.length; i++) {
    // Cancel stops before the next file; the file being renamed finishes.
    if (signal?.aborted) {
      cancelled = true
      break
    }
    // Other work can change or remove a record while this run awaits the disk.
    const record = inventory.getVersion(records[i].versionId)
    if (!record) continue
    stoppedAt = { current: i + 1, total, modelName: record.modelName }
    onProgress?.({
      phase: 'rename',
      current: i + 1,
      total,
      modelName: record.modelName,
      ...busyAction('renamingFiles')
    })

    try {
      const target = await targetSlugForRecord(record, slugFormat)
      if (target === record.slug) {
        matched++
        continue
      }
      if (samples.length < 5) {
        samples.push({ name: record.modelName, from: record.slug, to: target })
      }
      const next = await renameRecordSlug(record, target)
      if (next.slug === record.slug) skipped++
      else renamed++
    } catch (err) {
      failed++
      const msg = err instanceof Error ? err.message : String(err)
      errors.push(`${record.modelName}: ${msg}`)
    }
  }

  const repaired = await repairBrokenInventoryPaths()
  resetLibraryDiskSyncCache()

  return {
    format: slugFormat, renamed, matched, skipped, failed, repaired, errors, samples, cancelled,
    ...(cancelled && stoppedAt ? { stoppedAt } : {})
  }
}
