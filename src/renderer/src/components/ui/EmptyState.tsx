import type { ReactNode } from 'react'

/** The message of an empty list, with an optional action below it. */
export function EmptyState({ children, action, className }: { children: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={className ? `ui-empty-state ${className}` : 'ui-empty-state'}>
      <p className="ui-empty-state-text">{children}</p>
      {action ? <div className="ui-empty-state-action">{action}</div> : null}
    </div>
  )
}
