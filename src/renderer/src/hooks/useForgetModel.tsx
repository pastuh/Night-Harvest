import { useEffect, useRef, useState } from 'react'
import { needsPermanentDelete, type ForgetSelection, type ForgetResult, type NoRecycleBinFile } from '../../../shared/model-actions'
import { ConfirmModal } from '../components/ConfirmModal'
import { useI18n } from '../i18n/context'
import { modelNameText } from '../utils/civitai-labels'
import { ipcErrorText } from '../utils/ipc-error'
import { forgetFileReasonText } from '../utils/main-reason'

type Target = ForgetSelection & { modelName: string; versionName?: string }
type PermanentDelete = { wholeModel: boolean; files: NoRecycleBinFile[]; trashedFiles: number }
export function useOnModelForgotten(callback: (result: ForgetResult) => void): void {
  const current = useRef(callback)
  current.current = callback
  useEffect(() => window.api.onModelForgotten(result => current.current(result)), [])
}

export function useForgetModel(onForgotten?: (result: ForgetResult) => void) {
  const { t, locale } = useI18n()
  const [target, setTarget] = useState<Target | null>(null)
  const [permanent, setPermanent] = useState<PermanentDelete | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const close = () => { setTarget(null); setPermanent(null) }
  const run = async (wholeModel: boolean, allowPermanentDelete = false) => {
    if (!target || busy) return
    setBusy(true)
    setError(null)
    try {
      const options = allowPermanentDelete ? { allowPermanentDelete } : undefined
      const result = wholeModel || target.versionId == null
        ? await window.api.forgetModel(target.modelId, target.modelName, undefined, options)
        : await window.api.forgetVersion({ modelId: target.modelId, versionId: target.versionId, ...options })
      if (needsPermanentDelete(result)) {
        setPermanent({ wholeModel, files: result.permanentDeleteRequired, trashedFiles: result.trashedFiles })
        return
      }
      close()
      onForgotten?.(result)
    } catch (err) {
      setError(ipcErrorText(t, locale, err))
    } finally { setBusy(false) }
  }
  const status = error ? <p role="alert">{error}</p> : busy ? <p>{t('common.loading')}</p> : null
  const versionSelected = target?.versionId != null
  return {
    requestForget: (next: Target) => { setError(null); setPermanent(null); setTarget(next) },
    confirmation: target && permanent ? <ConfirmModal
      key="permanent"
      title={t('modelActions.noRecycleBinTitle')}
      message={t('modelActions.noRecycleBinPrompt', { count: String(permanent.files.length) }) +
        (permanent.trashedFiles ? ' ' + t('modelActions.noRecycleBinPartial', { count: String(permanent.trashedFiles) }) : '')}
      detail={<>
        <ul className="forget-no-recycle-bin-files">
          {permanent.files.map(file => <li key={file.path}><code>{file.path}</code> — {forgetFileReasonText(t, file.reason)}</li>)}
        </ul>
        {status}
      </>}
      confirmLabel={t('modelActions.deletePermanently')}
      onConfirm={() => { void run(permanent.wholeModel, true) }}
      onCancel={() => { if (!busy) close() }}
      danger
    /> : target ? <ConfirmModal
      key="forget"
      title={t('modelActions.forget')}
      message={t(versionSelected && target.modelId > 0 ? 'modelActions.forgetScopePrompt' :
        versionSelected ? 'modelActions.confirmVersion' : 'modelActions.confirmModel', {
        name: modelNameText(target.modelName, t), version: target.versionName || String(target.versionId ?? '')
      })}
      detail={status ?? undefined}
      confirmLabel={t(versionSelected ? 'modelActions.forgetVersion' : 'modelActions.forgetModel')}
      secondaryConfirmLabel={versionSelected && target.modelId > 0 ? t('modelActions.forgetModel') : undefined}
      onSecondaryConfirm={() => { void run(true) }}
      onConfirm={() => { void run(!versionSelected) }}
      onCancel={() => { if (!busy) close() }}
      danger
    /> : null
  }
}
