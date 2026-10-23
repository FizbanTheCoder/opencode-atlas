import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';
import type { RunResult } from '../../src/types.js';
import { initDatabase } from '../../src/storage/database.js';
import { archiveRun, insertRun } from '../../src/storage/runs.js';
import {
  parseRunsHistorySearchParams,
  querySpecHistory,
} from '../../src/dashboard/lib/runs-history.js';

function makeRun(overrides: Partial<RunResult> = {}): RunResult {
  const runId = overrides.runId ?? 'run-1';
  return {
    runId,
    evalSpec: 'twu-caveman',
    agent: 'test-wizard',
    timestamp: new Date('2025-01-15T10:00:00Z'),
    git: { branch: 'main', commit: 'abc123', dirty: false },
    totalTokens: { input: 100, output: 50 },
    totalCost: 0.005,
    totalDuration: 12.5,
    status: 'pass',
    testCases: [
      {
        id: `${runId}-tc-1`,
        caseId: 'case-hello',
        status: 'pass',
        output: 'ok',
        duration: 1,
        tokens: { input: 1, output: 1 },
        cost: 0,
        assertions: [],
        trace: [],
      },
    ],
    ...overrides,
  };
}

describe('parseRunsHistorySearchParams', () => {
  it('takes the spec from the path and defaults to newest-first', () => {
    const q = parseRunsHistorySearchParams('twu-caveman', new URLSearchParams());
    expect(q.spec).toBe('twu-caveman');
    expect(q.sort).toBe('');
    expect(q.dir).toBe('desc');
    expect(q.page).toBe(1);
  });

  it('trims the spec and clamps limit', () => {
    const q = parseRunsHistorySearchParams('  twu-caveman  ', new URLSearchParams('limit=9999'));
    expect(q.spec).toBe('twu-caveman');
    expect(q.limit).toBeLessThanOrEqual(200);
  });
});

