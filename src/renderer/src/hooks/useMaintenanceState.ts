import { useEffect, useState } from 'react'
import type { MaintenanceSnapshot } from '../../../shared/maintenance'

const EMPTY_MAINTENANCE_STATE: MaintenanceSnapshot = {
  running: null,
  last: {},
  hashCursor: { checked: 0, total: 0, updatedAt: null },
  mismatches: []
}

/** Anything that is not a full snapshot (an older main) reads as the empty state, part by part. */
function normalize(value: unknown): MaintenanceSnapshot | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Partial<MaintenanceSnapshot>
  const cursor = v.hashCursor && typeof v.hashCursor === 'object' ? v.hashCursor : EMPTY_MAINTENANCE_STATE.hashCursor
  return {
    running: v.running && typeof v.running === 'object' ? v.running : null,
    last: v.last && typeof v.last === 'object' ? v.last : {},
    hashCursor: {
      checked: typeof cursor.checked === 'number' ? cursor.checked : 0,
      total: typeof cursor.total === 'number' ? cursor.total : 0,
      updatedAt: typeof cursor.updatedAt === 'string' ? cursor.updatedAt : null
    },
    mismatches: Array.isArray(v.mismatches) ? v.mismatches : []
  }
}

/** The maintenance state lives in main; Settings reads it on mount and follows the broadcasts. */
export function useMaintenanceState(): [MaintenanceSnapshot, (state: MaintenanceSnapshot) => void] {
  const [state, setState] = useState<MaintenanceSnapshot>(EMPTY_MAINTENANCE_STATE)
  useEffect(() => {
    let alive = true
    let broadcastSeen = false
    const off = window.api.onMaintenanceState?.((value) => {
      const next = normalize(value)
      if (!alive || !next) return
      broadcastSeen = true
      setState(next)
    })
    void Promise.resolve(window.api.getMaintenanceState?.())
      .then((value) => {
        const next = normalize(value)
        // A broadcast that arrived first is newer than this reply.
        if (alive && next && !broadcastSeen) setState(next)
      })
      .catch(() => {})
    return () => {
      alive = false
      off?.()
    }
  }, [])
  const set = (value: MaintenanceSnapshot) => {
    const next = normalize(value)
    if (next) setState(next)
  }
  return [state, set]
}
