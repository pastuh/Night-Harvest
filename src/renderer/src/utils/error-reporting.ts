import { errorReportFrom, type ErrorReport } from '../../../shared/error-report'

/** Script errors and unhandled promise rejections outside React go to the main file log. */
export function installRendererErrorReporting(target: Window, report: (report: ErrorReport) => void): () => void {
  const send = (r: ErrorReport): void => {
    try {
      report(r)
    } catch {
      /* reporting must never throw inside an error handler */
    }
  }
  const onError = (event: Event): void => {
    const e = event as ErrorEvent
    send(errorReportFrom('renderer', 'error', e.error ?? e.message ?? 'Unknown error'))
  }
  const onRejection = (event: Event): void => {
    send(errorReportFrom('renderer', 'unhandledrejection', (event as PromiseRejectionEvent).reason))
  }
  target.addEventListener('error', onError)
  target.addEventListener('unhandledrejection', onRejection)
  return () => {
    target.removeEventListener('error', onError)
    target.removeEventListener('unhandledrejection', onRejection)
  }
}
