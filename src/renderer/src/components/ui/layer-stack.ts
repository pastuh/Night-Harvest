import { useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * One stack for every dialog, menu and popover.
 *
 * - A layer gets its place when it opens and keeps it across re-renders: a layer enabled at mount uses the order of
 *   its first render (a parent renders before its children), a layer enabled later goes on top.
 * - Escape is taken once, in the window capture phase, by the top layer only; nothing else sees that key press.
 *   With no layer open the key passes through untouched.
 * - Modal layers move focus in when they open (their initial element, else the first tabbable), keep Tab inside the
 *   top modal layer and the layers above it, pull stray focus back, and give focus back when they close. The rest of
 *   an Enter / Space press that opened a modal layer (keypress, repeats, keyup) is swallowed, so it cannot activate
 *   the button the layer just focused.
 * - The stack records the top layer at each pointer press (before any other capture listener), so a dialog can tell
 *   a press that was meant for a menu above it.
 */
/**
 * What a layer is: the application shortcuts act under no layer and under the model detail page,
 * never under a dialog, context menu, tag popover or autocomplete list.
 */
type LayerKind = 'dialog' | 'modelDetail' | 'menu' | 'popover' | 'autocomplete'

type LayerOptions = {
  kind: LayerKind
  /** Default true. A disabled layer is not on the stack. */
  enabled?: boolean
  /**
   * Off the stack for a while (hidden under a page overlay that is not a layer): no focus restore when it is
   * suspended, and when it resumes it focuses what was focused inside it before (else its initial element) and still
   * restores to its original opener when it closes.
   */
  suspended?: boolean
  /**
   * A dropdown attached to a field of the layer below (a suggestion list): a pointer press counts for the layer
   * below, so one press on a dialog's overlay still closes the dialog while the list is open.
   */
  pointerTransparent?: boolean
  modal?: boolean
  /**
   * Modal layers only, default true. False: initial focus and restore as a modal, but Tab and stray focus are not
   * kept inside (a page overlay next to a usable navigation).
   */
  contain?: boolean
  /** The layer's element; Tab and focus stay inside it (and the layers above) while it is the top modal layer. */
  elementRef?: RefObject<HTMLElement | null>
  /** Modal layers: the element to focus when the layer opens. Falls back to the first tabbable, then the element. */
  initialFocusRef?: RefObject<HTMLElement | null>
  onEscape?: () => void
}

type Layer = {
  id: number
  seq: number
  modal: boolean
  options: { current: LayerOptions }
  restoreTo: HTMLElement | null
}

const TABBABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]',
  '[contenteditable="true"]'
].join(',')

let nextId = 0
let nextSeq = 0
const layers: Layer[] = []
let topAtPointerDown: number | null = null

function tabbables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(TABBABLE)).filter(
    (el) => el.tabIndex >= 0 && !el.hasAttribute('disabled') && el.getClientRects().length > 0
  )
}

/**
 * The top modal layer. With `containing` (trap, stray focus): none when the top modal does not keep focus inside
 * (`contain: false`).
 */
function topModalIndex(containing = true): number {
  for (let i = layers.length - 1; i >= 0; i--) {
    if (!layers[i].modal) continue
    return containing && layers[i].options.current.contain === false ? -1 : i
  }
  return -1
}

function elementOf(layer: Layer): HTMLElement | null {
  return layer.options.current.elementRef?.current ?? null
}

/** Focus may sit in the top modal layer or in any layer above it (a menu opened from the dialog). */
function focusAllowed(node: EventTarget | null): boolean {
  const index = topModalIndex()
  if (index < 0) return true
  if (!(node instanceof Node)) return false
  for (let i = index; i < layers.length; i++) {
    const el = elementOf(layers[i])
    if (el && el.contains(node)) return true
  }
  return false
}

