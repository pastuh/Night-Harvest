import { Component, type ErrorInfo, type ReactNode } from 'react'
import { errorReportFrom, type ErrorReport } from '../../shared/error-report'
import { normalizeLocale } from '../../shared/locale'
import { translate, type MessageKey } from './i18n/context'

interface Props {
  children: ReactNode
}

interface State {
  error: ErrorReport | null
  copy: 'idle' | 'copied' | 'failed'
  logFolderError: string | null
}

const IDLE: Omit<State, 'error'> = { copy: 'idle', logFolderError: null }

/** Sits outside the I18nProvider, so the locale comes from <html lang>, which the app keeps current. */
function t(key: MessageKey): string {
  return translate(normalizeLocale(document.documentElement.lang), key)
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, ...IDLE }

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: errorReportFrom('renderer', 'render', error), ...IDLE }
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('UI render error:', error, info.componentStack)
    const report = errorReportFrom('renderer', 'render', error, info.componentStack)
    this.setState({ error: report })
    window.api?.reportRendererError?.(report)?.catch(() => {})
  }

  private copyDiagnostics = (): void => {
    const { error } = this.state
    new Promise<void>((resolve) => resolve(window.api.copyDiagnostics(error ?? undefined))).then(
      () => this.setState({ copy: 'copied' }),
      () => this.setState({ copy: 'failed' })
    )
  }

  private openLogFolder = (): void => {
    this.setState({ logFolderError: null })
    new Promise<void>((resolve) => resolve(window.api.openLogFolder())).catch((err: unknown) => {
      this.setState({ logFolderError: err instanceof Error ? err.message : String(err) })
    })
  }

  render() {
    const { error, copy, logFolderError } = this.state
    if (error) {
      return (
        <div className="content error-boundary" role="alert" style={{ padding: 24 }}>
          <h2>{t('errorBoundary.title')}</h2>
          <p style={{ color: 'var(--error)' }}>{error.message}</p>
          <p className="muted">{t('errorBoundary.hint')}</p>
          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
            <button className="primary" onClick={() => this.setState({ error: null, ...IDLE })}>
              {t('errorBoundary.retry')}
            </button>
            <button type="button" onClick={this.copyDiagnostics}>
              {t('errorBoundary.copyDiagnostics')}
            </button>
            <button type="button" onClick={this.openLogFolder}>
              {t('settings.actions.openLogFolder')}
            </button>
          </div>
          {copy === 'copied' && <p className="muted">{t('errorBoundary.copied')}</p>}
          {copy === 'failed' && <p style={{ color: 'var(--error)' }}>{t('errorBoundary.copyFailed')}</p>}
          {logFolderError && <p style={{ color: 'var(--error)' }}>{logFolderError}</p>}
        </div>
      )
    }
    return this.props.children
  }
}
