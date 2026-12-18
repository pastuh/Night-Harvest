import { useCallback, useEffect, useRef } from 'react'
import { localDayKey } from '../utils/local-day'

/** Mark-seen mode as the page holds it: a state value, or a ref read when a card is used (Updates). */
type Mode = boolean | { readonly current: boolean }

/** The part of a pointer event on a card the side-leave reads (a React or a DOM pointer event). */
type CardPointer = {
  clientX: number
  clientY: number
  currentTarget: { getBoundingClientRect(): { left: number; right: number } }
}

const on = (mode: Mode) => (typeof mode === 'boolean' ? mode : mode.current)

/**
 * The Mark-seen machinery of Early access, Missing and Updates. `queue(id)` marks a card
 * seen (the card action `seen`, which the S key runs through CardShell, and the Mark seen button; `{ force: true }` =
 * the context menu, without the mode): the page's `mark(id, day)` shows it at once and the ids go to `send(ids)` in one
 * batch 250 ms after the first one, and on unmount. `arm` (pointer enter) and `sideLeave` (pointer leave) mark a card
 * the pointer leaves on its left or right side, at least 30 ms after entering and 8 px away; a top / bottom leave keeps
 * x inside the card, so scrolling never marks, and near-zero movement (a Hide-seen reflow under a still pointer) does
 * not either. `unqueue` drops an id from the batch (the page clears a mark), `disarm` forgets the armed card. The seen
 * map, the mode state and the requests stay in the page; `isSeen`, `mark` and `send` keep their identity there.
 */
export function useMarkSeen(options: {
  mode: Mode
  /** false = the page is hidden: nothing is queued (Early access, Missing). */
  active?: boolean
  isSeen: (id: number) => boolean
  mark: (id: number, day: string) => void
  send: (ids: number[]) => void
  /** Updates: ids <= 0 are never queued. */
  positiveOnly?: boolean
  /** Updates: a card already seen is not armed. */
  armUnseenOnly?: boolean
}) {
  const { mode, isSeen, mark, send } = options
  const active = options.active !== false
  const positiveOnly = options.positiveOnly === true
  const armUnseenOnly = options.armUnseenOnly === true
  const queuedRef = useRef<Set<number>>(new Set())
  const timerRef = useRef<number | null>(null)
  /** Card id that received pointerenter (armed for side-leave mark). */
  const armedIdRef = useRef<number | null>(null)
  const armedAtRef = useRef(0)
  const armedPosRef = useRef({ x: 0, y: 0 })

  const flush = useCallback(() => {
    const ids = [...queuedRef.current]
    queuedRef.current.clear()
    if (!ids.length) return
    send(ids)
  }, [send])

  const queue = useCallback(
    (id: number, opts?: { force?: boolean }) => {
      if (positiveOnly && id <= 0) return
      if (!active) return
      if (!opts?.force && !on(mode)) return
      if (isSeen(id)) return
      if (queuedRef.current.has(id)) return
      queuedRef.current.add(id)
      if (armedIdRef.current === id) armedIdRef.current = null
      mark(id, localDayKey())
      if (timerRef.current != null) return
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        flush()
      }, 250)
    },
    [positiveOnly, active, mode, isSeen, mark, flush]
  )

  const arm = useCallback(
    (id: number, e: { clientX: number; clientY: number }) => {
      if (!on(mode)) return
      if (armUnseenOnly && isSeen(id)) return
      armedIdRef.current = id
      armedAtRef.current = performance.now()
      armedPosRef.current = { x: e.clientX, y: e.clientY }
    },
    [mode, armUnseenOnly, isSeen]
  )

  const sideLeave = useCallback(
    (id: number, e: CardPointer) => {
      if (!on(mode)) return
      if (armedIdRef.current !== id) return
      armedIdRef.current = null
      if (performance.now() - armedAtRef.current < 30) return

      const { clientX: x, clientY: y } = e
      const dx = Math.abs(x - armedPosRef.current.x)
      const dy = Math.abs(y - armedPosRef.current.y)
      if (dx < 8 && dy < 8) return

      const rect = e.currentTarget.getBoundingClientRect()
      // Left/right exit (including corners). Pure top/bottom leave keeps x in range.
      if (x >= rect.left && x <= rect.right) return
      if (dx < 8) return
      queue(id)
    },
    [mode, queue]
  )

  const unqueue = useCallback((id: number) => {
    queuedRef.current.delete(id)
  }, [])

  const disarm = useCallback(() => {
    armedIdRef.current = null
  }, [])

  useEffect(() => {
    return () => {
      if (timerRef.current != null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      flush()
    }
  }, [flush])

  return { queue, arm, sideLeave, unqueue, disarm }
}
