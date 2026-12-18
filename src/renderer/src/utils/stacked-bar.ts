/**
 * The Browse / Harvest progress bar segments end where their flex items ended (widths in % of the bar, shrunk in
 * proportion when they add up to more than 100 %, as flex-shrink did), but each is a full-width segment scaled from
 * the bar's left edge to its own end by a transform, so a change animates on the compositor instead of a layout every
 * frame. An earlier segment covers the later ones (z-index), so two anti-aliased edges never meet over the background.
 */
export function stackedBarStyles(widthsPct: readonly number[]): Array<{ transform: string; zIndex: number }> {
  const widths = widthsPct.map((w) => (Number.isFinite(w) && w > 0 ? w : 0))
  const sum = widths.reduce((total, w) => total + w, 0)
  const shrink = sum > 100 ? 100 / sum : 1
  let end = 0
  return widths.map((w, i) => {
    end += w * shrink
    return { transform: `scaleX(${Number((end / 100).toFixed(6))})`, zIndex: widths.length - i }
  })
}
