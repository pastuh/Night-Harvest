import type { ReactNode } from 'react'

interface Props {
  label: string
  value: number
  min: number
  max: number
  step?: number
  onChange: (value: number) => void
  formatValue?: (value: number) => string
  /** Shown right after the label (the Settings "?" toggle). */
  labelExtra?: ReactNode
}

export function RangeSlider({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  formatValue,
  labelExtra
}: Props) {
  const display = formatValue ? formatValue(value) : String(value)
  const labelNode = <label className="field-label">{label}</label>

  return (
    <div className="range-slider-field">
      <div className="range-slider-head">
        {labelExtra ? (
          <span className="settings-label-line">
            {labelNode}
            {labelExtra}
          </span>
        ) : (
          labelNode
        )}
        <span className="range-slider-value">{display}</span>
      </div>
      <input
        type="range"
        className="range-slider-input"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  )
}
