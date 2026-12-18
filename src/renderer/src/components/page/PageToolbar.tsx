import type { ReactNode, Ref } from 'react'

interface PageToolbarSearch {
  value: string
  onChange: (value: string) => void
  /** Also the field's accessible name. */
  placeholder: string
  /** After `browse-results-search` (Library: `library-model-search`). */
  className?: string
  /** The field's tooltip (Browse: `browse.searchTitle`). */
  title?: string
  /** The field element, for a page that moves the focus to it. */
  inputRef?: Ref<HTMLInputElement>
}

interface PageToolbarSort {
  /** Text before the select (`listSort.label`). */
  label: ReactNode
  value: string
  options: readonly { value: string; label: ReactNode }[]
  /** The raw option value; the page normalizes it. */
  onChange: (value: string) => void
  title?: string
  /** Before `browse-results-sort` (Library: `library-sort`). */
  className?: string
  /** The select's own class (Updates: `filtered` while not on its default sort). */
  selectClassName?: string
  /** The select's own title (Missing: `listSort.label`). */
  selectTitle?: string
  /** The direction button shows only with a handler. */
  ascending?: boolean
  onToggleDirection?: () => void
  /** Title and accessible name of the direction button (`listSort.sortDirToggle`). */
  directionLabel?: string
  /** After `btn-sm` on the direction button (today `library-sort-dir`). */
  directionClassName?: string
}

interface PageToolbarProps {
  /** After `browse-results-title-row` (Library: `library-results-title-row`). */
  className?: string
  search?: PageToolbarSearch
  /** Right after the search field, before the filters box (Browse: the id-lookup status). */
  afterSearch?: ReactNode
  /** Filter controls (checkbox fields) in the filters row. */
  filters?: ReactNode
  /** Mode buttons, wrapped in `browse-mode-toggles` after the filters. */
  modes?: ReactNode
  /** Buttons after the modes in the filters row. */
  filterActions?: ReactNode
  /** Controls before the sort (Library: the content filter). */
  controls?: ReactNode
  sort?: PageToolbarSort
  /** After the sort (Library: Clear, sidebar rail). */
  controlsEnd?: ReactNode
  count?: ReactNode
  bulk?: ReactNode
}

const present = (node: ReactNode): boolean => node !== undefined && node !== null && node !== false
const classes = (...names: (string | undefined)[]): string => names.filter(Boolean).join(' ')

/**
 * The list page toolbar. Zones: search | filters (modes, filter actions) | controls | sort (select
 * + direction) | controls end | count | bulk. It writes the existing classes only, so the legacy CSS styles it and a
 * page that moves onto it keeps its markup.
 */
export function PageToolbar({
  className,
  search,
  afterSearch,
  filters,
  modes,
  filterActions,
  controls,
  sort,
  controlsEnd,
  count,
  bulk
}: PageToolbarProps): JSX.Element {
  const hasFilters = present(filters) || present(modes) || present(filterActions)
  const hasControls = present(controls) || Boolean(sort) || present(controlsEnd) || present(count) || present(bulk)
  return (
    <div className={classes('browse-results-title-row', className)}>
      {search ? (
        <input
          ref={search.inputRef}
          type="search"
          className={classes('browse-results-search', search.className)}
          value={search.value}
          onChange={(e) => search.onChange(e.target.value)}
          placeholder={search.placeholder}
          title={search.title}
          aria-label={search.placeholder}
        />
      ) : null}
      {afterSearch}
      {hasFilters ? (
        <div className="browse-results-filters-box">
          <div className="browse-results-filters-row">
            {filters}
            {present(modes) ? <div className="browse-mode-toggles">{modes}</div> : null}
            {filterActions}
          </div>
        </div>
      ) : null}
      {hasControls ? (
        <div className="browse-results-controls-box">
          {controls}
          {sort ? (
            <label className={classes(sort.className, 'browse-results-sort')} title={sort.title}>
              {sort.label}
              <select
                className={sort.selectClassName}
                title={sort.selectTitle}
                value={sort.value}
                onChange={(e) => sort.onChange(e.target.value)}
              >
                {sort.options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              {sort.onToggleDirection ? (
                <button
                  type="button"
                  className={classes('btn-sm', sort.directionClassName)}
                  title={sort.directionLabel}
                  aria-label={sort.directionLabel}
                  onClick={sort.onToggleDirection}
                >
                  {sort.ascending ? '↑' : '↓'}
                </button>
              ) : null}
            </label>
          ) : null}
          {controlsEnd}
          {count}
          {bulk}
        </div>
      ) : null}
    </div>
  )
}
