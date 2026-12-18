import { useSyncExternalStore } from 'react'

/**
 * One toast store for the renderer. `useNotify()` (or `notify`) shows a message in the
 * `<Toaster>`; success and info close themselves after TOAST_AUTO_CLOSE_MS, errors stay until the user or
 * `dismiss(id)` closes them. A message with an `id` that is already shown replaces it (one slot per id).
 */
export type ToastKind = 'success' | 'info' | 'error'

/**
 * One button in the toast (e.g. Undo). Pressing it runs `onAction`, then closes the toast.
 * A toast with an action does not close by itself (the user needs the time to reach the button).
 */
export interface ToastAction {
  label: string
  onAction: () => void
  title?: string
}

export interface Toast {
  id: string
  kind: ToastKind
  message: string
  action?: ToastAction
  /** Changes on every show (also a replacement), so the auto-close timer starts again. */
  seq: number
}

export interface NotifyOptions {
  /** Stable id: a later message with the same id replaces this one; `dismiss(id)` closes it. */
  id?: string
  action?: ToastAction
}

interface Notify {
  success: (message: string, options?: NotifyOptions) => string
  info: (message: string, options?: NotifyOptions) => string
  error: (message: string, options?: NotifyOptions) => string
  dismiss: (id: string) => void
}

/**
 * Success / info lifetime. At least 5 s on purpose: WCAG 2.2.1 reading time.
 */
export const TOAST_AUTO_CLOSE_MS = 6000
/** Self-closing toasts kept at most (oldest first out); errors are never dropped. */
const MAX_TRANSIENT = 3

let toasts: readonly Toast[] = []
let seq = 0
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of [...listeners]) listener()
}

function show(kind: ToastKind, message: string, options?: NotifyOptions): string {
  const id = options?.id ?? `toast-${seq + 1}`
  const toast: Toast = options?.action ? { id, kind, message, action: options.action, seq: ++seq } : { id, kind, message, seq: ++seq }
  const at = toasts.findIndex((t) => t.id === id)
  let next = at >= 0 ? toasts.map((t, i) => (i === at ? toast : t)) : [...toasts, toast]
  const transient = next.filter((t) => t.kind !== 'error' && !t.action)
  if (transient.length > MAX_TRANSIENT) {
    const drop = new Set(transient.slice(0, transient.length - MAX_TRANSIENT).map((t) => t.id))
    next = next.filter((t) => !drop.has(t.id))
  }
  toasts = next
  emit()
  return id
}

function dismiss(id: string): void {
  if (!toasts.some((t) => t.id === id)) return
  toasts = toasts.filter((t) => t.id !== id)
  emit()
}

export const notify: Notify = {
  success: (message, options) => show('success', message, options),
  info: (message, options) => show('info', message, options),
  error: (message, options) => show('error', message, options),
  dismiss
}

function subscribeToasts(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getToasts(): readonly Toast[] {
  return toasts
}

/** The toasts currently shown (for `<Toaster>`). */
export function useToasts(): readonly Toast[] {
  return useSyncExternalStore(subscribeToasts, getToasts, getToasts)
}

/** The notify API (a stable module object, safe in effect and callback dependencies). */
export function useNotify(): Notify {
  return notify
}
