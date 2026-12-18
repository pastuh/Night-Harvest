import { useEffect, useState } from 'react'
import type { BanScopeResult, BanScopeTarget } from '../../../shared/ban-scope'
import type { ApplyBanScope } from '../hooks/useBanScope'
import { contextMenuButtonProps } from '../utils/context-menu'
import { useT } from '../i18n/context'

/** Normal Ban action with compact, direct scope shortcuts beside it. */
export function BanMenuRow({ target, onDefault, onSelect, onClose, disabled = false }: {
  target: BanScopeTarget
  onDefault: () => void
  onSelect: ApplyBanScope
  onClose: () => void
  disabled?: boolean
}) {
  const t = useT()
  const [resolved, setResolved] = useState<BanScopeResult | null>(null)
  useEffect(() => {
    let cancelled = false
    setResolved(null)
    void window.api.getModelBanScope(target).then(result => { if (!cancelled) setResolved(result) })
      .catch(() => { if (!cancelled) setResolved({ versionId: target.versionId, hasOtherVersions: false }) })
    return () => { cancelled = true }
  }, [target.modelId, target.versionId, target.baseModel, target.sourceDomain,
    JSON.stringify(target.knownVersions)])
  const action = (scope: 'version' | 'model') => {
    if (resolved) void onSelect(scope, resolved)
  }
  const buttonProps = (callback: () => void, enabled: boolean) => {
    const item = contextMenuButtonProps(callback, onClose)
    return {
      ...item,
      disabled: !enabled,
      onPointerDown: (event: import('react').PointerEvent<HTMLButtonElement>) => {
        if (!enabled) { event.preventDefault(); event.stopPropagation(); return }
        item.onPointerDown(event)
      },
      onClick: (event: import('react').MouseEvent<HTMLButtonElement>) => {
        if (!enabled) { event.stopPropagation(); return }
        item.onClick(event)
      }
    }
  }
  const shortcut = (scope: 'version' | 'model') => <button
    {...buttonProps(() => action(scope), !disabled && Boolean(resolved))}
    data-ban-scope={scope}
    className="context-menu-danger context-menu-ban-shortcut"
    title={t(scope === 'version' ? 'modelActions.banVersion' : 'modelActions.banModel')}
    aria-label={t(scope === 'version' ? 'modelActions.banVersion' : 'modelActions.banModel')}
  >
    <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor"
      strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {scope === 'model' ? <path d="M4 4V2h12v13h-2M2 6h11v12H2zM5 10l5 5m0-5-5 5" />
        : <path d="M4 2h8l4 4v12H4zM12 2v4h4M7 10l6 5m0-5-6 5" />}
    </svg>
  </button>
  return <div className="context-menu-ban-row" role="group" aria-label={t('modelActions.ban')} aria-busy={!resolved || undefined}>
    <button {...buttonProps(onDefault, !disabled)} data-ban-default
      className="context-menu-danger context-menu-ban-default">{t('modelActions.ban')}</button>
    {resolved?.hasOtherVersions && resolved.versionId ? (
      <span className="context-menu-ban-shortcuts">
        {shortcut('version')}
        {shortcut('model')}
      </span>
    ) : null}
  </div>
}
