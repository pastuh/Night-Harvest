import { useEffect, useState } from 'react'
import type { AppInfo } from '../../../shared/error-report'

let cached: Promise<AppInfo | null> | null = null

/** App and runtime versions from the main process (fetched once). null until known or on failure. */
export function useAppInfo(): AppInfo | null {
  const [info, setInfo] = useState<AppInfo | null>(null)
  useEffect(() => {
    let alive = true
    cached ??= new Promise<AppInfo>((resolve) => resolve(window.api.getAppInfo())).catch(() => {
      cached = null
      return null
    })
    void cached.then((value) => {
      if (alive) setInfo(value)
    })
    return () => {
      alive = false
    }
  }, [])
  return info
}
