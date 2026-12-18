import type { MouseEvent } from 'react'

/**
 * The glyph buttons next to a card title (details ℹ, open on Civitai ↗, ban / forget ×).
 * The call site keeps its title, extra classes and click handler (incl. its own stopPropagation / preventDefault).
 */
interface CardGlyphButtonProps {
  title: string
  onClick: (event: MouseEvent<HTMLButtonElement>) => void
  className?: string
  disabled?: boolean
  ariaLabel?: string
}

function glyphButton(baseClass: string, glyph: string, { title, onClick, className, disabled, ariaLabel }: CardGlyphButtonProps) {
  return (
    <button
      type="button"
      className={className ? `${baseClass} ${className}` : baseClass}
      disabled={disabled}
      title={title}
      aria-label={ariaLabel}
      onClick={onClick}
    >
      {glyph}
    </button>
  )
}

export function CardDetailButton(props: CardGlyphButtonProps) {
  return glyphButton('gallery-detail-btn', 'ℹ', props)
}

export function CardWebButton(props: CardGlyphButtonProps) {
  return glyphButton('gallery-web-btn-inline', '↗', props)
}

export function CardBanButton(props: CardGlyphButtonProps) {
  return glyphButton('gallery-ban-inline-btn', '×', props)
}

/** The Early access favourite star (★ on, ☆ off). */
export function CardFavoriteButton({
  on,
  title,
  onClick
}: {
  on: boolean
  title: string
  onClick: (event: MouseEvent<HTMLButtonElement>) => void
}) {
  return (
    <button type="button" className={on ? 'ea-favorite-btn is-on' : 'ea-favorite-btn'} title={title} aria-pressed={on} onClick={onClick}>
      {on ? '★' : '☆'}
    </button>
  )
}
