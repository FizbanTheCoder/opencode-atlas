import type Database from 'better-sqlite3';
import { parseStringList, mergeStringLists } from './suite';

/**
 * Compare operates on *batches*, not rows (#50).
 *
 * One Run-tab invocation runs every selected spec and writes one run per spec,
 * all sharing a `job_id`. A 20-spec selection is therefore a single batch of 20
 * runs, not 20 comparable things. The old compare page joined two runs on
 * `case_id` inside one run's rows, which only worked when both sides covered the
 * same spec — true for two runs of one spec, false for two batches of different
 * specs. Under batching "compare run 1 vs run 2" stops meaning anything.
 *
 * Runs with `job_id IS NULL` predate batching. They are never backfilled, and
 * each becomes its own single-run batch so old history stays comparable.
 */

/** Fields of a `runs` row that batch grouping and labelling read. */
export interface BatchRunLike {
  run_id: string;
  job_id: string | null;
  eval_spec: string;
  agent: string;
  timestamp: string;
  git_branch: string | null;
  used_models: string | null;
  total_input_tokens: number;
  total_output_tokens: number;
  total_cost: number;
  total_duration: number;
}

/** Fields of a `test_cases` row the comparison join needs. */
export interface BatchTestCaseLike {
  run_id: string;
  case_id: string;
  status: string;
  manual_status: string | null;
}

export type BatchKind = 'batch' | 'single';

export interface CompareBatch {
  /**
   * Selector value: the `job_id`, or the `run_id` for a pre-batching run. Always
   * unique across the list — the two id spaces cannot collide because a
   * `job_id` is never a `run_id`.
   */
  key: string;
  /** 'batch' = a real invocation (job_id set); 'single' = predates batching. */
  kind: BatchKind;
  runIds: string[];
  /** Number of runs in the batch — "how many specs this invocation covered". */
  specCount: number;
  /** Newest run in the batch, ISO string. Drives batch recency ordering. */
  timestamp: string;
  agent: string;
  branches: string[];
  usedModels: string[];
  total_input_tokens: number;
  total_output_tokens: number;
  total_cost: number;
  total_duration: number;
}

/** Rendered for a missing side of a `case_id` join. */
export const MISSING_STATUS = '—';

function nonEmpty(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Group run rows into comparable batches.
 *
 * Shared `job_id` → one batch. `job_id` null → one batch per run, keyed by
 * `run_id`. Ordering is newest-first on the batch timestamp so the selector
 * lists the most recent invocations first, with the `run_id` key as a stable
 * tiebreaker so equal timestamps cannot reorder between renders.
 */
export function groupRunsIntoBatches(runs: BatchRunLike[]): CompareBatch[] {
  const groups = new Map<string, BatchRunLike[]>();
  for (const run of runs) {
    const jobId = nonEmpty(run.job_id);
    const key = jobId ?? run.run_id;
    const bucket = groups.get(key);
    if (bucket) bucket.push(run);
    else groups.set(key, [run]);
  }

  const batches: CompareBatch[] = [];
  for (const [key, members] of groups) {
    const jobId = nonEmpty(members[0].job_id);
    const timestamps = members.map((m) => m.timestamp).filter(Boolean).sort();
    batches.push({
      key,
      kind: jobId ? 'batch' : 'single',
      runIds: members.map((m) => m.run_id).sort(),
      specCount: members.length,
      timestamp: timestamps[timestamps.length - 1] ?? '',
      agent: members[0].agent ?? '',
      branches: [...new Set(members.map((m) => nonEmpty(m.git_branch)).filter((b): b is string => !!b))].sort(),
      usedModels: mergeStringLists(...members.map((m) => parseStringList(m.used_models))),
      total_input_tokens: members.reduce((sum, m) => sum + num(m.total_input_tokens), 0),
      total_output_tokens: members.reduce((sum, m) => sum + num(m.total_output_tokens), 0),
      total_cost: members.reduce((sum, m) => sum + num(m.total_cost), 0),
      total_duration: members.reduce((sum, m) => sum + num(m.total_duration), 0),
    });
  }

  batches.sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : a.key.localeCompare(b.key)));
  return batches;
}

/** Selector label: enough for a person to tell two batches apart at a glance. */
export function formatBatchLabel(batch: CompareBatch): string {
  const shortId = batch.kind === 'batch' ? batch.key.slice(0, 8) : batch.runIds[0].slice(0, 8);
  const date = new Date(batch.timestamp).toLocaleDateString();
  const specs = `${batch.specCount} spec${batch.specCount === 1 ? '' : 's'}`;
  const branch = batch.branches.length ? batch.branches.join(', ') : 'no branch';
  const models = batch.usedModels.length ? ` · ${batch.usedModels.join(', ')}` : '';
  const legacy = batch.kind === 'single' ? ' · pre-batching run' : '';
  return `${shortId} — ${specs} · ${branch}${models} — ${date}${legacy}`;
}

/**
 * A batch and its test cases, as the detail endpoint returns it: the batch
 * metadata plus every `test_case` across every run in the batch, already
 * flattened so the client never fans out one request per run.
 */
export interface CompareBatchDetail extends CompareBatch {
  testCases: BatchTestCaseLike[];
}

export interface CaseComparisonRow {
  case_id: string;
  /** Effective status on side 1, or MISSING_STATUS when the case is absent. */
  status1: string;
  status2: string;
  regression: boolean;
  fixed: boolean;
}

export interface BatchComparison {
  caseIds: string[];
  rows: CaseComparisonRow[];
  /** Keyed by side: 1 and 2. */
  totalTestCases: Record<number, number>;
  passRates: Record<number, number>;
}