describe('querySpecHistory', () => {
  let tmpDir: string;
  let db: Database.Database;

  beforeEach(() => {
    tmpDir = join(
      tmpdir(),
      `agent-eval-runs-history-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    );
    mkdirSync(tmpDir, { recursive: true });
    db = initDatabase(join(tmpDir, 'test.db'));

    const rows: Partial<RunResult>[] = [
      {
        runId: 'greet-1',
        suite: 'greeting',
        evalSpec: 'greeting/greeter.yaml',
        status: 'pass',
        timestamp: new Date('2025-02-01T00:00:00Z'),
        projectPath: '/p/a',
        totalCost: 0.001,
        totalDuration: 10,
        totalTokens: { input: 100, output: 50 },
      },
      {
        runId: 'greet-2',
        suite: 'greeting',
        evalSpec: 'greeting/greeter.yaml',
        status: 'fail',
        timestamp: new Date('2025-02-02T00:00:00Z'),
        projectPath: '/p/a',
        totalCost: 0.002,
        totalDuration: 20,
        totalTokens: { input: 200, output: 60 },
        // The failing case. The per-spec view derives its verdict from cases,
        // so a 'fail' run needs a failing case to be self-consistent.
        testCases: [
          {
            id: 'greet-2-tc-1',
            caseId: 'case-hello',
            status: 'fail',
            output: 'expected greeting',
            duration: 1,
            tokens: { input: 1, output: 1 },
            cost: 0,
            assertions: [],
            trace: [],
          },
        ],
      },
      {
        runId: 'greet-3',
        suite: 'greeting',
        evalSpec: 'greeting/greeter.yaml',
        status: 'pass',
        timestamp: new Date('2025-02-03T00:00:00Z'),
        projectPath: '/p/a',
        totalCost: 0.003,
        totalDuration: 30,
        totalTokens: { input: 300, output: 70 },
      },
      // A different spec in the same batch. History is per spec, so this must
      // never show up in `greeting`'s history.
      {
        runId: 'farewell-1',
        suite: 'farewell',
        evalSpec: 'farewell/farweller.yaml',
        status: 'fail',
        timestamp: new Date('2025-02-02T12:00:00Z'),
        projectPath: '/p/a',
        jobId: 'job-1',
      },
    ];
    // Same batch id as the greeting runs, to prove the scope is the spec name
    // and not the batch.
    for (const row of rows) insertRun(db, makeRun({ jobId: 'job-1', ...row }));
  });

  afterEach(() => {
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  const q = (spec: string, extra: Record<string, unknown> = {}) =>
    querySpecHistory(db, parseRunsHistorySearchParams(spec, new URLSearchParams()), extra);

  it('returns only the runs that included the given spec', () => {
    const history = q('greeting');
    expect(history.total).toBe(3);
    expect(history.spec).toBe('greeting');
    expect(history.entries.map((e) => e.runId).sort()).toEqual(['greet-1', 'greet-2', 'greet-3']);

    // The batch-mate spec is excluded even though it shares job_id=job-1.
    expect(history.entries.map((e) => e.runId)).not.toContain('farewell-1');

    // And asking for it returns only its own run.
    const other = q('farewell');
    expect(other.entries.map((e) => e.runId)).toEqual(['farewell-1']);
  });

  it('orders newest-first by default and honours the shared sort allow-list', () => {
    expect(q('greeting').entries.map((e) => e.runId)).toEqual(['greet-3', 'greet-2', 'greet-1']);

    const cheapest = querySpecHistory(
      db,
      parseRunsHistorySearchParams('greeting', new URLSearchParams('sort=cost&dir=asc')),
      {},
    );
    const dearest = querySpecHistory(
      db,
      parseRunsHistorySearchParams('greeting', new URLSearchParams('sort=cost&dir=desc')),
      {},
    );
    expect(cheapest.entries[0]?.runId).toBe('greet-1');
    expect(dearest.entries[0]?.runId).toBe('greet-3');

    const slowest = querySpecHistory(
      db,
      parseRunsHistorySearchParams('greeting', new URLSearchParams('sort=duration&dir=desc')),
      {},
    );
    expect(slowest.entries[0]?.runId).toBe('greet-3');

    // An unknown sort key falls back to the default (timestamp desc) rather
    // than being interpolated into SQL.
    const injected = querySpecHistory(
      db,
      parseRunsHistorySearchParams(
        'greeting',
        new URLSearchParams('sort=cost;DROP TABLE runs&dir=asc;DROP TABLE runs'),
      ),
      {},
    );
    expect(injected.total).toBe(3);
    expect(injected.entries.map((e) => e.runId)).toEqual(['greet-3', 'greet-2', 'greet-1']);
  });

  it('yields an empty list for an unknown spec — not an error and not everything', () => {
    const unknown = q('does-not-exist');
    expect(unknown.entries).toEqual([]);
    expect(unknown.total).toBe(0);
    expect(unknown.summary.pass).toBe(0);
    expect(unknown.summary.fail).toBe(0);
    expect(unknown.summary.unknown).toBe(0);
  });

  // #55: a run that included the spec but recorded no case results must not be
  // rendered as a pass. Absence of evidence is not evidence of a pass.
  it('reports a run with no recorded case results as unknown, not as pass', () => {
    insertRun(
      db,
      makeRun({
        runId: 'greet-unknown',
        suite: 'greeting',
        evalSpec: 'greeting/greeter.yaml',
        status: 'pass',
        timestamp: new Date('2025-02-04T00:00:00Z'),
        projectPath: '/p/a',
        testCases: [],
      }),
    );

    const history = q('greeting');
    const entry = history.entries.find((e) => e.runId === 'greet-unknown');
    expect(entry).toBeDefined();
    expect(entry?.outcome).toBe('unknown');
    expect(entry?.caseCount).toBe(0);
    // The run row itself said "pass"; the per-spec view must not inherit that
    // verdict when there is no case evidence behind it.
    expect(entry?.outcome).not.toBe('pass');
    expect(history.summary.pass).toBe(2);
    expect(history.summary.unknown).toBe(1);
  });

  it('summarises the pass/fail/unknown split for flakiness', () => {
    const history = q('greeting');
    expect(history.summary.total).toBe(3);
    expect(history.summary.pass).toBe(2);
    expect(history.summary.fail).toBe(1);
    expect(history.summary.unknown).toBe(0);
    // 2 of 3 passes — visible at a glance without reading every row.
    expect(history.summary.passRate).toBeCloseTo(2 / 3, 5);
  });

  it('reports per-run case outcomes and totals', () => {
    const entry = q('greeting').entries.find((e) => e.runId === 'greet-2');
    expect(entry?.status).toBe('fail');
    expect(entry?.outcome).toBe('fail');
    expect(entry?.caseCount).toBe(1);
    expect(entry?.casesPassed).toBe(0);
    expect(entry?.totalCost).toBeCloseTo(0.002, 6);
    expect(entry?.totalDuration).toBe(20);
    expect(entry?.totalTokens).toBe(260);
    expect(entry?.gitBranch).toBe('main');
    expect(entry?.timestamp).toBeTruthy();
  });

  it('excludes archived runs unless archived=1', () => {
    expect(archiveRun(db, 'greet-1')).toBe(true);
    expect(q('greeting').entries.map((e) => e.runId)).not.toContain('greet-1');

    const archived = querySpecHistory(
      db,
      parseRunsHistorySearchParams('greeting', new URLSearchParams('archived=1')),
      {},
    );
    expect(archived.entries.map((e) => e.runId)).toEqual(['greet-1']);
  });

  it('scopes to project/branch and paginates stably', () => {
    insertRun(
      db,
      makeRun({
        runId: 'greet-other-branch',
        suite: 'greeting',
        evalSpec: 'greeting/greeter.yaml',
        timestamp: new Date('2025-02-05T00:00:00Z'),
        projectPath: '/p/a',
        git: { branch: 'feature-x', commit: 'def456', dirty: false },
      }),
    );
    const onBranch = querySpecHistory(
      db,
      parseRunsHistorySearchParams('greeting', new URLSearchParams('branch=feature-x')),
      {},
    );
    expect(onBranch.entries.map((e) => e.runId)).toEqual(['greet-other-branch']);

    const page1 = querySpecHistory(
      db,
      parseRunsHistorySearchParams('greeting', new URLSearchParams('limit=2&page=1&sort=cost&dir=asc')),
      {},
    );
    const page2 = querySpecHistory(
      db,
      parseRunsHistorySearchParams('greeting', new URLSearchParams('limit=2&page=2&sort=cost&dir=asc')),
      {},
    );
    const seen = [...page1.entries, ...page2.entries].map((e) => e.runId);
    expect(seen).toHaveLength(page1.total);
    expect(new Set(seen).size).toBe(page1.total);
  });
});