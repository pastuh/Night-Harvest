import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, memo, startTransition, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'

import type { InventoryRecord, TagFolderRule } from '../../../shared/types'
import { tagsEqual, fuzzyTagMatch, tagAliasMatch } from '../../../shared/tag-fuzzy'
import {
  findRuleForTag,
  subfolderNameForRule,
  formatTagFolderDisplay,
  isCustomTagFolderRule,
  parseTagRuleNames,
  ruleCoversTag,
  countLibraryTagFolderReconcileAsync,
  listLibraryTagFolderReconcileAsync,
  withReconcilePreviewWinner,
  type TagFolderReconcilePreviewItem,
  countInventoryUnderFolderPath,
  expandCivitaiTagNames,
  tagFolderFilterMatch,
  getRulePriority,
  storedTagPriority,
  normalizeTagPriority,
  stepTagPriority,
  DEFAULT_TAG_FOLDER_PRIORITY
} from '../../../shared/tag-routing'
import { TagAutocompleteInput } from './TagAutocompleteInput'
import { PageToolbar } from './page/PageToolbar'
import { ConfirmModal } from './ConfirmModal'
import { TagFolderReconcilePreviewPage } from './TagFolderReconcilePreviewPage'
import { TagsBlockApplyModal, type TagsBlockApplyState } from './TagsBlockApplyModal'
import { useT } from '../i18n/context'
import { useUnsavedEditor } from '../hooks/useUnsavedGuard'
import { useTagDisplayNames } from '../hooks/useTagDisplayNames'
import { concealedTagKey, makeTagVisibility } from '../tag-visibility'

const EMPTY_TAGS: string[] = []

interface Props {
  rules: TagFolderRule[]
  tagSuggestions?: string[]
  inventory?: InventoryRecord[]
  loraFolder: string
  checkpointFolder: string
  /** When false, skip the bulk-move confirmation dialog. Default true. */
  confirmTagFolderMoves?: boolean
  /** Permanent ban-by-tag — skip auto-download (same as permanent ban list). */
  bannedTags?: string[]
  onBannedTagsChange?: (tags: string[]) => Promise<void>
  /** Show Ban × on Move misplaced cards (same as Library Ban on). */
  banFunctionMode?: boolean
  onBanFunctionModeChange?: (enabled: boolean) => void
  /** Library tag counts in the table (Settings → Tag stats). Default off. */
  showTagStats?: boolean
  /** Tags hidden with the × (display only) and Settings "Show hidden tags". */
  concealedTags?: string[]
  showConcealedTags?: boolean
  onConcealedTagsChange?: (tags: string[]) => Promise<void> | void
  defaultLinkDomain?: import('../../../shared/types').CivitaiDomain
  /** Model details overlay open — keep Move misplaced under it. */
  detailOpen?: boolean
  onOpenModelDetail?: (target: import('./ModelDetailPage').ModelDetailTarget) => void
  onSave: (rules: TagFolderRule[]) => Promise<void>
  onFilterLibrary?: (tag: string) => void
  onRefresh?: () => Promise<void>
  onMoveStatus?: (message: string | null) => void
  /** Prefill search from Library card tag click. */
  focusSearchTag?: string | null
  onFocusSearchHandled?: () => void
}

function newId(): string {
  return crypto.randomUUID()
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error'
type SortKey = 'name' | 'count'
type SortDir = 'asc' | 'desc'

const LETTERS = 'abcdefghijklmnopqrstuvwxyz'.split('')
/** The most table rows one search lists from the tag pool (matches, not tags checked). */
const SEARCH_MATCH_CAP = 4_000

function tagPinKey(tag: string): string {
  return tag.trim().toLowerCase()
}

/** Match typed tag to an existing pool label (case / plural) or return trimmed input. */
function resolveCanonicalTableTag(raw: string, pool: Map<string, string>): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const keyed = pool.get(tagPinKey(trimmed))
  if (keyed) return keyed
  for (const existing of pool.values()) {
    if (tagAliasMatch(trimmed, existing)) return existing
  }
  return trimmed
}

function normalizeRules(
  rules: TagFolderRule[],
  loraFolder: string,
  checkpointFolder: string
): TagFolderRule[] {
  return rules
    .filter((r) => {
      const names = parseTagRuleNames(r.tagName)
      if (!names.length) return false
      return true
    })
    .map((r) => ({
      ...r,
      tagName: parseTagRuleNames(r.tagName).join(', '),
      folderPath: r.folderPath.trim(),
      subfolderName: r.subfolderName?.trim() || undefined,
      priority: storedTagPriority(r.priority),
      customAssignment: r.customAssignment ? true : undefined,
      assignmentModelType: r.customAssignment
        ? r.assignmentModelType === 'Checkpoint'
          ? 'Checkpoint'
          : r.assignmentModelType === 'LORA'
            ? 'LORA'
            : undefined
        : undefined,
      assignmentBaseModel: r.customAssignment
        ? r.assignmentBaseModel?.trim() || undefined
        : undefined
    }))
}

type CustomAssignmentRowProps = {
  rule: TagFolderRule
  folderCount: number
  showLibraryCount: boolean
  baseModelSuggestions: string[]
  onCommit: (id: string, patch: Partial<TagFolderRule>) => void
  onPickFolder: (id: string) => void
  onRemove: (id: string) => void
  onFilterLibrary?: (tag: string) => void
}

/**
 * Local input state so typing does not rebuild the whole Tags tab (inventory reconcile + tag table).
 * Debounced commit keeps Save/dirty in sync without per-keystroke full-tab work.
 */
