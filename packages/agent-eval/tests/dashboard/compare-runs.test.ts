import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';
import type { RunResult } from '../../src/types.js';
import { initDatabase } from '../../src/storage/database.js';
import { insertRun } from '../../src/storage/runs.js';
import { normalizeRunDetail, normalizeRunSummary, unwrapRunsList } from '../../src/dashboard/lib/compare-runs.js';
import {
  compareBatches,
  findCompareBatch,
  formatBatchLabel,
  groupRunsIntoBatches,
  MISSING_STATUS,
  queryCompareBatches,
  type BatchRunLike,
  type BatchTestCaseLike,
} from '../../src/dashboard/lib/compare-batches.js';
import { buildRunsListWhere } from '../../src/dashboard/lib/runs-query.js';

describe('normalizeRunSummary', () => {
  it('maps list-API fields (id, timestamp, total_input_tokens)', () => {
    const s = normalizeRunSummary({
      id: 'abc',
      agent: 'greeter',
      eval_spec: 'greeter',
      status: 'pass',
      timestamp: '2026-01-01T00:00:00.000Z',
      total_input_tokens: 10,
      total_output_tokens: 4,
      total_cost: 0.1,
      total_duration: 50,
      git_branch: 'master',
      git_commit: 'deadbeef',
    });
    expect(s.id).toBe('abc');
    expect(s.timestamp).toBe('2026-01-01T00:00:00.000Z');
    expect(s.total_input_tokens).toBe(10);
    expect(s.usedModels).toEqual([]);
  });

  it('maps usedModels from list-API camelCase or used_models JSON', () => {
    expect(
      normalizeRunSummary({
        id: 'm1',
        usedModels: ['opencode/gpt-5.5', 'anthropic/claude-sonnet-4-5'],
      }).usedModels,
    ).toEqual(['anthropic/claude-sonnet-4-5', 'opencode/gpt-5.5']);
    expect(
      normalizeRunSummary({
        run_id: 'm2',
        used_models: '["opencode/gpt-5.5"]',
      }).usedModels,
    ).toEqual(['opencode/gpt-5.5']);
  });

  it('maps legacy Compare DTO aliases (started_at, total_tokens_in, run_id)', () => {
    const s = normalizeRunSummary({
      run_id: 'xyz',
      agent: 'a',
      eval_spec: 'a',
      status: 'fail',
      started_at: '2026-02-02T00:00:00.000Z',
      total_tokens_in: 3,
      total_tokens_out: 1,
      total_cost: 0,
      total_duration: 1,
      git_branch: '',
      git_commit: '',
    });
    expect(s.id).toBe('xyz');
    expect(s.timestamp).toBe('2026-02-02T00:00:00.000Z');
    expect(s.total_input_tokens).toBe(3);
    expect(s.total_output_tokens).toBe(1);
  });
});

describe('normalizeRunDetail', () => {
  it('maps SQLite test_cases columns onto compare rows', () => {
    const d = normalizeRunDetail({
      run_id: 'r1',
      agent: 'a',
      eval_spec: 'a',
      status: 'pass',
      timestamp: 't',
      total_input_tokens: 1,
      total_output_tokens: 1,
      total_cost: 0,
      total_duration: 1,
      git_branch: '',
      git_commit: '',
      testCases: [
        {
          case_id: 'tc1',
          status: 'fail',
          manual_status: 'pass',
          output: 'hi',
          input_tokens: 2,
          output_tokens: 3,
          cost: 0.01,
          duration: 9,
        },
      ],
    });
    expect(d.testCases[0]).toMatchObject({
      case_id: 'tc1',
      status: 'pass',
      input_tokens: 2,
      output_tokens: 3,
    });
  });
});

describe('unwrapRunsList', () => {
  it('returns a legacy bare array', () => {
    expect(unwrapRunsList([{ id: 'a' }])).toEqual([{ id: 'a' }]);
  });

  it('unwraps the paginated { runs } payload', () => {
    expect(unwrapRunsList({ runs: [{ id: 'b' }], total: 1 })).toEqual([{ id: 'b' }]);
  });

  it('returns [] for unexpected payloads', () => {
    expect(unwrapRunsList(null)).toEqual([]);
    expect(unwrapRunsList({ error: 'nope' })).toEqual([]);
  });
});