/** manual_status wins over the automated status, matching the run detail view. */
function effectiveStatus(tc: BatchTestCaseLike): string {
  return nonEmpty(tc.manual_status) ?? tc.status;
}

/** Index one side's cases by `case_id`; last write wins on duplicates. */
function indexByCaseId(cases: BatchTestCaseLike[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const tc of cases) map.set(tc.case_id, effectiveStatus(tc));
  return map;
}

/**
 * Join two batches on `case_id` over the **union** of both sides' case_ids.
 *
 * A `case_id` present in one batch and absent from the other is reported, not
 * dropped — that asymmetry is the whole reason to compare batches. The absent
 * side renders as MISSING_STATUS, never as a pass: counting a case the batch
 * never ran as a pass would silently flatter whichever batch covers fewer cases.
 *
 * `case_id` is a bare string across the whole schema, not namespaced per spec,
 * so the union is well defined and two specs' identically-named cases join.
 */
export function compareBatches(
  _key1: string,
  cases1: BatchTestCaseLike[],
  _key2: string,
  cases2: BatchTestCaseLike[],
): BatchComparison {
  const map1 = indexByCaseId(cases1);
  const map2 = indexByCaseId(cases2);
  const caseIds = [...new Set([...map1.keys(), ...map2.keys()])].sort();

  const rows = caseIds.map((case_id) => {
    const status1 = map1.get(case_id) ?? MISSING_STATUS;
    const status2 = map2.get(case_id) ?? MISSING_STATUS;
    return {
      case_id,
      status1,
      status2,
      regression: status1 === 'pass' && status2 === 'fail',
      fixed: status1 === 'fail' && status2 === 'pass',
    };
  });

  const passRate = (cases: BatchTestCaseLike[]): number => {
    if (cases.length === 0) return 0;
    return (cases.filter((c) => effectiveStatus(c) === 'pass').length / cases.length) * 100;
  };

  return {
    caseIds,
    rows,
    totalTestCases: { 1: cases1.length, 2: cases2.length },
    passRates: { 1: passRate(cases1), 2: passRate(cases2) },
  };
}

/* ------------------------------------------------------------------ *
 * Data access. Lives here rather than in the route files so the SQL is
 * testable without pulling in `next/server`, matching how runs-query and
 * run-lifecycle are structured.
 * ------------------------------------------------------------------ */

const RUN_COLUMNS = `run_id, job_id, eval_spec, agent, timestamp, git_branch, used_models,
  total_input_tokens, total_output_tokens, total_cost, total_duration`;

/** The `runs` filters that make sense when picking whole batches to compare. */
export interface BatchScopeQuery {
  project: string;
  branch: string;
  archived: boolean;
}

/**
 * Builds a WHERE fragment for the batch list. Accepts the full `RunsListQuery`
 * — the fields other than project/branch/archived are ignored, which is the
 * point: a batch is a set of specs, so filtering one of its runs out would
 * shrink the batch into a partial and therefore a false comparison. Passed in
 * rather than imported so the batch list stays tied to `buildRunsListWhere`'s
 * own scoping rules instead of restating them.
 */
type BatchWhereBuilder = (
  query: Parameters<typeof import('./runs-query').buildRunsListWhere>[0],
) => { clause: string; params: unknown[] };

/**
 * Recent batches, newest first.
 *
 * Rows are over-fetched (up to `limit` runs) and grouped in JS rather than
 * grouped in SQL: the batch boundary is `job_id`, and a SQL `LIMIT` applies
 * before grouping, so it would truncate a 20-run batch to a fraction of itself.
 */
export function queryCompareBatches(
  db: Database.Database,
  scope: Parameters<BatchWhereBuilder>[0],
  buildWhere: BatchWhereBuilder,
  limit: number,
): CompareBatch[] {
  const where = buildWhere(scope);
  const rows = db
    .prepare(`SELECT ${RUN_COLUMNS} FROM runs ${where.clause ? `WHERE ${where.clause}` : ''}
              ORDER BY timestamp DESC, run_id ASC LIMIT ?`)
    .all(...where.params, limit) as BatchRunLike[];
  return groupRunsIntoBatches(rows);
}

/**
 * One batch with every `test_case` across every run in it, flattened.
 *
 * This is the point of the endpoint: the page used to fetch each run
 * individually, so a 20-spec batch cost 20 round-trips. One IN query serves any
 * batch size. Chunked because SQLite caps host parameters per statement.
 */
export function findCompareBatch(db: Database.Database, key: string): CompareBatchDetail | null {
  const jobRows = db
    .prepare(`SELECT ${RUN_COLUMNS} FROM runs WHERE job_id = ? ORDER BY timestamp, run_id`)
    .all(key) as BatchRunLike[];
  const rows =
    jobRows.length > 0
      ? jobRows
      : (db.prepare(`SELECT ${RUN_COLUMNS} FROM runs WHERE run_id = ?`).all(key) as BatchRunLike[]);
  if (rows.length === 0) return null;

  const batch = groupRunsIntoBatches(rows)[0];
  const CHUNK = 200;
  const testCases: BatchTestCaseLike[] = [];
  for (let i = 0; i < batch.runIds.length; i += CHUNK) {
    const slice = batch.runIds.slice(i, i + CHUNK);
    const placeholders = slice.map(() => '?').join(',');
    testCases.push(
      ...(db
        .prepare(
          `SELECT run_id, case_id, status, manual_status FROM test_cases
           WHERE run_id IN (${placeholders}) ORDER BY run_id, case_id`,
        )
        .all(...slice) as BatchTestCaseLike[]),
    );
  }
  return { ...batch, testCases };
}