const CustomAssignmentRow = memo(function CustomAssignmentRow({
  rule,
  folderCount,
  showLibraryCount,
  baseModelSuggestions,
  onCommit,
  onPickFolder,
  onRemove,
  onFilterLibrary
}: CustomAssignmentRowProps) {
  const t = useT()
  const [tagName, setTagName] = useState(rule.tagName)
  const [folderPath, setFolderPath] = useState(rule.folderPath)
  const [baseModel, setBaseModel] = useState(rule.assignmentBaseModel ?? '')
  const commitTimer = useRef<number | null>(null)

  useEffect(() => setTagName(rule.tagName), [rule.tagName])
  useEffect(() => setFolderPath(rule.folderPath), [rule.folderPath])
  useEffect(() => setBaseModel(rule.assignmentBaseModel ?? ''), [rule.assignmentBaseModel])
  useEffect(
    () => () => {
      if (commitTimer.current) window.clearTimeout(commitTimer.current)
    },
    []
  )

  const flushCommit = useCallback(
    (patch: Partial<TagFolderRule>) => {
      if (commitTimer.current) {
        window.clearTimeout(commitTimer.current)
        commitTimer.current = null
      }
      onCommit(rule.id, patch)
    },
    [onCommit, rule.id]
  )

  const scheduleCommit = useCallback(
    (patch: Partial<TagFolderRule>) => {
      if (commitTimer.current) window.clearTimeout(commitTimer.current)
      commitTimer.current = window.setTimeout(() => {
        commitTimer.current = null
        onCommit(rule.id, patch)
      }, 350)
    },
    [onCommit, rule.id]
  )

  const filterTag = parseTagRuleNames(tagName)[0] ?? tagName.trim()

  return (
    <div className="card tags-rule-card">
      <div className="row tags-rule-row">
        <div className="field tags-rule-names" style={{ margin: 0 }}>
          <label>{t('tagsTab.customTagName')}</label>
          <input
            value={tagName}
            onChange={(e) => {
              const v = e.target.value
              setTagName(v)
              scheduleCommit({ tagName: v })
            }}
            onBlur={() => {
              if (tagName !== rule.tagName) flushCommit({ tagName })
            }}
            placeholder={t('tagsTab.customTagPlaceholder')}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <div className="field tags-rule-folder" style={{ margin: 0, flex: 2 }}>
          <label>
            {t('tagsTab.ruleFolder')}
            {showLibraryCount && (
              <span className="tags-rule-folder-count muted">
                {' '}
                · {folderCount} {t('tagsTab.inLibrary')}
              </span>
            )}
          </label>
          <div className="row">
            <input
              value={folderPath}
              onChange={(e) => {
                const v = e.target.value
                setFolderPath(v)
                scheduleCommit({ folderPath: v })
              }}
              onBlur={() => {
                if (folderPath !== rule.folderPath) flushCommit({ folderPath })
              }}
            />
            <button type="button" onClick={() => onPickFolder(rule.id)} style={{ flex: 'none' }}>
              {t('common.browse')}
            </button>
          </div>
        </div>
        <div className="field tags-rule-type" style={{ margin: 0, minWidth: '7.5rem' }}>
          <label>{t('tagsTab.ruleModelType')}</label>
          <select
            value={
              rule.assignmentModelType === 'Checkpoint'
                ? 'Checkpoint'
                : rule.assignmentModelType === 'LORA'
                  ? 'LORA'
                  : ''
            }
            onChange={(e) => {
              const v = e.target.value
              flushCommit({
                assignmentModelType:
                  v === 'Checkpoint' ? 'Checkpoint' : v === 'LORA' ? 'LORA' : undefined
              })
            }}
          >
            <option value="">{t('tagsTab.modelTypeUnspecified')}</option>
            <option value="LORA">{t('tagsTab.modelTypeLora')}</option>
            <option value="Checkpoint">{t('tagsTab.modelTypeCheckpoint')}</option>
          </select>
        </div>
        <div className="field tags-rule-base" style={{ margin: 0, flex: 1, minWidth: '8rem' }}>
          <label>{t('tagsTab.ruleBaseModel')}</label>
          <input
            list={`custom-base-models-${rule.id}`}
            value={baseModel}
            onChange={(e) => {
              const v = e.target.value
              setBaseModel(v)
              scheduleCommit({ assignmentBaseModel: v })
            }}
            onBlur={() => {
              const prev = rule.assignmentBaseModel ?? ''
              if (baseModel !== prev) flushCommit({ assignmentBaseModel: baseModel })
            }}
            placeholder={t('tagsTab.ruleBaseModelPlaceholder')}
          />
          <datalist id={`custom-base-models-${rule.id}`}>
            {baseModelSuggestions.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </div>
        {onFilterLibrary && filterTag ? (
          <button
            type="button"
            className="tag-library-filter-btn"
            style={{ flex: 'none', alignSelf: 'end' }}
            title={t('tagsTab.showInLibrary')}
            onClick={() => {
              if (tagName !== rule.tagName) flushCommit({ tagName })
              onFilterLibrary(filterTag)
            }}
          >
            →
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => onRemove(rule.id)}
          style={{ flex: 'none', alignSelf: 'end' }}
        >
          {t('tagsTab.removeRule')}
        </button>
      </div>
    </div>
  )
})

export function TagsTab({
  rules,
  tagSuggestions = [],
  inventory = [],
  loraFolder,
  checkpointFolder,
  confirmTagFolderMoves = true,
  bannedTags = [],
  onBannedTagsChange,
  banFunctionMode = false,
  onBanFunctionModeChange,
  showTagStats = false,
  concealedTags = EMPTY_TAGS,
  showConcealedTags = false,
  onConcealedTagsChange,
  defaultLinkDomain = 'com',
  detailOpen = false,
  onOpenModelDetail,
  onSave,
  onFilterLibrary,
  onRefresh,
  onMoveStatus,
  focusSearchTag,
  onFocusSearchHandled
}: Props) {
  const t = useT()
  const [draft, setDraft] = useState<TagFolderRule[]>(rules)
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [librarySearch, setLibrarySearch] = useState('')
  const deferredLibrarySearch = useDeferredValue(librarySearch)
  const [tableHeight, setTableHeight] = useState(() => {
    try {
      const raw = localStorage.getItem('csd:tags-table-height')
      const n = raw ? Number(raw) : NaN
      return Number.isFinite(n) ? Math.min(900, Math.max(200, n)) : 420
    } catch {
      return 420
    }
  })
  const tableResizeRef = useRef<{ startY: number; startH: number } | null>(null)

  const onTableResizeStart = useCallback((e: ReactMouseEvent) => {
    e.preventDefault()
    tableResizeRef.current = { startY: e.clientY, startH: tableHeight }
    const onMove = (ev: MouseEvent) => {
      const start = tableResizeRef.current
      if (!start) return
      const next = Math.min(900, Math.max(200, start.startH + (ev.clientY - start.startY)))
      setTableHeight(next)
    }
    const onUp = () => {
      tableResizeRef.current = null
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      setTableHeight((h) => {
        try {
          localStorage.setItem('csd:tags-table-height', String(h))
        } catch {
          /* ignore */
        }
        return h
      })
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }, [tableHeight])
  const [folderFilter, setFolderFilter] = useState('')
  const [letterFilter, setLetterFilter] = useState<string | null>(null)
  const [sortKey, setSortKey] = useState<SortKey>('name')
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  const [massAssign, setMassAssign] = useState(false)
  const [massSelected, setMassSelected] = useState<Set<string>>(() => new Set())
  const [massFolderName, setMassFolderName] = useState('')
  const [hideAssigned, setHideAssigned] = useState(false)
  const [hideSingles, setHideSingles] = useState(false)

  useEffect(() => {
    if (showTagStats) return
    setHideSingles(false)
    setSortKey((key) => (key === 'count' ? 'name' : key))
  }, [showTagStats])
  /** Exact tag label(s) pinned in the table after assign — cleared by search or next assign. */
  const [pinnedAssignLabels, setPinnedAssignLabels] = useState<string[]>([])
  /** A row pinned by a card or the search Add moves to the top; an assign, Mass assign or priority change in the
   * table keeps the row in place (the pin then only keeps it listed). */
  const [pinnedFirst, setPinnedFirst] = useState(false)
  /** Tags added manually via search Add — shown in table even when not in library yet. */
  const [manualTableTags, setManualTableTags] = useState<string[]>([])
  const hideAssignedRef = useRef(hideAssigned)
  hideAssignedRef.current = hideAssigned
  const [customOpen, setCustomOpen] = useState(false)
  /** Blank rows from "Add custom assignment" — not auto table rules (those use empty folderPath too). */
  const [pendingCustomIds, setPendingCustomIds] = useState<Set<string>>(() => new Set())
  /** File moves / reconcile — status shows but UI stays interactive (no global wait lock). */
  const [backgroundMoving, setBackgroundMoving] = useState(false)
  const [folderEditTag, setFolderEditTag] = useState<string | null>(null)
  // The field's blur commits 120 ms late from an old render; this says which field is open now.
  const folderEditTagRef = useRef<string | null>(null)
  const [folderEditValue, setFolderEditValue] = useState('')
  /**
   * Display labels for table rows (key = original Civitai / pool tag). Matching stays on the key. Stored in
   * main (`tagDisplayNames`); the old localStorage map is imported once.
   */
  const { names: tagLabels } = useTagDisplayNames()
  const [blockApply, setBlockApply] = useState<TagsBlockApplyState | null>(null)
  const [pendingConfirm, setPendingConfirm] = useState<{
    message: string
    title: string
    confirmLabel: string
    detail?: ReactNode
    resolve: (ok: boolean) => void
  } | null>(null)
  const [reconcilePreviewOpen, setReconcilePreviewOpen] = useState(false)
  const [reconcilePreviewLoading, setReconcilePreviewLoading] = useState(false)
  const [reconcilePreviewItems, setReconcilePreviewItems] = useState<TagFolderReconcilePreviewItem[]>(
    []
  )
  const statusClearTimer = useRef<number | null>(null)

  const askConfirm = useCallback(
    (message: string, detail?: ReactNode) =>
      new Promise<boolean>((resolve) => {
        setPendingConfirm({
          message,
          title: t('tagsTab.confirmMoveTitle'),
          confirmLabel: t('tagsTab.confirmMove'),
          detail,
          resolve
        })
      }),
    [t]
  )

  const closeConfirm = (ok: boolean) => {
    pendingConfirm?.resolve(ok)
    setPendingConfirm(null)
  }

  const setStatusMessage = useCallback(
    (message: string | null, autoClearMs?: number) => {
      if (statusClearTimer.current) {
        window.clearTimeout(statusClearTimer.current)
        statusClearTimer.current = null
      }
      onMoveStatus?.(message)
      if (message && autoClearMs) {
        statusClearTimer.current = window.setTimeout(() => onMoveStatus?.(null), autoClearMs)
      }
    },
    [onMoveStatus]
  )

  useEffect(
    () => () => {
      if (statusClearTimer.current) window.clearTimeout(statusClearTimer.current)
    },
    []
  )

  const tagCountMap = useMemo(() => {
    const map = new Map<string, number>()
    if (!showTagStats) return map
    for (const rec of inventory) {
      for (const raw of expandCivitaiTagNames(rec.civitaiTags)) {
        const key = raw.trim().toLowerCase()
        if (!key) continue
        map.set(key, (map.get(key) ?? 0) + 1)
      }
    }
    return map
  }, [inventory, showTagStats])

  const countForTag = useCallback(
    (tag: string) => tagCountMap.get(tag.trim().toLowerCase()) ?? 0,
    [tagCountMap]
  )

  const pinAssignLabels = useCallback((tags: string[]) => {
    setPinnedAssignLabels(tags)
  }, [])

  const clearPinnedAssign = useCallback(() => {
    setPinnedAssignLabels([])
    setPinnedFirst(false)
  }, [])

  const isPinnedAssignLabel = useCallback(
    (tag: string) => pinnedAssignLabels.some((pinned) => tagsEqual(pinned, tag)),
    [pinnedAssignLabels]
  )

  const prepareAssignDraft = useCallback((tags: string[], nextDraft: TagFolderRule[]) => {
    setPinnedAssignLabels(tags)
    setPinnedFirst(false)
    setDraft(nextDraft)
  }, [])

  const isHiddenByHideAssigned = useCallback(
    (tag: string) => {
      if (!hideAssigned) return false
      if (isPinnedAssignLabel(tag)) return false
      if (!findRuleForTag(tag, draft)) return false
      return true
    },
    [hideAssigned, draft, isPinnedAssignLabel]
  )

  const displayNameFor = useCallback(
    (tag: string) => {
      const label = tagLabels[tagPinKey(tag)]?.trim()
      return label || tag
    },
    [tagLabels]
  )

  useEffect(() => {
    if (backgroundMoving) return
    if (hideAssigned && pinnedAssignLabels.length > 0) return
    setDraft(rules)
    // Preserve pendingCustomIds that still exist as in-progress draft rows.
    // Saved customAssignment rules stay visible via isCustomTagFolderRule / customAssignment.
    setPendingCustomIds((prev) => {
      if (!prev.size) return prev
      const ruleIds = new Set(rules.map((r) => r.id))
      const next = new Set<string>()
      for (const id of prev) {
        if (ruleIds.has(id)) next.add(id)
      }
      return next.size === prev.size ? prev : next
    })
    setSaveState('idle')
    setSaveError(null)
  }, [rules, backgroundMoving, hideAssigned, pinnedAssignLabels.length])

  const tableTagPool = useMemo(() => {
    const byKey = new Map<string, string>()
    for (const tag of tagSuggestions) {
      byKey.set(tagPinKey(tag), tag)
    }
    for (const tag of manualTableTags) {
      byKey.set(tagPinKey(tag), tag)
    }
    for (const tag of pinnedAssignLabels) {
      byKey.set(tagPinKey(tag), tag)
    }
    for (const rule of draft) {
      for (const name of parseTagRuleNames(rule.tagName)) {
        const key = tagPinKey(name)
        if (!byKey.has(key)) byKey.set(key, name)
      }
    }
    return [...byKey.values()]
  }, [tagSuggestions, manualTableTags, pinnedAssignLabels, draft])

  useEffect(() => {
    const raw = focusSearchTag?.trim()
    if (!raw) return
    const pool = new Map<string, string>()
    for (const tag of tableTagPool) {
      pool.set(tagPinKey(tag), tag)
    }
    const canonical = resolveCanonicalTableTag(raw, pool) ?? raw
    setLibrarySearch(canonical)
    setLetterFilter(null)
    setFolderFilter('')
    // Opening from Library/Browse to assign — show the row even if Hide assigned is on.
    setHideAssigned(false)
    setPinnedAssignLabels([canonical])
    setPinnedFirst(true)
    setManualTableTags((prev) => {
      if (prev.some((t) => tagsEqual(t, canonical))) return prev
      return [...prev, canonical]
    })
    onFocusSearchHandled?.()
    // Only react to a new focus token — not tableTagPool churn (that cleared focus before paint).
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: process each focusSearchTag once
  }, [focusSearchTag])

  useEffect(() => {
    if (saveState !== 'saved') return
    const timer = window.setTimeout(() => setSaveState('idle'), 2500)
    return () => window.clearTimeout(timer)
  }, [saveState])

  useEffect(() => {
    if (!massAssign) {
      setMassSelected(new Set())
      setMassFolderName('')
    }
  }, [massAssign])

  // Custom section: customAssignment rows + fully custom disk paths + in-progress Add rows.
  const customRules = useMemo(
    () =>
      draft.filter(
        (r) =>
          r.customAssignment ||
          isCustomTagFolderRule(r, loraFolder, checkpointFolder) ||
          pendingCustomIds.has(r.id)
      ),
    [draft, loraFolder, checkpointFolder, pendingCustomIds]
  )

  // Only scan inventory while the panel is open — and match by folder path only (cheap).
  const deferredInventory = useDeferredValue(inventory)
  const customFolderCounts = useMemo(() => {
    if (!customOpen || !deferredInventory.length || !customRules.length) {
      return {} as Record<string, number>
    }
    const counts: Record<string, number> = {}
    for (const rule of customRules) {
      counts[rule.id] = countInventoryUnderFolderPath(rule.folderPath, deferredInventory)
    }
    return counts
  }, [customOpen, customRules, deferredInventory])

  const availableLetters = useMemo(() => {
    const set = new Set<string>()
    for (const tag of tagSuggestions) {
      const c = tag[0]?.toLowerCase()
      if (c && /[a-z]/.test(c)) set.add(c)
    }
    return set
  }, [tagSuggestions])

  const folderNameSuggestions = useMemo(() => {
    const set = new Set<string>()
    for (const rule of draft) {
      if (isCustomTagFolderRule(rule, loraFolder, checkpointFolder)) continue
      const name = rule.subfolderName?.trim() || parseTagRuleNames(rule.tagName)[0]?.trim()
      if (name) set.add(name)
    }
    return [...set].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
  }, [draft, loraFolder, checkpointFolder])

  const folderFilterActive = folderFilter.trim().length > 0

  const tagMatchesFolderFilter = useCallback(
    (tag: string) => {
      if (!folderFilterActive) return true
      const rule = findRuleForTag(tag, draft)
      if (!rule) return false
      return tagFolderFilterMatch(tag, folderFilter, rule, loraFolder, checkpointFolder)
    },
    [folderFilter, folderFilterActive, draft, loraFolder, checkpointFolder]
  )

  const tagVisibility = useMemo(
    () => makeTagVisibility(concealedTags, showConcealedTags),
    [concealedTags, showConcealedTags]
  )

  // Live search while a Library→assign pin is active — deferred search lagged the row ~1 frame
  // and could still trigger a full-pool scan before the needle landed. One effective value, so without a pin the
  // table follows the deferred search only (not rebuilt per keystroke).
  const tableSearchText = pinnedAssignLabels.length > 0 ? librarySearch : deferredLibrarySearch
  const libraryTags = useMemo(() => {
    const searchText = tableSearchText
    const searchNeedles = parseTagRuleNames(searchText).map((n) => n.toLowerCase())
    const hasSearch = searchNeedles.length > 0
    const assignFocus = pinnedAssignLabels.length > 0 && hasSearch

    const matchesTagSearch = (tag: string) => {
      if (letterFilter && !tag.toLowerCase().startsWith(letterFilter)) return false
      if (!hasSearch) return true
      const lower = tag.toLowerCase()
      const label = displayNameFor(tag)
      const labelLower = label.toLowerCase()
      return searchNeedles.some((q) => {
        // Cheap path first — fuzzy over a huge pool is what froze Tag folders for seconds.
        if (lower.includes(q) || labelLower.includes(q)) return true
        if (lower.startsWith(q) || labelLower.startsWith(q)) return true
        // Assign-from-card: pin is enough; skip fuzzy so the target row paints instantly.
        if (assignFocus) return false
        return (
          fuzzyTagMatch(q, tag) ||
          fuzzyTagMatch(q, label) ||
          tagAliasMatch(q, tag) ||
          tagAliasMatch(q, label)
        )
      })
    }

    const rowMap = new Map<string, { tag: string; count: number }>()

    // Assign-from-card: pinned rows first so the target tag appears without waiting on a full pool scan.
    for (const tag of pinnedAssignLabels) {
      if (folderFilterActive && !tagMatchesFolderFilter(tag)) continue
      rowMap.set(tagPinKey(tag), { tag, count: countForTag(tag) })
    }

    // Always include configured Tag Folders rules so assigned rows are not lost to the pool cap.
    if (!hasSearch && !letterFilter && !assignFocus) {
      for (const rule of draft) {
        for (const tag of parseTagRuleNames(rule.tagName)) {
          if (folderFilterActive && !tagMatchesFolderFilter(tag)) continue
          if (!folderFilterActive && isHiddenByHideAssigned(tag)) continue
          const count = countForTag(tag)
          if (hideSingles && count === 1 && !isPinnedAssignLabel(tag)) continue
          rowMap.set(tagPinKey(tag), { tag, count })
        }
      }
    }

    // With an active search, scan the whole pool and cap the matches (a cap on the tags checked would silently drop
    // every match past the first 4000 tags).
    // Assign focus: tiny scan — pinned row is already in the table.
    // No letter/search: cap extra pool rows so opening Tag Folders does not mount thousands of <tr>.
    const searchScan = hasSearch && !assignFocus
    const poolScanLimit = assignFocus ? 250 : searchScan || letterFilter ? tableTagPool.length : 400
    let scanned = 0
    let matched = 0
    for (const tag of tableTagPool) {
      if (scanned >= poolScanLimit) break
      if (searchScan && matched >= SEARCH_MATCH_CAP) break
      scanned++
      if (folderFilterActive) {
        if (!tagMatchesFolderFilter(tag)) continue
      } else if (isHiddenByHideAssigned(tag)) {
        continue
      }
      if (!matchesTagSearch(tag)) continue
      const count = countForTag(tag)
      if (hideSingles && count === 1 && !isPinnedAssignLabel(tag)) continue
      rowMap.set(tagPinKey(tag), { tag, count })
      matched++
    }

    for (const tag of manualTableTags) {
      if (folderFilterActive && !tagMatchesFolderFilter(tag)) continue
      if (!matchesTagSearch(tag)) continue
      const count = countForTag(tag)
      if (hideSingles && count === 1 && !isPinnedAssignLabel(tag)) continue
      rowMap.set(tagPinKey(tag), { tag, count })
    }

    const rows = [...rowMap.values()].filter((row) => !tagVisibility.isHidden(row.tag))
    const pinKeys = new Set(pinnedAssignLabels.map(tagPinKey))
    rows.sort((a, b) => {
      const aPin = pinKeys.has(tagPinKey(a.tag))
      const bPin = pinKeys.has(tagPinKey(b.tag))
      if (pinnedFirst && aPin !== bPin) return aPin ? -1 : 1
      if (sortKey === 'count') {
        const diff = a.count - b.count
        return sortDir === 'asc' ? diff : -diff
      }
      const cmp = a.tag.localeCompare(b.tag, undefined, { sensitivity: 'base' })
      return sortDir === 'asc' ? cmp : -cmp
    })
    return rows
  }, [
    tableTagPool,
    tableSearchText,
    folderFilterActive,
    tagMatchesFolderFilter,
    letterFilter,
    sortKey,
    sortDir,
    countForTag,
    isHiddenByHideAssigned,
    isPinnedAssignLabel,
    hideSingles,
    displayNameFor,
    pinnedAssignLabels,
    pinnedFirst,
    manualTableTags,
    draft,
    tagVisibility
  ])

  const tagPoolCount = useMemo(() => {
    const visible = (tag: string) => {
      if (folderFilterActive && !tagMatchesFolderFilter(tag)) return false
      if (!folderFilterActive && isHiddenByHideAssigned(tag)) return false
      if (hideSingles && countForTag(tag) === 1 && !isPinnedAssignLabel(tag)) return false
      return true
    }
    return tableTagPool.filter(visible).length
  }, [
    tableTagPool,
    folderFilterActive,
    tagMatchesFolderFilter,
    hideAssigned,
    isHiddenByHideAssigned,
    hideSingles,
    countForTag,
    isPinnedAssignLabel
  ])

  const allVisibleMassSelected =
    massAssign &&
    libraryTags.length > 0 &&
    libraryTags.every(({ tag }) => massSelected.has(tag))

  const toggleSelectAllVisible = () => {
    if (allVisibleMassSelected) setMassSelected(new Set())
    else setMassSelected(new Set(libraryTags.map(({ tag }) => tag)))
  }

  const isTagAssigned = (tag: string) => !!findRuleForTag(tag, draft)

  const folderDisplayForTag = (tag: string) => {
    const rule = findRuleForTag(tag, draft)
    if (!rule) return ''
    return formatTagFolderDisplay(rule, tag, loraFolder, checkpointFolder)
  }

  const canEditFolderForTag = (tag: string) => {
    const rule = findRuleForTag(tag, draft)
    return rule && !isCustomTagFolderRule(rule, loraFolder, checkpointFolder)
  }

  // Tags come from the models, so a click on a tag assigns (or edits) its folder; there is no tag rename.
  const startFolderEdit = (tag: string, opts?: { force?: boolean }) => {
    if (!opts?.force && (backgroundMoving || massAssign)) return
    const rule = findRuleForTag(tag, draft)
    if (rule && isCustomTagFolderRule(rule, loraFolder, checkpointFolder)) return
    folderEditTagRef.current = tag
    setFolderEditTag(tag)
    setFolderEditValue(rule ? subfolderNameForRule(rule, tag) : '')
  }

  const cancelFolderEdit = () => {
    folderEditTagRef.current = null
    setFolderEditTag(null)
    setFolderEditValue('')
  }

  const moveTagsAfterRuleChange = async (
    _tagsInRule: string[],
    _routingTag: string,
    scopeToCivitaiTags?: string[]
  ) => {
    // Default: full library (folder / priority edits can change winners widely).
    // Pass scopeToCivitaiTags for fresh tag assign / mass assign.
    const result = await window.api.reconcileTagFolders(
      scopeToCivitaiTags?.length ? { onlyCivitaiTags: scopeToCivitaiTags } : undefined
    )
    return {
      moved: result.moved,
      skipped: result.skipped,
      queueUpdated: result.queueUpdated
    }
  }

  // Heavy O(library × rules) walk — never run synchronously on Tags open / search paint.
  const deferredDraft = useDeferredValue(draft)
  const [reconcilePendingCount, setReconcilePendingCount] = useState(0)
  const [reconcileCountReady, setReconcileCountReady] = useState(false)
  const reconcileListCancelRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    // Preview already has its own full scan — don't fight it with a parallel recount.
    if (reconcilePreviewOpen || backgroundMoving) return

    let cancelled = false
    let idleId: number | undefined
    let timer = 0

    const run = async () => {
      const n = await countLibraryTagFolderReconcileAsync(
        deferredInventory,
        deferredDraft,
        loraFolder,
        checkpointFolder,
        { cancelled: () => cancelled, yieldEvery: 32 }
      )
      if (cancelled) return
      setReconcilePendingCount(n)
      setReconcileCountReady(true)
    }

    // Keep previous count visible while a debounced recount runs (avoids button flicker).
    timer = window.setTimeout(() => {
      const start = () => {
        if (cancelled) return
        void run()
      }
      const ric = window.requestIdleCallback
      if (typeof ric === 'function') {
        idleId = ric(start, { timeout: 1200 })
      } else {
        start()
      }
    }, 450)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
      if (idleId != null && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleId)
      }
    }
  }, [
    deferredInventory,
    deferredDraft,
    loraFolder,
    checkpointFolder,
    reconcilePreviewOpen,
    backgroundMoving
  ])

  const openReconcilePreview = async () => {
    if (backgroundMoving || reconcilePreviewOpen) return
    reconcileListCancelRef.current?.()
    let cancelled = false
    reconcileListCancelRef.current = () => {
      cancelled = true
    }
    setReconcilePreviewOpen(true)
    setReconcilePreviewLoading(true)
    setReconcilePreviewItems([])
    requestAnimationFrame(() => {
      const content = document.querySelector('.content')
      if (content instanceof HTMLElement) content.scrollTop = 0
    })
    try {
      const items = await listLibraryTagFolderReconcileAsync(
        deferredInventory,
        draft,
        loraFolder,
        checkpointFolder,
        { cancelled: () => cancelled, yieldEvery: 32 }
      )
      if (cancelled) return
      setReconcilePreviewItems(items)
      setReconcilePendingCount(items.length)
      setReconcileCountReady(true)
      if (items.length === 0) {
        setStatusMessage(t('tagsTab.reconcileNone'), 5000)
        setReconcilePreviewOpen(false)
      }
    } catch (err) {
      if (cancelled) return
      setStatusMessage(err instanceof Error ? err.message : String(err), 8000)
      setReconcilePreviewOpen(false)
    } finally {
      if (!cancelled) setReconcilePreviewLoading(false)
      if (reconcileListCancelRef.current) reconcileListCancelRef.current = null
    }
  }

  const closeReconcilePreview = () => {
    if (backgroundMoving) return
    reconcileListCancelRef.current?.()
    reconcileListCancelRef.current = null
    setReconcilePreviewOpen(false)
    setReconcilePreviewItems([])
    setReconcilePreviewLoading(false)
  }

  const runLibraryReconcile = async (opts?: { confirm?: boolean }) => {
    const count = reconcileCountReady
      ? reconcilePendingCount
      : await countLibraryTagFolderReconcileAsync(inventory, draft, loraFolder, checkpointFolder)
    if (count === 0) {
      setStatusMessage(t('tagsTab.reconcileNone'), 5000)
      return null
    }
    if (opts?.confirm !== false) {
      if (!(await askConfirm(t('tagsTab.reconcileConfirm', { count })))) {
        return null
      }
    }
    setBackgroundMoving(true)
    setStatusMessage(t('tagsTab.transferring'))
    try {
      const result = await window.api.reconcileTagFolders()
      setStatusMessage(
        t('tagsTab.reconcileDone', {
          moved: result.moved,
          skipped: result.skipped,
          queueUpdated: result.queueUpdated
        }),
        8000
      )
      await onRefresh?.()
      return result
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err), 8000)
      return null
    } finally {
      setBackgroundMoving(false)
    }
  }

  const confirmReconcileFromPreview = async (
    previewItems: TagFolderReconcilePreviewItem[] = reconcilePreviewItems,
    opts?: { keepOpen?: boolean }
  ) => {
    if (!previewItems.length || backgroundMoving) return
    setBackgroundMoving(true)
    setStatusMessage(t('tagsTab.transferring'))
    try {
      const byTag = new Map<string, number[]>()
      for (const item of previewItems) {
        const tag = item.winnerTag.trim()
        if (!tag) continue
        const list = byTag.get(tag)
        if (list) list.push(item.versionId)
        else byTag.set(tag, [item.versionId])
      }
      let moved = 0
      let skipped = 0
      for (const [tag, versionIds] of byTag) {
        const result = await window.api.assignTag(versionIds, tag, { lockRouting: false })
        moved += result.length
        skipped += Math.max(0, versionIds.length - result.length)
      }
      const doneIds = new Set(previewItems.map((i) => i.versionId))
      const remaining = reconcilePreviewItems.filter((i) => !doneIds.has(i.versionId))
      setStatusMessage(
        t('tagsTab.reconcileDone', {
          moved,
          skipped,
          queueUpdated: 0
        }),
        8000
      )
      await onRefresh?.()
      if (opts?.keepOpen && remaining.length > 0) {
        setReconcilePreviewItems(remaining)
        setReconcilePendingCount(remaining.length)
      } else {
        setReconcilePreviewOpen(false)
        setReconcilePreviewItems([])
        setReconcilePendingCount(remaining.length === 0 ? 0 : remaining.length)
      }
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err), 8000)
    } finally {
      setBackgroundMoving(false)
    }
  }

  const commitFolderEdit = async (tag: string, picked?: string) => {
    // A click on another tag opened its field: this late blur must not close it; the user moved on.
    if (folderEditTag !== tag || folderEditTagRef.current !== tag) return
    const rule = findRuleForTag(tag, draft)
    // Enter on a suggestion saves it at once (the field's state has not caught up yet).
    const newName = (picked ?? folderEditValue).trim()
    cancelFolderEdit()
    if (!newName || backgroundMoving) return
    if (!rule) {
      await assignFolder([tag], newName)
      return
    }

    const current = subfolderNameForRule(rule, tag)
    if (newName === current) return

    const updated = draft.map((r) =>
      r.id === rule.id ? { ...r, subfolderName: newName, folderPath: '' } : r
    )
    const tagsInRule = parseTagRuleNames(rule.tagName)
    const routingTag = tagsInRule[0] ?? tag

    prepareAssignDraft([tag], updated)
    setBackgroundMoving(true)
    setStatusMessage(t('tagsTab.transferring'))
    try {
      await persistRules(updated)
      const { moved, skipped } = await moveTagsAfterRuleChange(tagsInRule, routingTag)
      setStatusMessage(
        t('tagsTab.massAssignedMove', {
          count: tagsInRule.length,
          folder: `\\*\\${newName}`,
          moved,
          skipped
        }),
        8000
      )
      await onRefresh?.()
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err), 8000)
    } finally {
      setBackgroundMoving(false)
      pinAssignLabels([tag])
    }
  }

  const commitPriority = async (tag: string, raw: string | number) => {
    const rule = findRuleForTag(tag, draft)
    if (!rule || backgroundMoving) return
    const next = storedTagPriority(
      typeof raw === 'number'
        ? raw
        : raw.trim() === ''
          ? DEFAULT_TAG_FOLDER_PRIORITY
          : raw
    )
    const prev = storedTagPriority(rule.priority)
    if (next === prev) return

    const updated = draft.map((r) =>
      r.id === rule.id ? { ...r, priority: next } : r
    )
    const tagsInRule = parseTagRuleNames(rule.tagName)
    const routingTag = tagsInRule[0] ?? tag

    prepareAssignDraft(tagsInRule, updated)
    setBackgroundMoving(true)
    setStatusMessage(t('tagsTab.transferring'))
    try {
      await persistRules(updated)
      const { moved, skipped } = await moveTagsAfterRuleChange(tagsInRule, routingTag)
      setStatusMessage(
        t('tagsTab.priorityUpdated', {
          tag,
          priority: normalizeTagPriority(next),
          moved,
          skipped
        }),
        8000
      )
      await onRefresh?.()
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err), 8000)
    } finally {
      setBackgroundMoving(false)
      pinAssignLabels([tag])
    }
  }

  const nudgePriority = (tag: string, direction: 1 | -1) => {
    const rule = findRuleForTag(tag, draft)
    if (!rule || backgroundMoving) return
    const next = stepTagPriority(getRulePriority(rule), direction)
    void commitPriority(tag, next)
  }

  const isTagBlocked = (tag: string) =>
    bannedTags.some((h) => h.toLowerCase() === tag.trim().toLowerCase())

  const toggleBlockTag = async (tag: string) => {
    if (!onBannedTagsChange || backgroundMoving || saveState === 'saving' || blockApply) return
    const blocked = isTagBlocked(tag)
    const next = blocked
      ? bannedTags.filter((h) => h.toLowerCase() !== tag.trim().toLowerCase())
      : [...bannedTags, tag.trim()]
    const unsub = blocked
      ? null
      : window.api.onHiddenTagApplyProgress((payload) => {
          setBlockApply(payload)
        })
    if (!blocked) {
      setBlockApply({
        phase: 'purge',
        tags: [tag.trim()],
        scanned: 0,
        total: 0,
        matched: 0,
        purged: 0,
        staleRemoved: 0
      })
    }
    try {
      await onBannedTagsChange(next)
      setStatusMessage(
        blocked
          ? t('tagsTab.tagUnblockedMsg', { tag })
          : t('tagsTab.tagBlockedMsg', { tag }),
        5000
      )
      if (!blocked) {
        setBlockApply((prev) =>
          prev
            ? prev.phase === 'done'
              ? prev
              : { ...prev, phase: 'done', message: undefined, messageMsg: undefined, blockedTag: tag }
            : prev
        )
      }
    } catch (err) {
      setBlockApply(null)
      setStatusMessage(err instanceof Error ? err.message : String(err), 8000)
    } finally {
      unsub?.()
    }
  }

  const persistRules = async (next: TagFolderRule[]) => {
    const cleaned = normalizeRules(next, loraFolder, checkpointFolder)
    setSaveState('saving')
    setSaveError(null)
    try {
      await onSave(cleaned)
      setDraft(cleaned)
      // customAssignment on saved rules keeps them in the Custom section; pending ids are only
      // for in-progress blank rows before Save.
      setPendingCustomIds((prev) => {
        if (!prev.size) return prev
        const savedIds = new Set(cleaned.map((r) => r.id))
        const next = new Set<string>()
        for (const id of prev) {
          if (!savedIds.has(id)) next.add(id)
        }
        return next.size === prev.size && next.size === 0 ? prev : next
      })
      setSaveState('saved')
      // Do not refresh inventory here — rule save is metadata only. Refresh after file moves.
    } catch (err) {
      setSaveState('error')
      setSaveError(err instanceof Error ? err.message : String(err))
      throw err
    }
  }

  const disableAutoTag = async (tag: string) => {
    const rule = draft.find((r) => ruleCoversTag(r, tag))
    if (!rule) return
    const names = parseTagRuleNames(rule.tagName)
    if (names.length <= 1) {
      await persistRules(draft.filter((r) => r.id !== rule.id))
      return
    }
    const remaining = names.filter((n) => !tagsEqual(n, tag))
    if (!remaining.length) {
      await persistRules(draft.filter((r) => r.id !== rule.id))
      return
    }
    await persistRules(
      draft.map((r) => (r.id === rule.id ? { ...r, tagName: remaining.join(', ') } : r))
    )
  }

  /** The × hides the tag; an assigned tag also loses its folder rule (no file moves). It is the
   * row's only ×, so a tag added to the table by hand also leaves the table and the search. */
  const hideTag = async (tag: string) => {
    if (backgroundMoving || massAssign) return
    if (folderEditTagRef.current && tagsEqual(folderEditTagRef.current, tag)) cancelFolderEdit()
    setManualTableTags((prev) => prev.filter((t) => !tagsEqual(t, tag)))
    setPinnedAssignLabels((prev) => prev.filter((t) => !tagsEqual(t, tag)))
    setLibrarySearch((prev) => {
      const names = parseTagRuleNames(prev)
      const kept = names.filter((n) => !tagsEqual(n, tag) && !tagsEqual(n, displayNameFor(tag)))
      return kept.length === names.length ? prev : kept.join(', ')
    })
    try {
      if (draft.some((r) => ruleCoversTag(r, tag))) await disableAutoTag(tag)
      const key = concealedTagKey(tag)
      if (!concealedTags.some((c) => concealedTagKey(c) === key)) await onConcealedTagsChange?.([...concealedTags, tag])
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err), 8000)
    }
  }

  /** Assigning a folder is the only way to unhide a tag. */
  const unhideTags = async (tags: string[]) => {
    const keys = new Set(tags.map(concealedTagKey))
    const next = concealedTags.filter((c) => !keys.has(concealedTagKey(c)))
    if (next.length !== concealedTags.length) await onConcealedTagsChange?.(next)
  }

  const toggleMassSelect = (tag: string) => {
    setMassSelected((prev) => {
      const next = new Set(prev)
      if (next.has(tag)) next.delete(tag)
      else next.add(tag)
      return next
    })
  }

  const applyMassAssign = async () => {
    const name = massFolderName.trim()
    if (!massSelected.size || !name || backgroundMoving) return
    await assignFolder([...massSelected], name, () => {
      setMassSelected(new Set())
      setMassFolderName('')
    })
  }

  /** Mass assign, and a single tag's first folder: save one rule, then move the Library models with those tags. */
  const assignFolder = async (tags: string[], name: string, afterSave?: () => void) => {
    const without = draft.filter((r) => !tags.some((tag) => ruleCoversTag(r, tag)))
    const next = [
      ...without,
      { id: newId(), tagName: tags.join(', '), folderPath: '', subfolderName: name }
    ]
    const routingTag = tags[0]
    prepareAssignDraft(tags, next)
    setBackgroundMoving(true)
    setStatusMessage(t('tagsTab.transferring'))
    try {
      await persistRules(next)
      pinAssignLabels(tags)
      afterSave?.()
      await unhideTags(tags)
      const { moved, skipped } = await moveTagsAfterRuleChange(tags, routingTag, tags)
      setStatusMessage(
        t('tagsTab.massAssignedMove', {
          count: tags.length,
          folder: `\\*\\${name}`,
          moved,
          skipped
        }),
        8000
      )
      await onRefresh?.()
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err), 8000)
    } finally {
      setBackgroundMoving(false)
      pinAssignLabels(tags)
    }
  }

  const update = useCallback((id: string, patch: Partial<TagFolderRule>) => {
    startTransition(() => {
      setDraft((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)))
      setSaveState((s) => (s === 'saved' ? 'idle' : s))
    })
  }, [])

  const remove = useCallback((id: string) => {
    startTransition(() => {
      setDraft((prev) => prev.filter((r) => r.id !== id))
      setPendingCustomIds((prev) => {
        if (!prev.has(id)) return prev
        const next = new Set(prev)
        next.delete(id)
        return next
      })
      setSaveState((s) => (s === 'saved' ? 'idle' : s))
    })
  }, [])

  const pickFolder = useCallback(async (id: string) => {
    const path = await window.api.pickFolder()
    if (path) update(id, { folderPath: path })
  }, [update])

  const addCustomRule = () => {
    const id = newId()
    setDraft([...draft, { id, tagName: '', folderPath: '', customAssignment: true }])
    setPendingCustomIds((prev) => new Set(prev).add(id))
    setCustomOpen(true)
    if (saveState === 'saved') setSaveState('idle')
  }

  const save = async () => {
    try {
      await persistRules(draft)
    } catch {
      /* persistRules sets error */
    }
  }

