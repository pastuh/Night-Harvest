import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'

// The main window comes back with its last size, position and maximized state. A saved
// position that no connected display can show (monitor removed, resolution lowered) is moved
// fully onto the display it overlaps most, or onto the primary display.

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

interface SavedWindowState {
  /** Normal (not maximized) bounds. */
  bounds: Rect
  maximized: boolean
}

interface WindowSizeLimits {
  width: number
  height: number
  minWidth: number
  minHeight: number
}

interface WindowPlacement {
  x?: number
  y?: number
  width: number
  height: number
  maximized: boolean
}

const MAX_COORDINATE = 100_000

function isCoordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_COORDINATE
}

export function parseWindowState(raw: unknown): SavedWindowState | null {
  if (!raw || typeof raw !== 'object') return null
  const bounds = (raw as { bounds?: unknown }).bounds
  if (!bounds || typeof bounds !== 'object') return null
  const { x, y, width, height } = bounds as Record<string, unknown>
  if (!isCoordinate(x) || !isCoordinate(y) || !isCoordinate(width) || !isCoordinate(height)) return null
  if (width < 1 || height < 1) return null
  return {
    bounds: { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) },
    maximized: (raw as { maximized?: unknown }).maximized === true
  }
}

export function isFullyInside(rect: Rect | WindowPlacement, area: Rect): boolean {
  if (rect.x === undefined || rect.y === undefined) return false
  return rect.x >= area.x && rect.y >= area.y &&
    rect.x + rect.width <= area.x + area.width && rect.y + rect.height <= area.y + area.height
}

function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}

/**
 * True when the user can still grab the window: some display shows at least 100 px of the
 * top 32 px strip (the app's own title bar, frame: false). Used for live display changes, where
 * a window the user parked partly off-screen is left alone.
 */
export function isTitleBarReachable(bounds: Rect, workAreas: Rect[]): boolean {
  const strip: Rect = { x: bounds.x, y: bounds.y, width: bounds.width, height: 32 }
  return workAreas.some((area) => {
    const w = Math.min(strip.x + strip.width, area.x + area.width) - Math.max(strip.x, area.x)
    const h = Math.min(strip.y + strip.height, area.y + area.height) - Math.max(strip.y, area.y)
    return w >= Math.min(100, bounds.width) && h >= 16
  })
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

/**
 * Where to open the window. `workAreas` are the connected displays' work areas (taskbar excluded),
 * in the same DIP coordinates Electron uses for window bounds.
 */
export function placeWindow(
  saved: SavedWindowState | null,
  workAreas: Rect[],
  primary: Rect,
  limits: WindowSizeLimits
): WindowPlacement {
  if (!saved) {
    return {
      width: clamp(limits.width, limits.minWidth, primary.width),
      height: clamp(limits.height, limits.minHeight, primary.height),
      maximized: false
    }
  }
  const width = Math.max(saved.bounds.width, limits.minWidth)
  const height = Math.max(saved.bounds.height, limits.minHeight)
  const wanted: Rect = { x: saved.bounds.x, y: saved.bounds.y, width, height }
  if (workAreas.some((area) => isFullyInside(wanted, area))) return { ...wanted, maximized: saved.maximized }

  let target = primary
  let best = 0
  for (const area of workAreas) {
    const overlap = overlapArea(wanted, area)
    if (overlap > best) {
      best = overlap
      target = area
    }
  }
  const fitWidth = Math.max(Math.min(width, target.width), limits.minWidth)
  const fitHeight = Math.max(Math.min(height, target.height), limits.minHeight)
  return {
    x: clamp(wanted.x, target.x, target.x + target.width - fitWidth),
    y: clamp(wanted.y, target.y, target.y + target.height - fitHeight),
    width: fitWidth,
    height: fitHeight,
    maximized: saved.maximized
  }
}

/**
 * Windows rounds a frameless window's DIP bounds at fractional display scaling (seen: 1300 x 900 opens
 * as 1304 x 902, x 407 as 406). Saving that would grow the window a little on every start, so bounds
 * within `tolerance` px of the placement the app applied are saved as that placement.
 */
export function settleBounds(current: Rect, placed: Rect | null, tolerance = 4): Rect {
  if (!placed) return current
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= tolerance
  return near(current.x, placed.x) && near(current.y, placed.y) && near(current.width, placed.width) && near(current.height, placed.height)
    ? { ...placed }
    : current
}

export function readWindowState(file: string): SavedWindowState | null {
  try {
    if (!existsSync(file)) return null
    return parseWindowState(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return null
  }
}

export function writeWindowState(file: string, state: SavedWindowState): void {
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
  renameSync(tmp, file)
}
