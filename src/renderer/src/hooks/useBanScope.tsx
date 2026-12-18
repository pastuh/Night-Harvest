import { useCallback, useEffect, useRef, useState } from 'react'
import type { BanScope, BanScopeResult, BanScopeTarget } from '../../../shared/ban-scope'
import { ConfirmModal } from '../components/ConfirmModal'
import { useT } from '../i18n/context'
import { modelNameText } from '../utils/civitai-labels'

export type ApplyBanScope = (scope: BanScope, resolved: BanScopeResult) => void | Promise<void>

/** Inline card ×: only ask when there really are two available scopes. */
export function useBanScope(onError?: (message: string) => void) {
  const t = useT()
  const [choice, setChoice] = useState<{ target: BanScopeTarget; resolved: BanScopeResult; apply: ApplyBanScope } | null>(null)
  const inFlight = useRef(new Set<string>())
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const requestBan = useCallback(async (target: BanScopeTarget, apply: ApplyBanScope) => {
    const key = `${target.modelId}:${target.versionId ?? 0}`
    if (inFlight.current.has(key)) return
    inFlight.current.add(key)
    try {
      const resolved = await window.api.getModelBanScope(target)
      if (!mounted.current) return
      if (resolved.hasOtherVersions && resolved.versionId) setChoice({ target, resolved, apply })
      else await apply(resolved.versionId ? 'version' : 'model', resolved)
    } catch (error) { onError?.(error instanceof Error ? error.message : String(error)) }
    finally { inFlight.current.delete(key) }
  }, [onError])
  const choose = (scope: BanScope) => {
    if (!choice) return
    const selected = choice
    setChoice(null)
    void Promise.resolve().then(() => selected.apply(scope, selected.resolved)).catch(error =>
      onError?.(error instanceof Error ? error.message : String(error)))
  }
  return { requestBan, confirmation: choice ? <ConfirmModal
    title={t('modelActions.ban')}
    message={t('modelActions.banScopePrompt', { name: modelNameText(choice.target.modelName, t),
      version: choice.resolved.versionName || choice.target.versionName || String(choice.resolved.versionId) })}
    confirmLabel={t('modelActions.banVersion')}
    secondaryConfirmLabel={t('modelActions.banModel')}
    onConfirm={() => choose('version')}
    onSecondaryConfirm={() => choose('model')}
    onCancel={() => setChoice(null)} danger
  /> : null }
}