function focusInitial(layer: Layer): void {
  const el = elementOf(layer)
  const preferred = layer.options.current.initialFocusRef?.current
  if (preferred && preferred.isConnected && !preferred.hasAttribute('disabled')) {
    preferred.focus({ preventScroll: true })
    return
  }
  if (!el) return
  const first = tabbables(el)[0]
  if (first) {
    first.focus({ preventScroll: true })
    return
  }
  if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1')
  el.focus({ preventScroll: true })
}

/** Activation keys held now, and those held while a modal layer opened (their keypress / keyup must not reach it). */
const keysDown = new Set<string>()
const suppressedKeys = new Set<string>()
const ACTIVATION_KEYS = new Set(['Enter', ' '])

function onKeyPressOrUp(event: KeyboardEvent): void {
  if (event.type === 'keyup') keysDown.delete(event.key)
  if (!event.isTrusted || !suppressedKeys.has(event.key)) return
  // The Enter / Space that opened a dialog would otherwise activate the button the dialog just focused.
  event.preventDefault()
  event.stopPropagation()
  if (event.type === 'keyup') suppressedKeys.delete(event.key)
}

function onWindowBlur(): void {
  keysDown.clear()
  suppressedKeys.clear()
}

function onKeyDown(event: KeyboardEvent): void {
  // Only real key presses have a default action (button activation); script-dispatched events are not tracked.
  if (event.isTrusted && ACTIVATION_KEYS.has(event.key)) keysDown.add(event.key)
  if (event.isTrusted && suppressedKeys.has(event.key)) {
    // Auto-repeat of the key that opened the dialog.
    event.preventDefault()
    event.stopPropagation()
    return
  }
  if (event.isComposing) return
  if (event.key === 'Escape') {
    const top = layers[layers.length - 1]
    if (!top) return
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) top.options.current.onEscape?.()
    return
  }
  if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return
  const index = topModalIndex()
  if (index < 0) return
  const el = elementOf(layers[index])
  if (!el) return
  const items = tabbables(el)
  if (items.length === 0) {
    event.preventDefault()
    focusInitial(layers[index])
    return
  }
  const first = items[0]
  const last = items[items.length - 1]
  const active = document.activeElement
  if (!focusAllowed(active)) {
    event.preventDefault()
    ;(event.shiftKey ? last : first).focus({ preventScroll: true })
    return
  }
  if (!el.contains(active)) return
  if (event.shiftKey && (active === first || active === el)) {
    event.preventDefault()
    last.focus({ preventScroll: true })
  } else if (!event.shiftKey && active === last) {
    event.preventDefault()
    first.focus({ preventScroll: true })
  }
}

function onPointerDown(): void {
  let i = layers.length - 1
  while (i > 0 && layers[i].options.current.pointerTransparent) i--
  topAtPointerDown = layers[i]?.id ?? null
}

function onFocusIn(event: FocusEvent): void {
  if (focusAllowed(event.target)) return
  const index = topModalIndex()
  if (index >= 0) focusInitial(layers[index])
}

let installed = false

/**
 * Installed once, on the first `useLayer` render: that is before any layer component adds its own listeners in an
 * effect, so the stack always runs first in the capture phase.
 */
