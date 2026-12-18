import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MutableRefObject } from 'react'
import { filterTagSuggestions as filterItems } from '../utils/tag-suggestions'
import { useInsideDialog } from './ui/Dialog'
import { useLayer } from './ui/layer-stack'

export type TagSuggestionGroup = {
  label: string
  items: string[]
}

interface Props {
  value: string
  onChange: (value: string) => void
  suggestions?: string[]
  /** Prefer over flat `suggestions` — renders section headers in the list. */
  groupedSuggestions?: TagSuggestionGroup[]
  placeholder?: string
  id?: string
  className?: string
  disabled?: boolean
  autoFocus?: boolean
  onBlur?: () => void
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void
  /** Optional inline confirm control (e.g. folder name commit). */
  onConfirm?: () => void
  confirmLabel?: string
  /** When set, confirm shows this label instead of ✓ (wider button). */
  confirmText?: string
  /** Show × to clear the field when it has text. */
  clearable?: boolean
  clearLabel?: string
  /** Single tag field — do not append ", " after picking a suggestion. */
  singleTag?: boolean
  /** `fuzzy` for Civitai tags; `substring` for folder names and literal labels. */
  matchMode?: 'fuzzy' | 'substring'
  /** Cap on listed matches (default 24 single / 12 multi). */
  maxSuggestions?: number
  /**
   * When the field still equals this value, treat the query as empty so the full
   * browse list is shown (useful when prefilled with the source tag).
   */
  emptyQueryWhenValueEquals?: string
  /** When false, do not list suggestions until the user types (default true). */
  suggestWhenEmpty?: boolean
  /** The input element, e.g. for a dialog's initial focus. */
  inputRef?: MutableRefObject<HTMLInputElement | null>
  /**
   * When false, focus never opens the list (a dialog focusing its field on open, or giving the focus back after a
   * nested dialog); a click, ArrowDown or typing does (default true).
   */
  openOnFocus?: boolean
  /**
   * Single tag field: Enter on a chosen suggestion (↑ / ↓, or it starts with the typed text) picks it and calls this
   * (save at once; a click only picks). Otherwise Enter goes to onKeyDown with the typed text kept.
   */
  onEnterPick?: (value: string) => void
  /** Escape with the list closed clears the field (a search field, as the list pages' type="search" fields). */
  clearOnEscape?: boolean
  /**
   * `search` makes the field a type="search" field (the list pages' toolbar field, with its own clear X); Escape
   * with the list open then only closes the list (not the browser's own clear).
   */
  inputType?: 'text' | 'search'
  /** The input's own class (Tag Folders' toolbar: `browse-results-search`, the list pages' field look). */
  inputClassName?: string
}

function tokenBeforeCursor(value: string, cursor: number): { prefix: string; token: string; start: number } {
  const before = value.slice(0, cursor)
  const lastSep = Math.max(before.lastIndexOf(','), before.lastIndexOf(';'))
  const start = lastSep >= 0 ? lastSep + 1 : 0
  const token = before.slice(start)
  return { prefix: before.slice(0, start), token, start }
}

