import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { ErrorBoundary } from './ErrorBoundary'
import { applyAppearanceToDocument, DEFAULT_APPEARANCE } from '../../shared/appearance'
import { installRendererErrorReporting } from './utils/error-reporting'
import './styles/index.css'

const bootstrap =
  typeof window !== 'undefined' && window.api?.getInitialAppearance
    ? window.api.getInitialAppearance()
    : DEFAULT_APPEARANCE
applyAppearanceToDocument(document, bootstrap)
document.documentElement.classList.add('appearance-ready')

installRendererErrorReporting(window, (report) => {
  window.api?.reportRendererError?.(report)?.catch(() => {})
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
)