function ensureInstalled(): void {
  if (installed || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return
  installed = true
  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('keypress', onKeyPressOrUp, true)
  window.addEventListener('keyup', onKeyPressOrUp, true)
  window.addEventListener('blur', onWindowBlur)
  window.addEventListener('pointerdown', onPointerDown, true)
  document.addEventListener('focusin', onFocusIn, true)
}

/**
 * The rest of the Enter / Space press held now (repeats, keypress, keyup) is swallowed, as when a modal layer opens.
 * A keyboard-activated menu item calls it: a held Enter must not act again or reach the opener.
 */
export function swallowHeldActivationKeys(): void {
  keysDown.forEach((key) => suppressedKeys.add(key))
}

/** True when this layer was the top layer at the start of the current pointer press. */
export function wasTopAtPointerDown(id: number): boolean {
  return topAtPointerDown === id
}

/** The kind of the top layer on the stack, or null with no layer open (for the shortcuts). */
export function topLayerKind(): LayerKind | null {
  const top = layers[layers.length - 1]
  return top ? top.options.current.kind : null
}

function insert(layer: Layer): void {
  let i = layers.length
  while (i > 0 && layers[i - 1].seq > layer.seq) i--
  layers.splice(i, 0, layer)
}

function restoreFocus(target: HTMLElement | null): void {
  // Runs after the commit: a dialog that replaced this one, or a parent closing too, decides first.
  queueMicrotask(() => {
    const active = document.activeElement
    if (active && active !== document.body && active.isConnected) return
    if (target && target.isConnected && focusAllowed(target)) {
      target.focus({ preventScroll: true })
      return
    }
    const index = topModalIndex(false)
    if (index >= 0) focusInitial(layers[index])
  })
}

/** Registers a layer while `enabled`; returns its stable id. */
export function useLayer(options: LayerOptions): number {
  ensureInstalled()
  const enabled = options.enabled ?? true
  const suspended = options.suspended === true
  const optionsRef = useRef(options)
  optionsRef.current = options
  const idRef = useRef(0)
  if (idRef.current === 0) idRef.current = ++nextId
  const renderSeqRef = useRef(0)
  if (renderSeqRef.current === 0) renderSeqRef.current = ++nextSeq
  const everDisabledRef = useRef(false)
  const seqRef = useRef(0)
  const restoreRef = useRef<HTMLElement | null>(null)
  const capturedRef = useRef(false)
  /** What was focused inside the layer when it was suspended. */
  const resumeRef = useRef<HTMLElement | null>(null)

  useLayoutEffect(() => {
    if (!enabled) {
      everDisabledRef.current = true
      seqRef.current = 0
      restoreRef.current = null
      capturedRef.current = false
      resumeRef.current = null
      return
    }
    if (suspended) {
      everDisabledRef.current = true
      seqRef.current = 0
      return
    }
    if (seqRef.current === 0) {
      seqRef.current = everDisabledRef.current ? ++nextSeq : renderSeqRef.current
    }
    const modal = optionsRef.current.modal === true
    const layer: Layer = { id: idRef.current, seq: seqRef.current, modal, options: optionsRef, restoreTo: null }
    insert(layer)
    if (modal) {
      const isTopModal = layers[topModalIndex(false)] === layer
      if (!capturedRef.current) {
        // Captured once per open (kept while suspended), even when it was <body> (null).
        capturedRef.current = true
        const active = document.activeElement
        restoreRef.current = active instanceof HTMLElement && active !== document.body ? active : null
      }
      // Opened in the same commit as a child modal (the child registered first): the child keeps the focus.
      layer.restoreTo = isTopModal ? restoreRef.current : null
      if (isTopModal) {
        keysDown.forEach((key) => suppressedKeys.add(key))
        const resume = resumeRef.current
        const el = elementOf(layer)
        if (resume && resume.isConnected && el?.contains(resume) && tabbables(el).includes(resume)) {
          resume.focus({ preventScroll: true })
        } else {
          focusInitial(layer)
        }
      }
    }
    resumeRef.current = null
    return () => {
      const index = layers.indexOf(layer)
      if (index >= 0) layers.splice(index, 1)
      if (topAtPointerDown === layer.id) topAtPointerDown = null
      if (!modal) return
      if (optionsRef.current.suspended === true && (optionsRef.current.enabled ?? true)) {
        // Suspended, not closed: remember the focus inside and keep the original restore target.
        const active = document.activeElement
        const el = optionsRef.current.elementRef?.current
        resumeRef.current = active instanceof HTMLElement && el?.contains(active) ? active : null
        return
      }
      restoreFocus(layer.restoreTo)
    }
  }, [enabled, suspended])

  return idRef.current
}
