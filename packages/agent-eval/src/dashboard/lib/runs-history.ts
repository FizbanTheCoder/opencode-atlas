import type Database from 'better-sqlite3';
import {
  DEFAULT_RUNS_LIMIT,
  MAX_RUNS_LIMIT,
  buildRunsListOrderBy,
  buildRunsListWhere,
} from './runs-query';
import { SUITE_SQL } from './suite';

/**
 * #55: execution history for a single eval spec (the Allure "History" tab).
 *
 * Scope is the SPEC NAME — `SUITE_SQL` (`COALESCE(NULLIF(TRIM(suite),''), eval_spec)`),
 * the same grouping key the Runs table shows in its Spec column — never
 * `job_id`. One invocation (one `job_id`) runs many specs, so a per-batch
 * history would mix unrelated specs together; per-spec history is what answers
 * "has this test been flaky?".
 *
 * Ordering and filtering reuse `runs-query`'s allow-listed sort (`SORT_COLUMNS`
 * via `buildRunsListOrderBy`) and WHERE builder rather than a second sort path,
 * so a sort key added there works here too and pagination keeps its stable
 * `run_id` tiebreaker.
 */

export interface RunsHistoryQuery {
  /** Eval spec name (`suite`, else legacy `eval_spec`). Trimmed; '' matches nothing. */
  spec: string;
  project: string;
  branch: string;
  page: number;
  limit: number;
  /** Column to sort by; only keys of runs-query's SORT_COLUMNS are honoured. */
  sort: string;
  dir: string;
  archived: boolean;
}

/**
 * How this spec fared in one run. `unknown` is a first-class outcome: a run can
 * carry the spec (it is part of the batch) yet record no case results — a
 * crashed collector, a filtered-out spec, or a run that predates case
 * persistence. Rendering that as a pass would invent a green the evidence does
 * not support, and it is exactly the kind of hole a flakiness view must not
 * paper over.
 */
export type SpecOutcome = 'pass' | 'fail' | 'error' | 'unknown';

export interface SpecHistoryEntry {
  runId: string;
  /** The run row's own status (what the Runs table shows). */
  status: string;
  /** Per-spec verdict derived from recorded case results; 'unknown' when there are none. */
  outcome: SpecOutcome;
  timestamp: string;
  agent: string | null;
  runner: string | null;
  gitBranch: string | null;
  gitCommit: string | null;
  totalCost: number;
  totalDuration: number;
  totalTokens: number;
  /** Recorded test cases for this run. 0 => outcome is 'unknown'. */
  caseCount: number;
  /** Cases whose effective status (manual override, else automated) is 'pass'. */
  casesPassed: number;
  archived: boolean;
}

export interface SpecHistorySummary {
  total: number;
  pass: number;
  fail: number;
  error: number;
  unknown: number;
  /** pass / (pass + fail + error). Unknown runs are excluded, not counted as passes. */
  passRate: number;
}

export interface SpecHistoryResponse {
  spec: string;
  entries: SpecHistoryEntry[];
  summary: SpecHistorySummary;
  total: number;
  limit: number;
  offset: number;
  page: number;
  pageCount: number;
}

function trimParam(value: string | null | undefined): string {
  return (value ?? '').trim();
}

function parsePositiveInt(value: string | null, fallback: number, max?: number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return fallback;
  const floored = Math.floor(n);
  return max != null ? Math.min(max, floored) : floored;
}

export function parseRunsHistorySearchParams(
  spec: string,
  params: Pick<URLSearchParams, 'get'>,
): RunsHistoryQuery {
  return {
    spec: typeof spec === 'string' ? spec.trim() : '',
    project: trimParam(params.get('project')),
    branch: trimParam(params.get('branch')),
    page: parsePositiveInt(params.get('page'), 1),
    limit: parsePositiveInt(params.get('limit'), DEFAULT_RUNS_LIMIT, MAX_RUNS_LIMIT),
    sort: trimParam(params.get('sort')),
    // Newest-first is the default: "was it green when I last ran it?"
    dir: trimParam(params.get('dir')).toLowerCase() === 'asc' ? 'asc' : 'desc',
    archived: ['1', 'true', 'yes'].includes(trimParam(params.get('archived')).toLowerCase()),
  };
}

/**
 * Aggregate the per-spec outcome from this run's test cases.
 *
 * The run row's own `status` is deliberately NOT the answer: it is the verdict
 * for the whole run and is inherited from `eval_spec` bookkeeping, so using it
 * here would report a pass for a run that recorded nothing about this spec.
 * Cases are the evidence. Zero cases (or cases whose statuses are all blank)
 * means the result is unknown.
 */
export function deriveOutcome(
  runStatus: string,
  caseCount: number,
  caseStatuses: string[],
): SpecOutcome {
  if (caseCount <= 0 || caseStatuses.length === 0) return 'unknown';
  const effective = caseStatuses.filter((s) => s && s !== 'skipped');
  if (effective.length === 0) return 'unknown';
  // Worst-case wins, mirroring computeRunStatus: error > fail > pass.
  if (effective.includes('error') || effective.includes('timeout')) return 'error';
  if (effective.includes('fail')) return 'fail';
  if (effective.includes('pass')) return 'pass';
  // Cases exist but none carry a recognised status — still no verdict.
  return runStatus === 'error' ? 'error' : 'unknown';
}

