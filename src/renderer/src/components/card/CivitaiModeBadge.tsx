/** The taken-down / archived badge on a model card. The call site decides when it shows. */
export function CivitaiModeBadge({ takenDown, label, title }: { takenDown: boolean; label: string; title?: string }) {
  return (
    <span className={`civitai-mode-badge ${takenDown ? 'taken-down' : 'archived'}`} title={title}>
      {label}
    </span>
  )
}
