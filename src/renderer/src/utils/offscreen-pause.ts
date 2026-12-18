/**
 * An infinite CSS animation on an element scrolled out of view is not composited (Chromium drops it from the
 * compositor and ticks it on the main thread), so every such preview shimmer kept Blink producing frames. One shared
 * IntersectionObserver marks an observed element `data-offscreen` while it is outside the viewport; the stylesheet
 * pauses its animation (or drops its transition) then (components.css). Until the first answer, and without
 * IntersectionObserver, it runs.
 */
export const OFFSCREEN_ATTRIBUTE = 'data-offscreen'

type ObserverCtor = new (callback: IntersectionObserverCallback, options?: IntersectionObserverInit) => IntersectionObserver

export interface OffscreenPause {
  /** Starts watching `el`; the returned function stops it and leaves the element running. */
  observe(el: Element): () => void
}

export function createOffscreenPause(Observer: ObserverCtor | undefined): OffscreenPause {
  let observer: IntersectionObserver | null = null
  return {
    observe(el) {
      if (!Observer) return () => {}
      observer ??= new Observer((entries) => {
        for (const entry of entries) entry.target.toggleAttribute(OFFSCREEN_ATTRIBUTE, !entry.isIntersecting)
      })
      observer.observe(el)
      return () => {
        observer?.unobserve(el)
        el.removeAttribute(OFFSCREEN_ATTRIBUTE)
      }
    }
  }
}

export const offscreenPause = createOffscreenPause(
  typeof IntersectionObserver === 'undefined' ? undefined : IntersectionObserver
)
