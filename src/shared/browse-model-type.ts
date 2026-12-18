/**
 * Browse model type filter. Labels follow the Early access sidebar
 * (DeferredTab resolveDeferredModelType): Civitai sends LORA / Checkpoint /
 * TextualInversion / … in varying case. A card without a type counts as LoRA.
 */
export function browseModelTypeLabel(type?: string): string {
  const raw = (type ?? '').trim()
  const upper = raw.toUpperCase()
  if (!raw || upper === 'LORA' || upper === 'LORAS') return 'LoRA'
  if (upper === 'CHECKPOINT' || upper === 'CHECKPOINTS') return 'Checkpoint'
  if (upper === 'TEXTUALINVERSION' || upper === 'TEXTUAL INVERSION') return 'TextualInversion'
  if (upper === 'VAE') return 'VAE'
  if (upper === 'TEXENCODER' || upper === 'TEXTENCODER' || upper === 'TEXT ENCODER') return 'Text Encoder'
  return raw
}

/** Count cards per type label (case-insensitive, first-seen label kept), sorted by label. */
export function countBrowseModelTypes(items: ReadonlyArray<{ type?: string }>): [string, number][] {
  const counts = new Map<string, [string, number]>()
  // The cards share a few type strings; each string is normalised once per call.
  const byType = new Map<string | undefined, [string, number]>()
  for (const item of items) {
    let entry = byType.get(item.type)
    if (!entry) {
      const label = browseModelTypeLabel(item.type)
      const key = label.toLowerCase()
      entry = counts.get(key)
      if (!entry) {
        entry = [label, 0]
        counts.set(key, entry)
      }
      byType.set(item.type, entry)
    }
    entry[1]++
  }
  return [...counts.values()].sort((a, b) => a[0].localeCompare(b[0]))
}

/** No filter matches every card; otherwise compare labels case-insensitively. */
export function matchesBrowseModelType(type: string | undefined, filter: string | null): boolean {
  if (!filter) return true
  return browseModelTypeLabel(type).toLowerCase() === filter.trim().toLowerCase()
}
