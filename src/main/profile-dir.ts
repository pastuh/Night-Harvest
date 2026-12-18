import { resolve } from 'path'

/** When set: run on an isolated profile instead of the real one. */
const PROFILE_DIR_ENV = 'NIGHT_HARVEST_PROFILE_DIR'

export function isolatedProfileDir(): string | null {
  const value = process.env[PROFILE_DIR_ENV]?.trim()
  return value ? resolve(value) : null
}
