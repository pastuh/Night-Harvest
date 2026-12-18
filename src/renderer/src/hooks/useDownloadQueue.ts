import { useMemo, useSyncExternalStore } from 'react'
import type { DeferredDownload, DownloadQueueItem } from '../../../shared/types'
import {
  applyDownloadQueueSnapshot,
  getDownloadQueueSnapshot,
  getQueueStructureKey,
  peekActivePipeline,
  subscribeDownloadQueue,
  subscribeQueueStructure,
  type DownloadQueueSnapshot
} from '../utils/download-queue-store'
import { gateSubscription, type RecomputeThrottle } from '../utils/recompute-throttle'

export function useDownloadQueue(): DownloadQueueSnapshot {
  return useSyncExternalStore(subscribeDownloadQueue, getDownloadQueueSnapshot, getDownloadQueueSnapshot)
}

/** Re-renders only when queue membership / status / pause changes — not byte progress. */
export function useQueueStructureKey(): string {
  return useSyncExternalStore(subscribeQueueStructure, getQueueStructureKey, getQueueStructureKey)
}

export function useHasPipelineQueue(deferred?: DeferredDownload[]): boolean {
  const key = useQueueStructureKey()
  return useMemo(() => {
    void key
    return peekActivePipeline(deferred)
  }, [key, deferred])
}

/** True when strip/status should show pipeline activity — structure only. */
export function useHasStatusPipeline(deferred?: DeferredDownload[]): boolean {
  return useHasPipelineQueue(deferred)
}

/** Only the pause flag — a membership change does not render the reader. */
export function useQueuePaused(): boolean {
  return useSyncExternalStore(subscribeQueueStructure, getQueuePaused, getQueuePaused)
}

function getQueuePaused(): boolean {
  return getDownloadQueueSnapshot().paused
}

type QueuedMembership = {
  byVersion: Set<number>
  byModel: Set<number>
  items: DownloadQueueItem[]
  paused: boolean
}

/** Version/model ids in active download pipeline — stable across byte progress. */
export function useQueuedMembership(): QueuedMembership {
  return useMembershipFor(useQueueStructureKey())
}

/**
 * The useQueuedMembership value for a list behind a recompute gate (utils/recompute-throttle.ts) — a queue change
 * renders the reader only when the gate takes it, not for each change it would hold back.
 */
export function useGatedQueueMembership(gate: RecomputeThrottle): QueuedMembership {
  const subscribe = useMemo(() => gateSubscription(subscribeQueueStructure, gate), [gate])
  return useMembershipFor(useSyncExternalStore(subscribe, getQueueStructureKey, getQueueStructureKey))
}

function useMembershipFor(key: string): QueuedMembership {
  return useMemo(() => {
    void key
    const { items, paused } = getDownloadQueueSnapshot()
    const byVersion = new Set<number>()
    const byModel = new Set<number>()
    for (const i of items) {
      if (i.status !== 'queued' && i.status !== 'downloading' && i.status !== 'failed') continue
      if (i.versionId > 0) byVersion.add(i.versionId)
      else if (i.modelId > 0) byModel.add(i.modelId)
    }
    return { byVersion, byModel, items, paused }
  }, [key])
}

/** `versionId=tag` of queued / downloading / deferred rows, rebuilt once per queue snapshot. */
let routingKeyFor: DownloadQueueSnapshot | null = null
let routingKey = ''
function getQueueRoutingKey(): string {
  const snapshot = getDownloadQueueSnapshot()
  if (snapshot === routingKeyFor) return routingKey
  routingKeyFor = snapshot
  const parts: string[] = []
  for (const q of snapshot.items) {
    const tag = q.routingTag?.trim()
    if (!q.versionId || !tag) continue
    if (q.status !== 'queued' && q.status !== 'downloading' && q.status !== 'deferred') continue
    parts.push(`${q.versionId}=${tag}`)
  }
  routingKey = parts.join('\n')
  return routingKey
}

/**
 * Routing tag of each queued / downloading / deferred version. Re-renders only when one of those tags changes,
 * not on byte progress.
 */
export function useQueueRoutingTags(): Map<number, string> {
  const key = useSyncExternalStore(subscribeDownloadQueue, getQueueRoutingKey, getQueueRoutingKey)
  return useMemo(() => {
    const map = new Map<number, string>()
    if (!key) return map
    for (const line of key.split('\n')) {
      const at = line.indexOf('=')
      map.set(Number(line.slice(0, at)), line.slice(at + 1))
    }
    return map
  }, [key])
}

export function setDownloadQueueState(next: DownloadQueueSnapshot): void {
  applyDownloadQueueSnapshot(next)
}
