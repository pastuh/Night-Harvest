/** A small busy ring (decorative) with an optional visible label. */
export function Spinner({ label, className }: { label?: string; className?: string }) {
  return (
    <span className={className ? `ui-spinner-wrap ${className}` : 'ui-spinner-wrap'}>
      <span className="ui-spinner" aria-hidden="true" />
      {label ? <span className="ui-spinner-label">{label}</span> : null}
    </span>
  )
}