const HISTORY_SELECT = `
  SELECT runs.run_id AS runId,
    runs.status AS status,
    runs.timestamp AS timestamp,
    runs.agent AS agent,
    runs.runner AS runner,
    runs.git_branch AS gitBranch,
    runs.git_commit AS gitCommit,
    runs.total_cost AS totalCost,
    runs.total_duration AS totalDuration,
    (runs.total_input_tokens + runs.total_output_tokens) AS totalTokens,
    runs.archived_at AS archivedAt,
    (SELECT COUNT(*) FROM test_cases tc WHERE tc.run_id = runs.run_id) AS caseCount,
    (SELECT COUNT(*) FROM test_cases tc WHERE tc.run_id = runs.run_id
       AND COALESCE(tc.manual_status, tc.status) = 'pass') AS casesPassed,
    (SELECT GROUP_CONCAT(COALESCE(tc.manual_status, tc.status), ',')
       FROM test_cases tc WHERE tc.run_id = runs.run_id) AS caseStatuses
  FROM runs`;

function mapEntry(row: Record<string, unknown>): SpecHistoryEntry {
  const caseCount = Number(row['caseCount']) || 0;
  const rawStatuses = typeof row['caseStatuses'] === 'string' ? row['caseStatuses'] : '';
  const caseStatuses = rawStatuses ? rawStatuses.split(',').filter(Boolean) : [];
  const status = String(row['status'] ?? '');
  return {
    runId: String(row['runId']),
    status,
    outcome: deriveOutcome(status, caseCount, caseStatuses),
    timestamp: String(row['timestamp'] ?? ''),
    agent: (row['agent'] as string | null) ?? null,
    runner: (row['runner'] as string | null) ?? null,
    gitBranch: (row['gitBranch'] as string | null) ?? null,
    gitCommit: (row['gitCommit'] as string | null) ?? null,
    totalCost: Number(row['totalCost']) || 0,
    totalDuration: Number(row['totalDuration']) || 0,
    totalTokens: Number(row['totalTokens']) || 0,
    caseCount,
    casesPassed: Number(row['casesPassed']) || 0,
    archived: !!row['archivedAt'],
  };
}

/**
 * Count the outcome split across every run for a spec (not one page).
 *
 * The split cannot be expressed as a plain `COUNT(*) GROUP BY status`: the
 * outcome is derived from each run's *test cases*, and a run whose row says
 * 'pass' but recorded no cases is 'unknown'. So this walks the same rows the
 * list query reads. It is a second pass over the spec's runs, which is cheap
 * here (a spec's history is bounded by recent runs) and keeps the header
 * identical on every page instead of drifting with pagination.
 */
function countOutcomes(
  db: Database.Database,
  query: RunsHistoryQuery,
  whereClause: string,
  params: unknown[],
): { pass: number; fail: number; error: number; unknown: number } {
  const rows = db
    .prepare(`${HISTORY_SELECT} ${whereClause}`)
    .all(...params) as Array<Record<string, unknown>>;
  const counts = { pass: 0, fail: 0, error: 0, unknown: 0 };
  for (const row of rows) counts[mapEntry(row).outcome]++;
  return counts;
}

function summarise(
  counts: { pass: number; fail: number; error: number; unknown: number },
  total: number,
): SpecHistorySummary {
  // Unknown runs are excluded from the rate rather than folded into it, so a
  // spec with many unrecorded runs does not look artificially green.
  const decided = counts.pass + counts.fail + counts.error;
  return {
    total,
    pass: counts.pass,
    fail: counts.fail,
    error: counts.error,
    unknown: counts.unknown,
    passRate: decided === 0 ? 0 : counts.pass / decided,
  };
}

export interface SpecHistoryOptions {
  /**
   * Pre-computed aggregate over ALL matching runs, skipping the second pass.
   * Callers that already have it (e.g. a page rendering several specs) can pass
   * it to avoid re-reading every run.
   */
  summary?: { pass: number; fail: number; error: number; unknown: number };
}

export function querySpecHistory(
  db: Database.Database,
  query: RunsHistoryQuery,
  opts: SpecHistoryOptions = {},
): SpecHistoryResponse {
  const spec = query.spec;

  // An empty spec is not "every spec" — that would turn a malformed link into
  // a full table of every run. It matches nothing.
  if (!spec) {
    return {
      spec,
      entries: [],
      summary: { total: 0, pass: 0, fail: 0, error: 0, unknown: 0, passRate: 0 },
      total: 0,
      limit: query.limit,
      offset: 0,
      page: 1,
      pageCount: 1,
    };
  }

  // Reuse the shared WHERE builder for archive + project/branch scope, then add
  // the spec equality. The spec value is bound, never interpolated.
  const scope = buildRunsListWhere(
    {
      suite: '',
      status: '',
      runner: '',
      agent: '',
      skill: '',
      command: '',
      model: '',
      q: '',
      project: query.project,
      branch: query.branch,
      archived: query.archived,
    },
    { includeFilters: false },
  );
  const conditions = [scope.clause, `${SUITE_SQL} = ?`].filter(Boolean);
  const whereClause = `WHERE ${conditions.join(' AND ')}`;
  const params = [...scope.params, spec];

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS n FROM runs ${whereClause}`)
    .get(...params) as { n: number };
  const total = Number(totalRow.n) || 0;
  const pageCount = Math.max(1, Math.ceil(total / query.limit));
  const page = Math.min(query.page, pageCount);
  const offset = (page - 1) * query.limit;

  // Shared sort allow-list + run_id tiebreaker, so paging is stable here too.
  const orderBy = buildRunsListOrderBy({ sort: query.sort, dir: query.dir });

  const rows = (
    db
      .prepare(`${HISTORY_SELECT} ${whereClause} ${orderBy} LIMIT ? OFFSET ?`)
      .all(...params, query.limit, offset) as Array<Record<string, unknown>>
  ).map(mapEntry);

  return {
    spec,
    entries: rows,
    summary: summarise(opts.summary ?? countOutcomes(db, query, whereClause, params), total),
    total,
    limit: query.limit,
    offset,
    page,
    pageCount,
  };
}