/* ------------------------------------------------------------------ *
 * #50: a run is a batch.
 *
 * One Run-tab invocation writes many runs that share a `job_id`. Compare
 * therefore picks *batches*, not rows. Runs whose `job_id` is null predate
 * batching and must stay individually comparable, or the history view breaks.
 * ------------------------------------------------------------------ */

describe('groupRunsIntoBatches', () => {
  /** Minimal run row — only the fields the batch grouping reads. */
  const run = (runId: string, jobId: string | null, extra: Partial<BatchRunLike> = {}): BatchRunLike => ({
    run_id: runId,
    job_id: jobId,
    eval_spec: extra.eval_spec ?? runId,
    agent: extra.agent ?? 'test-wizard',
    timestamp: extra.timestamp ?? '2026-01-01T00:00:00.000Z',
    git_branch: extra.git_branch ?? 'main',
    used_models: extra.used_models ?? null,
    total_input_tokens: extra.total_input_tokens ?? 0,
    total_output_tokens: extra.total_output_tokens ?? 0,
    total_cost: extra.total_cost ?? 0,
    total_duration: extra.total_duration ?? 0,
  });

  it('collapses every run of one job_id into a single batch', () => {
    const batches = groupRunsIntoBatches([
      run('r1', 'job-a'),
      run('r2', 'job-a'),
      run('r3', 'job-a'),
    ]);
    expect(batches).toHaveLength(1);
    expect(batches[0].runIds).toEqual(['r1', 'r2', 'r3']);
    expect(batches[0].specCount).toBe(3);
  });

  it('keeps distinct job_ids as distinct batches', () => {
    const batches = groupRunsIntoBatches([
      run('r1', 'job-a'),
      run('r2', 'job-a'),
      run('r3', 'job-b'),
    ]);
    expect(batches.map((b) => b.runIds)).toEqual([['r1', 'r2'], ['r3']]);
  });

  it('gives every job_id-null run its own single-run batch', () => {
    const batches = groupRunsIntoBatches([
      run('old-1', null),
      run('old-2', null),
      run('new-1', 'job-a'),
    ]);
    const nullBatches = batches.filter((b) => b.kind === 'single');
    expect(nullBatches.map((b) => b.runIds)).toEqual([['old-1'], ['old-2']]);
    // A pre-batching run keyed by run_id must not be confused with a real batch.
    expect(nullBatches.map((b) => b.key)).toEqual(['old-1', 'old-2']);
    expect(batches.find((b) => b.key === 'job-a')?.kind).toBe('batch');
  });

  it('returns [] for no runs', () => {
    expect(groupRunsIntoBatches([])).toEqual([]);
  });
});

