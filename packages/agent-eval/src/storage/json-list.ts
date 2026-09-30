/** Parse a JSON string array column (used_agents / used_skills / used_commands / used_models). */
export function parseStringList(raw: unknown): string[] {
  if (raw == null || raw === '') return [];
  if (Array.isArray(raw)) {
    return [...new Set(raw.filter((x): x is string => typeof x === 'string' && x.trim() !== ''))].sort();
  }
  if (typeof raw === 'string') {
    try {
      return parseStringList(JSON.parse(raw) as unknown);
    } catch {
      return [];
    }
  }
  return [];
}

/** Merge several string lists into a sorted unique array. */
export function mergeStringLists(...lists: Array<string[] | undefined>): string[] {
  const set = new Set<string>();
  for (const list of lists) {
    for (const item of list ?? []) {
      if (item.trim()) set.add(item);
    }
  }
  return [...set].sort();
}
