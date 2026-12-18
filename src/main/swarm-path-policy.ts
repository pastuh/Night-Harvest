import { isAbsolute } from 'path'

/**
 * The swarm file path a renderer may name for model:getDetail, which reads it and may write
 * licence keys into it. Only an absolute SwarmUI `.swarm.json` path (what the app itself writes); anything else is
 * ignored and the inventory record's own path is used.
 */
export function acceptedSwarmPath(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw || raw.includes('\u0000')) return undefined
  if (!isAbsolute(raw) || !/\.swarm\.json$/i.test(raw)) return undefined
  return raw
}