describe('compareBatches', () => {
  const tc = (runId: string, caseId: string, status: string): BatchTestCaseLike => ({
    run_id: runId,
    case_id: caseId,
    status,
    manual_status: null,
  });

  it('unions case_ids across two batches of *different* specs', () => {
    // Batch A ran spec-alpha (2 cases), batch B ran spec-beta (2 cases).
    // A join on a single run would only ever see one spec's cases.
    const a = compareBatches(
      'job-a',
      [tc('a1', 'alpha-1', 'pass'), tc('a1', 'alpha-2', 'pass'), tc('a2', 'alpha-3', 'pass')],
      'job-b',
      [tc('b1', 'beta-1', 'pass'), tc('b2', 'beta-2', 'fail')],
    );
    expect(a.caseIds).toEqual(['alpha-1', 'alpha-2', 'alpha-3', 'beta-1', 'beta-2']);
  });

  it('reports a case_id present in one batch and absent from the other, as "—" on the missing side', () => {
    const result = compareBatches(
      'job-a',
      [tc('a1', 'shared', 'pass'), tc('a1', 'only-in-a', 'pass')],
      'job-b',
      [tc('b1', 'shared', 'pass'), tc('b1', 'only-in-b', 'fail')],
    );
    const rows = result.rows;
    const onlyA = rows.find((r) => r.case_id === 'only-in-a');
    const onlyB = rows.find((r) => r.case_id === 'only-in-b');
    // The row exists — it is not dropped.
    expect(onlyA).toBeDefined();
    expect(onlyA!.status1).toBe('pass');
    // A missing side renders as "—", never as "pass": counting an absent case as
    // a pass would silently flatter whichever batch has fewer cases.
    expect(onlyA!.status2).toBe('—');
    expect(onlyB!.status1).toBe('—');
    expect(onlyB!.status2).toBe('fail');
  });

  it('prefers manual_status over automated status when joining', () => {
    const result = compareBatches(
      'job-a',
      [{ run_id: 'a1', case_id: 'c1', status: 'fail', manual_status: 'pass' }],
      'job-b',
      [tc('b1', 'c1', 'fail')],
    );
    expect(result.rows[0]).toMatchObject({ case_id: 'c1', status1: 'pass', status2: 'fail' });
  });

  it('flags a regression pass -> fail but not the reverse', () => {
    const result = compareBatches(
      'job-a',
      [tc('a1', 'c1', 'pass'), tc('a1', 'c2', 'fail')],
      'job-b',
      [tc('b1', 'c1', 'fail'), tc('b1', 'c2', 'pass')],
    );
    const c1 = result.rows.find((r) => r.case_id === 'c1')!;
    const c2 = result.rows.find((r) => r.case_id === 'c2')!;
    expect(c1.regression).toBe(true);
    expect(c1.fixed).toBe(false);
    expect(c2.regression).toBe(false);
    expect(c2.fixed).toBe(true);
  });

  it('a batch of one behaves exactly like a plain run (old-data regression guard)', () => {
    // Two pre-batching single runs of the same spec: the union is exactly that
    // spec's case_ids, both sides populated, no "—" anywhere.
    const result = compareBatches(
      'old-1',
      [tc('old-1', 'c1', 'pass'), tc('old-1', 'c2', 'fail')],
      'old-2',
      [tc('old-2', 'c1', 'pass'), tc('old-2', 'c2', 'pass')],
    );
    expect(result.caseIds).toEqual(['c1', 'c2']);
    expect(result.rows.map((r) => [r.status1, r.status2])).toEqual([
      ['pass', 'pass'],
      ['fail', 'pass'],
    ]);
    expect(result.rows.some((r) => r.status1 === '—' || r.status2 === '—')).toBe(false);
  });

  it('sums run-level totals per batch', () => {
    const result = compareBatches(
      'job-a',
      [tc('a1', 'c1', 'pass'), tc('a2', 'c2', 'pass')],
      'job-b',
      [tc('b1', 'c1', 'pass')],
    );
    expect(result.totalTestCases).toEqual({ 1: 2, 2: 1 });
    expect(result.passRates).toEqual({ 1: 100, 2: 100 });
  });

  it('reports an empty batch as 0% pass rate rather than NaN', () => {
    const result = compareBatches('job-a', [], 'job-b', [tc('b1', 'c1', 'pass')]);
    expect(result.passRates[1]).toBe(0);
    expect(result.totalTestCases[1]).toBe(0);
  });
});

describe('formatBatchLabel', () => {
  it('includes the spec count and the branch so two runs can be told apart', () => {
    const batch = groupRunsIntoBatches([
      {
        run_id: 'r1',
        job_id: 'job-a',
        eval_spec: 'alpha',
        agent: 'test-wizard',
        timestamp: '2026-03-04T10:00:00.000Z',
        git_branch: 'feature-x',
        used_models: '["opencode/gpt-5.5"]',
        total_input_tokens: 0,
        total_output_tokens: 0,
        total_cost: 0,
        total_duration: 0,
      },
      {
        run_id: 'r2',
        job_id: 'job-a',
        eval_spec: 'beta',
        agent: 'test-wizard',
        timestamp: '2026-03-04T10:00:00.000Z',
        git_branch: 'feature-x',
        used_models: null,
        total_input_tokens: 0,
        total_output_tokens: 0,
        total_cost: 0,
        total_duration: 0,
      },
    ])[0];
    const label = formatBatchLabel(batch);
    expect(label).toContain('2 specs');
    expect(label).toContain('feature-x');
    expect(label).toContain('gpt-5.5');
  });
});

/* ------------------------------------------------------------------ *
 * The routes, against a real SQLite DB. The pure functions above pin the
 * semantics; these prove the SQL that feeds them actually runs.
 * ------------------------------------------------------------------ */

