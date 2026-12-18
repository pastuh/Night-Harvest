import type Database from 'better-sqlite3'

/**
 * Migration 3: forgotten_selections keeps the model name, the version name and the path of one local preview
 * copy for the Missing → Forgotten card. The table is created in the frozen migration 1, so the columns are added here.
 * Frozen and self-contained. Idempotent: a DB whose user_version was reset (migration 1 reruns) already has them.
 * Existing rows keep NULL (no backfill; their card shows the "Model #id" fallback).
 */
export function addForgottenDetailsColumnsV3(db: Database.Database): void {
  const columns = (db.pragma('table_info(forgotten_selections)') as { name: string }[]).map((c) => c.name)
  for (const name of ['model_name', 'version_name', 'preview_path']) {
    if (!columns.includes(name)) db.exec(`ALTER TABLE forgotten_selections ADD COLUMN ${name} TEXT`)
  }
}
