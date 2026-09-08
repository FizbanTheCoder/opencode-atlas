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

/** Compact label like `skill:gauge-code-guard` or `agent:test-wizard via parent`. */
export function formatTarget(row: {
  agent?: string | null;
  skill?: string | null;
  command?: string | null;
  mode?: string | null;
  parent?: string | null;
}): string {
  const via = row.parent ? ` via ${row.parent}` : '';
  if (row.mode === 'command' && row.command) return `command:${row.command}${via}`;
  if (row.mode === 'skill' && row.skill) return `skill:${row.skill}`;
  if (row.command) return `command:${row.command}${via}`;
  if (row.skill && (row.mode === 'skill' || !row.agent || row.agent === 'unknown')) {
    return `skill:${row.skill}`;
  }
  if (row.agent && row.agent !== 'unknown') return `agent:${row.agent}${via}`;
  if (row.skill) return `skill:${row.skill}`;
  return 'unknown';
}

/** SQL expression for the suite grouping key (filename stem, else historical eval_spec). */
export const SUITE_SQL = `COALESCE(NULLIF(TRIM(suite), ''), eval_spec)`;

/** Active (not archived) runs — every stats query must include this. */
export const ACTIVE_RUN_SQL = `archived_at IS NULL`;

/** Soft-hidden runs (inspect / restore only). */
export const ARCHIVED_RUN_SQL = `archived_at IS NOT NULL`;