function makeRun(runId: string, jobId: string | null, caseIds: string[], status = 'pass'): RunResult {
  return {
    runId,
    jobId: jobId ?? undefined,
    evalSpec: runId,
    agent: 'test-wizard',
    timestamp: new Date('2026-03-04T10:00:00Z'),
    git: { branch: 'main', commit: 'abc123', dirty: false },
    totalTokens: { input: 10, output: 5 },
    totalCost: 0.001,
    totalDuration: 3,
    status: status as RunResult['status'],
    testCases: caseIds.map((caseId, i) => ({
      id: `${runId}-tc-${i}`,
      caseId,
      status: 'pass' as const,
      output: 'ok',
      duration: 1,
      tokens: { input: 1, output: 1 },
      cost: 0,
      assertions: [],
      trace: [],
    })),
  };
}

describe('compare batch endpoints (SQL)', () => {
  let tmpDir: string;
  let db: Database.Database;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `agent-eval-compare-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    mkdirSync(tmpDir, { recursive: true });
    db = initDatabase(join(tmpDir, 'test.db'));
    // Batch A: two runs (two specs) under one job_id.
    insertRun(db, makeRun('a1', 'job-a', ['alpha-1', 'alpha-2']));
    insertRun(db, makeRun('a2', 'job-a', ['alpha-3']));
    // Batch B: one run under a different job_id, different spec entirely.
    insertRun(db, makeRun('b1', 'job-b', ['beta-1', 'beta-2']));
    // Pre-batching runs: job_id stays null, never backfilled.
    insertRun(db, makeRun('old-1', null, ['gamma-1']));
    insertRun(db, makeRun('old-2', null, ['gamma-1']));
  });

  afterEach(() => {
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  const noScope = { project: '', branch: '', archived: false };

  it('GET /api/compare/batches groups 5 rows into 4 batches', () => {
    const batches = queryCompareBatches(db, noScope, buildRunsListWhere, 200);
    expect(batches).toHaveLength(4);
    const a = batches.find((b) => b.key === 'job-a')!;
    expect(a.runIds).toEqual(['a1', 'a2']);
    expect(a.specCount).toBe(2);
    expect(a.kind).toBe('batch');
    expect(batches.filter((b) => b.kind === 'single').map((b) => b.key).sort()).toEqual(['old-1', 'old-2']);
  });

  it('batch detail returns every test_case across every run in the batch', () => {
    const detail = findCompareBatch(db, 'job-a')!;
    // a1 has 2 cases, a2 has 1 -> the batch has 3, from one HTTP call.
    expect(detail.testCases.map((t) => t.case_id)).toEqual(['alpha-1', 'alpha-2', 'alpha-3']);
    expect(detail.runIds).toEqual(['a1', 'a2']);
  });

  it('batch detail resolves a pre-batching run by run_id', () => {
    const detail = findCompareBatch(db, 'old-1')!;
    expect(detail.kind).toBe('single');
    expect(detail.testCases.map((t) => t.case_id)).toEqual(['gamma-1']);
  });

  it('batch detail returns null for an unknown key', () => {
    expect(findCompareBatch(db, 'nope')).toBeNull();
  });

  it('two batches of different specs union their case_ids end to end', () => {
    const a = findCompareBatch(db, 'job-a')!;
    const b = findCompareBatch(db, 'job-b')!;
    const cmp = compareBatches(a.key, a.testCases, b.key, b.testCases);
    expect(cmp.caseIds).toEqual(['alpha-1', 'alpha-2', 'alpha-3', 'beta-1', 'beta-2']);
    // Every alpha case is absent from batch B and shows "—", not "pass".
    const alpha = cmp.rows.find((r) => r.case_id === 'alpha-1')!;
    expect(alpha.status1).toBe('pass');
    expect(alpha.status2).toBe(MISSING_STATUS);
    expect(cmp.passRates).toEqual({ 1: 100, 2: 100 });
  });

  it('two pre-batching runs compare exactly like before (no "—" cells)', () => {
    const a = findCompareBatch(db, 'old-1')!;
    const b = findCompareBatch(db, 'old-2')!;
    const cmp = compareBatches(a.key, a.testCases, b.key, b.testCases);
    expect(cmp.caseIds).toEqual(['gamma-1']);
    expect(cmp.rows[0]).toMatchObject({ status1: 'pass', status2: 'pass', regression: false });
  });
});
