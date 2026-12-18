import { useMemo, useRef, useState } from 'react'

import { normalizeHiddenTag } from '../../../shared/tag-routing'

import { useT } from '../i18n/context'

import { TagAutocompleteInput } from './TagAutocompleteInput'

type SkippedTagsLabels = {
  compactLabel?: string
  compactEmpty?: string
  compactHint?: string
  blockPlaceholderShort?: string
  blockBtn?: string
  title?: string
  hint?: string
  none?: string
  placeholder?: string
  block?: string
}

const NO_SUGGESTIONS: string[] = []

interface Props {
  hiddenTags: string[]
  tagSuggestions?: string[]
  /**
   * Suggestions asked for only while the field (or its form) has the focus, again when the getter changes then.
   * Wins over `tagSuggestions`; for a list that is costly to keep current (the rules tab's crawl tags).
   */
  getTagSuggestions?: () => string[]
  onChange: (tags: string[]) => Promise<void>
  compact?: boolean
  labels?: SkippedTagsLabels
  /** Visual style for compact Browse bars. */
  variant?: 'paused' | 'banned'
  /** Click the Paused / Banned label (e.g. jump to Missing session filter). */
  onLabelClick?: () => void
}

export function SkippedTagsPanel({
  hiddenTags,
  tagSuggestions: tagSuggestionList = NO_SUGGESTIONS,
  getTagSuggestions,
  onChange,
  compact = false,
  labels,
  variant = 'paused',
  onLabelClick
}: Props) {
  const t = useT()
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const formRef = useRef<HTMLFormElement>(null)
  const [focusEpoch, setFocusEpoch] = useState(0)
  const lastAskedRef = useRef<string[]>(NO_SUGGESTIONS)
  const tagSuggestions = useMemo(() => {
    if (!getTagSuggestions) return tagSuggestionList
    // The focus is read from the page, not kept from focus events (a focused Block button that turns
    // disabled loses the focus without a blur event).
    const form = formRef.current
    if (form && form.contains(document.activeElement)) lastAskedRef.current = getTagSuggestions()
    // Out of focus the last list stays (a closing list keeps its items) and nothing is asked.
    return lastAskedRef.current
    // eslint-disable-next-line react-hooks/exhaustive-deps -- focusEpoch: read the focus again after it moved
  }, [getTagSuggestions, tagSuggestionList, focusEpoch])
  const fieldFocusProps = getTagSuggestions
    ? { ref: formRef, onFocus: () => setFocusEpoch((n) => n + 1), onBlur: () => setFocusEpoch((n) => n + 1) }
    : {}

  const addTag = async (raw: string) => {
    const tag = normalizeHiddenTag(raw)
    if (!tag) return
    if (hiddenTags.some((x) => x.toLowerCase() === tag.toLowerCase())) {
      setDraft('')
      return
    }
    setBusy(true)
    try {
      await onChange([...hiddenTags, tag])
      setDraft('')
    } finally {
      setBusy(false)
    }
  }

  const removeTag = async (tag: string) => {
    setBusy(true)
    try {
      await onChange(hiddenTags.filter((x) => x.toLowerCase() !== tag.toLowerCase()))
    } finally {
      setBusy(false)
    }
  }

  const chipClass =
    variant === 'banned' ? 'tag-chip is-blocked-tag' : 'tag-chip hidden-tag-chip'
  const barClass =
    variant === 'banned'
      ? 'browse-filters-bar browse-banned-tags-bar'
      : 'browse-filters-bar browse-blocked-tags-bar browse-paused-tags-bar'

  if (compact) {
    const labelText = labels?.compactLabel ?? t('skippedTags.compactLabel')
    const labelHint = labels?.compactHint ?? t('skippedTags.compactHint')
    return (
      <div className={barClass}>
        <div className="browse-filters-bar-lead browse-blocked-tags-lead">
          {onLabelClick ? (
            <button
              type="button"
              className="browse-blocked-tags-label browse-blocked-tags-label-btn"
              title={labelHint}
              onClick={onLabelClick}
            >
              {labelText}
            </button>
          ) : (
            <span className="browse-blocked-tags-label" title={labelHint}>
              {labelText}
            </span>
          )}
          {hiddenTags.length === 0 ? (
            <span className="muted browse-blocked-tags-empty">
              {labels?.compactEmpty ?? t('skippedTags.compactEmpty')}
            </span>
          ) : (
            <div className="skipped-tags-bar-chips">
              {hiddenTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className={chipClass}
                  disabled={busy}
                  title={
                    variant === 'banned'
                      ? t('browse.bannedTagRemoveHint', { tag })
                      : t('browse.tagUnblockTitle')
                  }
                  onClick={() => void removeTag(tag)}
                >
                  {tag} ×
                </button>
              ))}
            </div>
          )}
        </div>
        <form
          className="browse-filters-bar-actions browse-blocked-tags-form"
          {...fieldFocusProps}
          onSubmit={(e) => {
            e.preventDefault()
            void addTag(draft)
          }}
        >
          <TagAutocompleteInput
            value={draft}
            onChange={setDraft}
            suggestions={tagSuggestions}
            placeholder={labels?.blockPlaceholderShort ?? t('skippedTags.blockPlaceholderShort')}
            singleTag
          />
          <button type="submit" className="btn-sm" disabled={busy || !draft.trim()}>
            {labels?.blockBtn ?? t('skippedTags.blockBtn')}
          </button>
        </form>
      </div>
    )
  }

  return (
    <>
      <h3>{labels?.title ?? t('skippedTags.title')}</h3>
      <p className="muted settings-section-note">{labels?.hint ?? t('skippedTags.hint')}</p>
      {hiddenTags.length > 0 ? (
        <div className="hidden-tags-chips">
          {hiddenTags.map((tag) => (
            <button
              key={tag}
              type="button"
              className={chipClass}
              disabled={busy}
              onClick={() => void removeTag(tag)}
            >
              {tag} ×
            </button>
          ))}
        </div>
      ) : (
        <p className="muted">{labels?.none ?? t('skippedTags.none')}</p>
      )}
      <form
        className="skipped-tags-add-form row"
        {...fieldFocusProps}
        onSubmit={(e) => {
          e.preventDefault()
          void addTag(draft)
        }}
      >
        <TagAutocompleteInput
          value={draft}
          onChange={setDraft}
          suggestions={tagSuggestions}
          placeholder={labels?.placeholder ?? t('skippedTags.placeholder')}
          singleTag
        />
        <button type="submit" className="primary" disabled={busy || !draft.trim()}>
          {labels?.block ?? t('skippedTags.block')}
        </button>
      </form>
    </>
  )
}