const dirty = useMemo(() => {
    if (pendingCustomIds.size > 0) return true
    if (draft.length !== rules.length) return true
    // Lightweight field-by-field compare instead of JSON.stringify on every render.
    const savedById = new Map(rules.map((r) => [r.id, r]))
    for (const d of draft) {
      const s = savedById.get(d.id)
      if (!s) return true
      if (d.tagName !== s.tagName || d.folderPath !== s.folderPath) return true
      if ((d.subfolderName ?? '') !== (s.subfolderName ?? '')) return true
      if ((d.priority ?? 1) !== (s.priority ?? 1)) return true
      if (Boolean(d.customAssignment) !== Boolean(s.customAssignment)) return true
      if ((d.assignmentModelType ?? '') !== (s.assignmentModelType ?? '')) return true
      if ((d.assignmentBaseModel ?? '') !== (s.assignmentBaseModel ?? '')) return true
    }
    return false
  }, [draft, rules, pendingCustomIds])

  // Leaving with a dirty draft asks Save and leave / Discard / Stay; quit asks too.
  useUnsavedEditor('tagFolders', {
    labelKey: 'tabs.tagFolders',
    dirty,
    save: async () => {
      if (backgroundMoving) return false
      try {
        await persistRules(draft)
        return true
      } catch {
        return false
      }
    },
    discard: () => {
      setDraft(rules)
      setPendingCustomIds(new Set())
      setSaveState('idle')
      setSaveError(null)
    }
  })

  const baseModelSuggestions = useMemo(() => {
    const set = new Set<string>()
    for (const r of inventory) {
      const bm = r.baseModel?.trim()
      if (bm) set.add(bm)
    }
    return [...set].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
  }, [inventory])

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    else {
      setSortKey(key)
      setSortDir(key === 'count' ? 'desc' : 'asc')
    }
  }

  const addTagsFromSearch = useCallback(() => {
    const names = parseTagRuleNames(librarySearch)
    if (!names.length) return

    const pool = new Map<string, string>()
    for (const tag of tableTagPool) {
      pool.set(tagPinKey(tag), tag)
    }

    const resolved: string[] = []
    const seen = new Set<string>()
    for (const raw of names) {
      const canonical = resolveCanonicalTableTag(raw, pool)
      if (!canonical) continue
      const key = tagPinKey(canonical)
      if (seen.has(key)) continue
      seen.add(key)
      pool.set(key, canonical)
      resolved.push(canonical)
    }
    if (!resolved.length) return

    setManualTableTags((prev) => {
      const byKey = new Map(prev.map((tag) => [tagPinKey(tag), tag]))
      for (const tag of resolved) {
        const key = tagPinKey(tag)
        if (byKey.has(key)) continue
        let aliasHit: string | undefined
        for (const existing of byKey.values()) {
          if (tagAliasMatch(tag, existing)) {
            aliasHit = existing
            break
          }
        }
        if (!aliasHit) byKey.set(key, tag)
      }
      return [...byKey.values()]
    })
    pinAssignLabels(resolved)
    setPinnedFirst(true)
    // Keep search on the added tag(s) so the table shows those results immediately.
    setLibrarySearch(resolved.join(', '))
    setLetterFilter(null)
  }, [librarySearch, tableTagPool, pinAssignLabels])

  /** Add only for names not already in the table pool (existing picks are just search). */
  const canAddFromSearch = useMemo(() => {
    const names = parseTagRuleNames(librarySearch)
    if (!names.length) return false
    return names.some((raw) => {
      const trimmed = raw.trim()
      if (!trimmed) return false
      return !tableTagPool.some(
        (existing) => tagsEqual(existing, trimmed) || tagAliasMatch(trimmed, existing)
      )
    })
  }, [librarySearch, tableTagPool])

  const massApplyReady =
    massSelected.size > 0 &&
    Boolean(massFolderName.trim()) &&
    saveState !== 'saving' &&
    !backgroundMoving

  return (
    <div className={`panel tags-tab${reconcilePreviewOpen ? ' tags-tab-has-reconcile' : ''}`}>
      {reconcilePreviewOpen ? (
        <TagFolderReconcilePreviewPage
          items={reconcilePreviewItems}
          loading={reconcilePreviewLoading}
          moving={Boolean(backgroundMoving)}
          tagRules={draft}
          inventory={inventory}
          tagSuggestions={tableTagPool}
          loraFolder={loraFolder}
          checkpointFolder={checkpointFolder}
          confirmTagFolderMoves={confirmTagFolderMoves}
          defaultLinkDomain={defaultLinkDomain}
          detailOpen={detailOpen}
          banFunctionMode={banFunctionMode}
          onBanFunctionModeChange={onBanFunctionModeChange}
          onBack={closeReconcilePreview}
          onConfirm={(previewItems, opts) => void confirmReconcileFromPreview(previewItems, opts)}
          onSwitchToTag={(versionId, tag, rules) => {
            setReconcilePreviewItems((prev) => {
              const next = prev.map((item) => {
                if (item.versionId !== versionId) return item
                const rec = inventory.find((r) => r.versionId === versionId)
                return withReconcilePreviewWinner(item, tag, rules, loraFolder, checkpointFolder, {
                  outputFolder: rec?.outputFolder ?? item.fromFolder,
                  baseModel: rec?.baseModel ?? item.baseModel,
                  modelType: rec?.modelType
                })
              })
              return [...next].sort((a, b) => {
                const tagCmp = a.winnerTag.localeCompare(b.winnerTag, undefined, {
                  sensitivity: 'base'
                })
                if (tagCmp !== 0) return tagCmp
                return a.modelName.localeCompare(b.modelName, undefined, { sensitivity: 'base' })
              })
            })
          }}
          onSaveTagRules={persistRules}
          onStatus={(message) => setStatusMessage(message, 5000)}
          onItemsChange={setReconcilePreviewItems}
          onRefresh={onRefresh}
          onOpenModelDetail={onOpenModelDetail}
        />
      ) : null}
      <div className="tag-library-browser">
        {/* The toolbar of the list pages (PageToolbar, Missing's layout): row 1 the tag search and the
            folder filter as the pages' type="search" fields (their own clear X), the save status; row 2 the checkbox
            chips, the Mass note and, on the right, Mass and Move misplaced as the pages' mode buttons. */}
        <div className="gallery-panel-head library-panel-head tags-tab-head">
          <PageToolbar
            className="library-results-title-row"
            afterSearch={
              <>
                <TagAutocompleteInput
                  className="tag-library-search"
                  inputType="search"
                  inputClassName="browse-results-search library-model-search"
                  value={librarySearch}
                  onChange={(value) => {
                    if (hideAssignedRef.current) clearPinnedAssign()
                    setLibrarySearch(value)
                  }}
                  suggestions={tableTagPool}
                  placeholder={t('tagsTab.searchPlaceholder')}
                  singleTag
                  matchMode="fuzzy"
                  clearOnEscape
                  onConfirm={canAddFromSearch ? addTagsFromSearch : undefined}
                  confirmText={canAddFromSearch ? t('tagsTab.addTag') : undefined}
                  confirmLabel={canAddFromSearch ? t('tagsTab.addTagHint') : undefined}
                />
                <TagAutocompleteInput
                  className="tag-library-folder-filter"
                  inputType="search"
                  inputClassName="browse-results-search"
                  value={folderFilter}
                  onChange={(value) => {
                    if (hideAssignedRef.current) clearPinnedAssign()
                    setFolderFilter(value)
                  }}
                  suggestions={folderNameSuggestions}
                  placeholder={t('tagsTab.folderFilterPlaceholder')}
                  singleTag
                  matchMode="substring"
                />
                <span
                  className={`tags-save-status ${saveState} ${dirty && saveState === 'idle' ? 'unsaved' : ''}`}
                >
                  {saveState === 'saving' && t('tagsTab.saving')}
                  {saveState === 'saved' && t('tagsTab.saved')}
                  {saveState === 'error' && t('tagsTab.saveFailed')}
                  {saveState === 'idle' && dirty && t('tagsTab.unsaved')}
                  {saveState === 'idle' && !dirty && t('tagsTab.upToDate')}
                </span>
              </>
            }
            filters={
              <>
                <label className="checkbox-field">
                  <input
                    type="checkbox"
                    checked={hideAssigned}
                    onChange={(e) => {
                      setHideAssigned(e.target.checked)
                      clearPinnedAssign()
                    }}
                  />
                  {t('tagsTab.hideAssigned')}
                </label>
                {showTagStats && (
                  <label className="checkbox-field">
                    <input
                      type="checkbox"
                      checked={hideSingles}
                      onChange={(e) => setHideSingles(e.target.checked)}
                    />
                    {t('tagsTab.hideSingles')}
                  </label>
                )}
                {!massAssign ? (
                  <span className="muted tags-mass-off-note">{t('tagsTab.massAssignOffNote')}</span>
                ) : null}
              </>
            }
            filterActions={
              // The pages' mode group (PageToolbar's `browse-mode-toggles`); `tag-library-toolbar` stays a stable hook
              // to find Move misplaced by.
              <div className="browse-mode-toggles tag-library-toolbar">
                <button
                  type="button"
                  className={`btn-sm browse-ban-toggle ${massAssign ? 'tags-mass-mode-on' : 'browse-ban-toggle-off'}`}
                  onClick={() => setMassAssign((v) => !v)}
                  title={t('tagsTab.massAssignTitle')}
                  aria-pressed={massAssign}
                >
                  {massAssign ? t('tagsTab.massAssignOn') : t('tagsTab.massAssignOff')}
                </button>
                {backgroundMoving || (reconcileCountReady && reconcilePendingCount > 0) ? (
                  <button
                    type="button"
                    className="btn-sm browse-ban-toggle primary"
                    disabled={Boolean(backgroundMoving)}
                    title={t('tagsTab.reconcileHint', { count: reconcilePendingCount })}
                    onClick={() => void openReconcilePreview()}
                  >
                    {backgroundMoving
                      ? t('tagsTab.transferring')
                      : `${t('tagsTab.reconcileApplyShort')} (${reconcilePendingCount})`}
                  </button>
                ) : null}
              </div>
            }
          />
        </div>

        {massAssign && (
          <div className="tags-mass-row">
            <div className="tags-mass-controls">
              <TagAutocompleteInput
                className="tags-mass-folder"
                value={massFolderName}
                onChange={setMassFolderName}
                suggestions={folderNameSuggestions}
                placeholder={t('tagsTab.massFolderPlaceholder')}
                singleTag
                matchMode="substring"
              />
              <button
                type="button"
                className={`btn-sm tags-mass-apply-inline${
                  massApplyReady ? ' primary' : ' tags-mass-apply-muted'
                }`}
                disabled={!massApplyReady}
                onClick={() => void applyMassAssign()}
              >
                {backgroundMoving
                  ? t('tagsTab.transferring')
                  : t('tagsTab.massAssignApply', { count: massSelected.size })}
              </button>
            </div>
          </div>
        )}

        {massAssign && (
          <p className="muted tags-mass-hint">{t('tagsTab.massAssignHint')}</p>
        )}

        <div className="tag-library-letters" role="toolbar" aria-label={t('tagsTab.letterFilter')}>
          <button
            type="button"
            className={`tag-library-letter ${letterFilter === null ? 'active' : ''}`}
            onClick={() => setLetterFilter(null)}
          >
            {t('tagsTab.allLetters')}
          </button>
          {LETTERS.map((letter) => (
            <button
              key={letter}
              type="button"
              className={`tag-library-letter ${letterFilter === letter ? 'active' : ''}`}
              disabled={!availableLetters.has(letter)}
              onClick={() => setLetterFilter(letterFilter === letter ? null : letter)}
            >
              {letter.toUpperCase()}
            </button>
          ))}
          <span className="muted tag-library-count">
            {libraryTags.length} / {tagPoolCount}
          </span>
        </div>

        <div className="tags-table-shell">
        <div
          className="tags-table-wrap"
          style={{ height: tableHeight, maxHeight: tableHeight }}
        >
          <table className="tags-table">
            <thead>
              <tr>
                <th className="tags-col-check">
                  {massAssign && libraryTags.length > 0 && (
                    <input
                      type="checkbox"
                      className="tags-check-mass"
                      checked={allVisibleMassSelected}
                      onChange={toggleSelectAllVisible}
                      title={t('tagsTab.selectAllVisible')}
                    />
                  )}
                </th>
                <th>
                  <button type="button" className="tags-sort-btn" onClick={() => toggleSort('name')}>
                    {t('tagsTab.colTag')}
                    {sortKey === 'name' ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ''}
                  </button>
                </th>
                {showTagStats && (
                  <th className="tags-col-count">
                    <button
                      type="button"
                      className="tags-sort-btn"
                      onClick={() => toggleSort('count')}
                    >
                      {t('tagsTab.colCount')}
                      {sortKey === 'count' ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ''}
                    </button>
                  </th>
                )}
                <th>{t('tagsTab.colFolder')}</th>
                <th className="tags-col-priority" title={t('tagsTab.priorityHint')}>
                  {t('tagsTab.colPriority')}
                </th>
                <th className="tags-col-block" title={t('tagsTab.blockHint')}>
                  {t('tagsTab.colBlock')}
                </th>
                <th className="tags-col-actions" />
              </tr>
            </thead>
            <tbody>
              {libraryTags.map(({ tag, count }) => {
                const assigned = isTagAssigned(tag)
                const pinned = isPinnedAssignLabel(tag)
                const folderLabel = folderDisplayForTag(tag)
                const massOn = massAssign && massSelected.has(tag)
                const rule = findRuleForTag(tag, draft)
                const priority = getRulePriority(rule)
                const blocked = isTagBlocked(tag)
                const concealed = tagVisibility.isConcealed(tag)
                const rowClass = [
                  assigned ? 'tags-row-assigned' : '',
                  pinned ? 'tags-row-pinned' : '',
                  blocked ? 'tags-row-blocked' : '',
                  concealed ? 'tags-row-concealed' : ''
                ]
                  .filter(Boolean)
                  .join(' ')
                return (
                  <tr key={tag} className={rowClass || undefined}>
                    <td className="tags-col-check">
                      {massAssign && (
                        <input
                          type="checkbox"
                          className="tags-check-mass"
                          checked={massOn}
                          disabled={saveState === 'saving'}
                          onChange={() => toggleMassSelect(tag)}
                          title={t('tagsTab.massSelectHint')}
                        />
                      )}
                    </td>
                    <td className="tags-col-name">
                      {folderLabel && !canEditFolderForTag(tag) ? (
                        <span className="tags-name-edit-btn tags-name-text">{displayNameFor(tag)}</span>
                      ) : (
                        <button
                          type="button"
                          className="tags-name-edit-btn"
                          disabled={massAssign}
                          onClick={() => startFolderEdit(tag)}
                          title={t('tagsTab.assignFolderHint')}
                        >
                          {displayNameFor(tag)}
                        </button>
                      )}
                    </td>
                    {showTagStats && (
                      <td className="tags-col-count muted">{count || '—'}</td>
                    )}
                    <td className="tags-col-folder">
                      {folderEditTag === tag ? (
                        <TagAutocompleteInput
                          className="tags-folder-autocomplete"
                          value={folderEditValue}
                          onChange={setFolderEditValue}
                          suggestions={folderNameSuggestions}
                          placeholder={t('tagsTab.massFolderPlaceholder')}
                          singleTag
                          matchMode="substring"
                          autoFocus
                          onBlur={() => void commitFolderEdit(tag)}
                          onConfirm={() => void commitFolderEdit(tag)}
                          onEnterPick={(picked) => void commitFolderEdit(tag, picked)}
                          confirmLabel={t('tagsTab.confirmFolder')}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void commitFolderEdit(tag)
                            if (e.key === 'Escape') cancelFolderEdit()
                          }}
                        />
                      ) : folderLabel && canEditFolderForTag(tag) ? (
                        <button
                          type="button"
                          className="tags-folder-label tags-folder-edit-btn"
                          disabled={massAssign}
                          onClick={() => startFolderEdit(tag)}
                          title={t('tagsTab.renameFolderHint')}
                        >
                          {folderLabel}
                        </button>
                      ) : folderLabel ? (
                        <code className="tags-folder-label">{folderLabel}</code>
                      ) : (
                        <button
                          type="button"
                          className="tags-folder-assign-btn muted"
                          disabled={massAssign || backgroundMoving}
                          onClick={() => startFolderEdit(tag)}
                          title={t('tagsTab.assignFolderHint')}
                        >
                          —
                        </button>
                      )}
                    </td>
                    <td className="tags-col-priority">
                      {assigned ? (
                        <div
                          className={[
                            'tags-priority-control',
                            priority > 0
                              ? 'tags-priority-pos'
                              : priority < 0
                                ? 'tags-priority-neg'
                                : 'tags-priority-fixed'
                          ].join(' ')}
                        >
                          <button
                            type="button"
                            className="tags-priority-nudge"
                            title={t('tagsTab.priorityUp')}
                            disabled={
                              saveState === 'saving' ||
                              massAssign ||
                              priority >= 9999
                            }
                            onClick={() => nudgePriority(tag, 1)}
                          >
                            ▲
                          </button>
                          <input
                            type="number"
                            className="tags-priority-input"
                            min={-9999}
                            max={9999}
                            step={1}
                            defaultValue={priority}
                            key={`${tag}:${priority}`}
                            disabled={saveState === 'saving' || massAssign}
                            title={t('tagsTab.priorityHint')}
                            aria-label={t('tagsTab.colPriority')}
                            onBlur={(e) => void commitPriority(tag, e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                ;(e.target as HTMLInputElement).blur()
                              }
                              if (e.key === 'ArrowUp') {
                                e.preventDefault()
                                nudgePriority(tag, 1)
                              }
                              if (e.key === 'ArrowDown') {
                                e.preventDefault()
                                nudgePriority(tag, -1)
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="tags-priority-nudge"
                            title={t('tagsTab.priorityDown')}
                            disabled={
                              saveState === 'saving' ||
                              massAssign ||
                              priority <= -9999
                            }
                            onClick={() => nudgePriority(tag, -1)}
                          >
                            ▼
                          </button>
                        </div>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="tags-col-block">
                      {onBannedTagsChange ? (
                        <input
                          type="checkbox"
                          className="tags-check-block"
                          checked={blocked}
                          disabled={saveState === 'saving'}
                          onChange={() => void toggleBlockTag(tag)}
                          title={
                            blocked ? t('tagsTab.unblockTagHint') : t('tagsTab.blockTagHint')
                          }
                          aria-label={t('tagsTab.colBlock')}
                        />
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="tags-col-actions">
                      {onFilterLibrary && count > 0 && (
                        <button
                          type="button"
                          className="tag-library-filter-btn"
                          title={t('tagsTab.showInLibrary')}
                          onClick={() => onFilterLibrary(tag)}
                        >
                          →
                        </button>
                      )}
                      {/* The row's one × hides the tag (custom-path rules are edited in the Custom section;
                        hidden rows have none). */}
                      {folderEditTag !== tag && !massAssign && !concealed && (!folderLabel || canEditFolderForTag(tag)) && (
                        <button
                          type="button"
                          className="tag-library-filter-btn tags-hide-tag-btn"
                          disabled={saveState === 'saving' || backgroundMoving}
                          onClick={() => void hideTag(tag)}
                          title={t('tagsTab.hideTagHint')}
                          aria-label={t('tagsTab.hideTagHint')}
                        >
                          ×
                        </button>
                      )}
                    </td>
                  </tr>
                )
              })}
              {!libraryTags.length && (
                <tr>
                  <td colSpan={6} className="muted tag-library-empty">
                    {librarySearch || letterFilter
                      ? t('tagsTab.noMatch')
                      : folderFilterActive
                        ? t('tagsTab.noMatchFolder')
                        : hideAssigned
                          ? t('tagsTab.noUnassigned')
                          : t('tagsTab.noTags')}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          {!librarySearch.trim() && !letterFilter && tagPoolCount > libraryTags.length ? (
            <p className="muted tags-table-truncated-hint">
              {t('tagsTab.tableTruncatedHint', { pool: tagPoolCount })}
            </p>
          ) : null}
        </div>
        <button
          type="button"
          className="tags-table-resize"
          aria-label={t('tagsTab.resizeTable')}
          title={t('tagsTab.resizeTable')}
          onMouseDown={onTableResizeStart}
        />
        </div>
      </div>

      <p className="muted tags-tab-hint">{t('tagsTab.checkpointRoutingHint')}</p>

      <details className="tags-custom-panel" open={customOpen}>
        <summary
          className="tags-custom-summary"
          onClick={(e) => {
            // Controlled <details open + onToggle> can infinite-loop in Chromium/Electron
            // (toggle → setState → open attr update → toggle again). Toggle via React only.
            e.preventDefault()
            setCustomOpen((o) => !o)
          }}
        >
          {t('tagsTab.customTitle')}
          <span className="muted tags-custom-count">
            {customRules.length ? ` (${customRules.length})` : ''}
          </span>
        </summary>
        {customOpen ? (
          <>
            <p className="muted tags-tab-hint">{t('tagsTab.customHint')}</p>

            <div className="card-list tags-rule-list">
              {customRules.map((rule) => (
                <CustomAssignmentRow
                  key={rule.id}
                  rule={rule}
                  folderCount={customFolderCounts[rule.id] ?? 0}
                  showLibraryCount={showTagStats && inventory.length > 0}
                  baseModelSuggestions={baseModelSuggestions}
                  onCommit={update}
                  onPickFolder={(id) => void pickFolder(id)}
                  onRemove={remove}
                  onFilterLibrary={onFilterLibrary}
                />
              ))}
              {!customRules.length && (
                <p className="muted tags-custom-empty">{t('tagsTab.customEmpty')}</p>
              )}
            </div>

            <div className="row tags-tab-actions">
              <button type="button" onClick={addCustomRule}>
                {t('tagsTab.addCustomRule')}
              </button>
            </div>
          </>
        ) : null}
      </details>

      {saveError && <p className="tags-save-error">{saveError}</p>}

      <div className="row tags-tab-actions">
        <button type="button" className="primary" disabled={saveState === 'saving' || !dirty} onClick={() => void save()}>
          {saveState === 'saving' ? t('tagsTab.saving') : t('tagsTab.saveRules')}
        </button>
      </div>

      {pendingConfirm && (
        <ConfirmModal
          title={pendingConfirm.title}
          message={pendingConfirm.message}
          detail={pendingConfirm.detail}
          confirmLabel={pendingConfirm.confirmLabel}
          onConfirm={() => closeConfirm(true)}
          onCancel={() => closeConfirm(false)}
        />
      )}

      {blockApply && <TagsBlockApplyModal progress={blockApply} onClose={() => setBlockApply(null)} />}
    </div>
  )
}