export function TagAutocompleteInput({
  value,
  onChange,
  suggestions = [],
  groupedSuggestions,
  placeholder,
  id,
  className,
  disabled = false,
  autoFocus = false,
  onBlur,
  onKeyDown: onKeyDownProp,
  onConfirm,
  confirmLabel,
  confirmText,
  clearable = false,
  clearLabel,
  singleTag = false,
  matchMode = 'fuzzy',
  maxSuggestions,
  emptyQueryWhenValueEquals,
  suggestWhenEmpty = true,
  inputRef: inputRefProp,
  openOnFocus = true,
  onEnterPick,
  clearOnEscape = false,
  inputType = 'text',
  inputClassName
}: Props) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [cursor, setCursor] = useState(value.length)
  /** After picking a suggestion we re-focus the input — do not reopen the list over footer actions. */
  const skipOpenOnFocusRef = useRef(false)
  const setInputRef = useCallback(
    (el: HTMLInputElement | null) => {
      inputRef.current = el
      if (inputRefProp) inputRefProp.current = el
    },
    [inputRefProp]
  )

  // Keep token parsing aligned when the parent updates `value` (e.g. chip fill). A value the field itself just sent
  // keeps the caret its change event read (typing inside a multi-tag field parses the token under the caret).
  const ownValueRef = useRef<string | null>(null)
  useEffect(() => {
    if (ownValueRef.current === value) return
    ownValueRef.current = null
    setCursor(value.length)
  }, [value])

  const { token } = useMemo(() => tokenBeforeCursor(value, cursor), [value, cursor])

  const rawQuery = useMemo(
    () => token.trim().replace(/[,;]+$/, '').trim().toLowerCase(),
    [token]
  )

  const queryToken = useMemo(() => {
    const ignore = emptyQueryWhenValueEquals?.trim().toLowerCase()
    if (ignore && rawQuery === ignore) return ''
    return rawQuery
  }, [rawQuery, emptyQueryWhenValueEquals])

  const matchLimit = maxSuggestions ?? (singleTag ? 24 : 12)

  const flatPool = useMemo(() => {
    if (groupedSuggestions?.length) {
      const seen = new Set<string>()
      const out: string[] = []
      for (const g of groupedSuggestions) {
        for (const item of g.items) {
          const key = item.toLowerCase()
          if (seen.has(key)) continue
          seen.add(key)
          out.push(item)
        }
      }
      return out
    }
    return suggestions
  }, [groupedSuggestions, suggestions])

  const matchGroups = useMemo(() => {
    if (!queryToken && !suggestWhenEmpty) return []
    if (!groupedSuggestions?.length) {
      const items = filterItems(flatPool, queryToken, matchMode, matchLimit)
      return items.length ? [{ label: '', items }] : []
    }
    const out: TagSuggestionGroup[] = []
    let remaining = matchLimit
    for (const g of groupedSuggestions) {
      if (remaining <= 0) break
      const items = filterItems(g.items, queryToken, matchMode, remaining)
      if (!items.length) continue
      out.push({ label: g.label, items })
      remaining -= items.length
    }
    return out
  }, [groupedSuggestions, flatPool, queryToken, matchMode, matchLimit, suggestWhenEmpty])

  const matches = useMemo(
    () => matchGroups.flatMap((g) => g.items),
    [matchGroups]
  )

  /** ↑ / ↓ moved the highlight since the query last changed (onEnterPick saves only a chosen suggestion). */
  const navigatedRef = useRef(false)

  useEffect(() => {
    setActiveIndex(0)
    navigatedRef.current = false
  }, [queryToken, matches.length])

  const applySuggestion = (tag: string) => {
    if (singleTag) {
      onChange(tag)
      skipOpenOnFocusRef.current = true
      setOpen(false)
      requestAnimationFrame(() => {
        inputRef.current?.focus()
        setCursor(tag.length)
      })
      return
    }
    const { prefix, start } = tokenBeforeCursor(value, cursor)
    const after = value.slice(cursor)
    const needsSep = after.length === 0 || !/^[\s,;]/.test(after)
    const next = `${prefix}${tag}${needsSep ? ', ' : ''}${after.replace(/^[\s,;]+/, '')}`
    onChange(next)
    const pos = start + tag.length + (needsSep ? 2 : 0)
    skipOpenOnFocusRef.current = true
    setOpen(false)
    requestAnimationFrame(() => {
      inputRef.current?.focus()
      inputRef.current?.setSelectionRange(pos, pos)
      setCursor(pos)
    })
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // The keys of an IME composition (Enter commits it, Escape cancels it) belong to the IME, not to the list or
    // the field's own handler.
    if (e.nativeEvent.isComposing) return
    const listShown = open && matches.length > 0
    // Escape with the list closed clears a search field (with the list open it only closes the list, below).
    if (e.key === 'Escape' && clearOnEscape && !listShown && value) {
      e.preventDefault()
      e.stopPropagation()
      onChange('')
      setCursor(0)
      return
    }
    if (open && matches.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        navigatedRef.current = true
        setActiveIndex((i) => (i + 1) % matches.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        navigatedRef.current = true
        setActiveIndex((i) => (i - 1 + matches.length) % matches.length)
        return
      }
      if (e.key === 'Enter' && matches[activeIndex]) {
        if (singleTag && onEnterPick) {
          // Save the suggestion only when it was chosen (↑ / ↓, or it starts with what was typed). Else
          // Enter is the field's own: it saves the typed text (nothing when empty), never the list's first folder.
          const picked = matches[activeIndex]
          const chosen = navigatedRef.current || (queryToken !== '' && picked.toLowerCase().startsWith(queryToken))
          setOpen(false)
          if (chosen) {
            e.preventDefault()
            onChange(picked)
            onEnterPick(picked)
            return
          }
          onKeyDownProp?.(e)
          return
        }
        e.preventDefault()
        applySuggestion(matches[activeIndex])
        return
      }
      // Outside a dialog one Escape closes the list and still reaches the field's own handler (e.g. cancel an
      // inline edit that saves on blur); inside a dialog the list is a layer and the stack takes the key first.
      if (e.key === 'Escape') {
        // A type="search" field would also clear itself (the browser's Escape); this Escape only closes the list.
        if (inputType === 'search') e.preventDefault()
        setOpen(false)
      }
    } else if (e.key === 'ArrowDown' && matches.length && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      setOpen(true)
      return
    }
    onKeyDownProp?.(e)
  }

  const showDropdown = open && matches.length > 0
  // Inside a dialog the open list is a layer: Escape closes it before the dialog.
  const insideDialog = useInsideDialog()
  useLayer({
    kind: 'autocomplete',
    enabled: insideDialog && showDropdown && !disabled,
    elementRef: wrapRef,
    pointerTransparent: true,
    onEscape: () => setOpen(false)
  })
  const showClear = clearable && value.length > 0
  const fieldMods = [
    onConfirm ? 'has-confirm' : '',
    confirmText ? 'has-confirm-text' : '',
    showClear ? 'has-clear' : ''
  ]
    .filter(Boolean)
    .join(' ')

  const clearValue = () => {
    onChange('')
    setOpen(false)
    requestAnimationFrame(() => {
      inputRef.current?.focus()
      setCursor(0)
    })
  }

  let optionIndex = -1

  return (
    <div ref={wrapRef} className={className ? `tag-autocomplete ${className}` : 'tag-autocomplete'}>
      <div className={`tag-autocomplete-field${fieldMods ? ` ${fieldMods}` : ''}`}>
        <input
          ref={setInputRef}
          type={inputType === 'search' ? 'search' : undefined}
          className={inputClassName}
          id={id}
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          autoFocus={autoFocus}
          onChange={(e) => {
            ownValueRef.current = e.target.value
            onChange(e.target.value)
            setCursor(e.target.selectionStart ?? e.target.value.length)
            setOpen(true)
          }}
          onFocus={() => {
            if (skipOpenOnFocusRef.current) {
              skipOpenOnFocusRef.current = false
              return
            }
            if (openOnFocus) setOpen(true)
          }}
          onBlur={() => {
            window.setTimeout(() => {
              setOpen(false)
              onBlur?.()
            }, 120)
          }}
          onClick={(e) => {
            setCursor(e.currentTarget.selectionStart ?? value.length)
            setOpen(true)
          }}
          onKeyUp={(e) => setCursor(e.currentTarget.selectionStart ?? value.length)}
          onKeyDown={onKeyDown}
          autoComplete="off"
          spellCheck={false}
        />
        {showClear && (
          <button
            type="button"
            className="tag-autocomplete-clear"
            title={clearLabel}
            aria-label={clearLabel}
            disabled={disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={clearValue}
          >
            ×
          </button>
        )}
        {onConfirm && (
          <button
            type="button"
            className={`tag-autocomplete-confirm${confirmText ? ' tag-autocomplete-confirm-text' : ''}`}
            title={confirmLabel}
            aria-label={confirmLabel}
            disabled={disabled || !value.trim()}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onConfirm()}
          >
            {confirmText ?? '✓'}
          </button>
        )}
      </div>
      {showDropdown && (
        <ul className="tag-autocomplete-list" role="listbox">
          {matchGroups.map((group) => (
            <li key={group.label || '__flat'} className="tag-autocomplete-group" role="presentation">
              {group.label ? (
                <div className="tag-autocomplete-group-label">{group.label}</div>
              ) : null}
              <ul className="tag-autocomplete-group-items">
                {group.items.map((tag) => {
                  optionIndex += 1
                  const idx = optionIndex
                  return (
                    <li key={`${group.label}:${tag}`}>
                      <button
                        type="button"
                        role="option"
                        // No Tab stop - the list must not take the cursor out of the field (↑ / ↓ + Enter pick).
                        tabIndex={-1}
                        aria-selected={idx === activeIndex}
                        className={idx === activeIndex ? 'active' : undefined}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => applySuggestion(tag)}
                      >
                        {tag}
                      </button>
                    </li>
                  )
                })}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
