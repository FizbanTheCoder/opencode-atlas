export type ManualStatus = 'pass' | 'fail' | null;

export interface ReviewCaseRow {
  case_id: string;
  status: string;
  manual_status: string | null;
}

export interface ReviewMeta {
  passThreshold?: number | null;
  caseCount?: number;
  casesPassed?: number;
  repeatResults?: Array<{ caseId: string; passThreshold: number }>;
}

/** error if any errored/timed out, pass if all passed, otherwise fail. */
export function computeRunStatus(statuses: string[]): 'pass' | 'fail' | 'error' {
  if (statuses.some((s) => s === 'error' || s === 'timeout')) return 'error';
  if (statuses.every((s) => s === 'pass')) return 'pass';
  return 'fail';
}

/**
 * Count distinct cases that meet their pass threshold using EFFECTIVE
 * statuses (`manual_status ?? status`). Repeats of the same `case_id` are
 * one case — a raw row count would inflate pass rate after `--repeats`.
 */
export function countCasesPassed(rows: ReviewCaseRow[], meta: ReviewMeta | null | undefined): number {
  const groups = new Map<string, string[]>();
  for (const row of rows) {
    const list = groups.get(row.case_id) ?? [];
    list.push(row.manual_status ?? row.status);
    groups.set(row.case_id, list);
  }
  const thresholds = new Map(
    (meta?.repeatResults ?? []).map((r) => [r.caseId, r.passThreshold] as const),
  );
  const defaultThreshold = typeof meta?.passThreshold === 'number' ? meta.passThreshold : 1;
  let passed = 0;
  for (const [caseId, statuses] of groups) {
    if (statuses.some((s) => s === 'error' || s === 'timeout')) continue;
    const passCount = statuses.filter((s) => s === 'pass').length;
    const threshold = thresholds.get(caseId) ?? defaultThreshold;
    if (statuses.length > 0 && passCount / statuses.length >= threshold) passed += 1;
  }
  return passed;
}

export function patchMetaCasesPassed(
  rawMeta: string | null | undefined,
  rows: ReviewCaseRow[],
): string {
  let meta: ReviewMeta = {};
  if (typeof rawMeta === 'string' && rawMeta.length > 0) {
    try {
      meta = JSON.parse(rawMeta) as ReviewMeta;
    } catch {
      meta = {};
    }
  }
  const caseIds = new Set(rows.map((r) => r.case_id));
  meta.caseCount = caseIds.size;
  meta.casesPassed = countCasesPassed(rows, meta);
  return JSON.stringify(meta);
}
