import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type BetterSqlite3 from 'better-sqlite3';
import { initDatabase } from '../../src/storage/database.js';
import {
  insertRun,
  getRun,
  reviewTestCase,
  recomputeRunStatus,
  computeRunStatus,
} from '../../src/storage/runs.js';
import type { RunResult, TestCaseResult } from '../../src/types.js';

function tc(overrides: Partial<TestCaseResult> = {}): TestCaseResult {
  return {
    id: overrides.id ?? crypto.randomUUID(),
    caseId: overrides.caseId ?? 'tc',
    status: overrides.status ?? 'pass',
    prompt: overrides.prompt,
    output: overrides.output ?? 'out',
    duration: 10,
    tokens: { input: 1, output: 1 },
    cost: 0,
    assertions: [],
    trace: [],
  };
}

function makeRun(testCases: TestCaseResult[], status: RunResult['status']): RunResult {
  return {
    runId: crypto.randomUUID(),
    evalSpec: 'spec',
    agent: 'agentA',
    timestamp: new Date(),
    git: null,
    totalTokens: { input: 1, output: 1 },
    totalCost: 0,
    totalDuration: 10,
    status,
    testCases,
  };
}

describe('computeRunStatus', () => {
  it('is error if any errored', () => {
    expect(computeRunStatus(['pass', 'error', 'fail'])).toBe('error');
  });
  it('is pass only if all passed', () => {
    expect(computeRunStatus(['pass', 'pass'])).toBe('pass');
  });
  it('is fail otherwise', () => {
    expect(computeRunStatus(['pass', 'fail'])).toBe('fail');
    expect(computeRunStatus(['timeout', 'pass'])).toBe('error');
  });
});

describe('manual review overrides', () => {
  let tmp: string;
  let db: BetterSqlite3.Database;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'review-'));
    db = initDatabase(join(tmp, 'test.db'));
  });
  afterEach(() => {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  it('persists the prompt for input preview', () => {
    const run = makeRun([tc({ prompt: 'Say hello' })], 'pass');
    insertRun(db, run);
    expect(getRun(db, run.runId)?.testCases[0]?.prompt).toBe('Say hello');
  });

  it('overriding a failing test to pass flips the run to pass, keeping the auto status', () => {
    const failing = tc({ status: 'fail' });
    const run = makeRun([tc({ status: 'pass' }), failing], 'fail');
    insertRun(db, run);

    const { runStatus } = reviewTestCase(db, failing.id, 'pass', 'looks correct on review');
    expect(runStatus).toBe('pass');

    const loaded = getRun(db, run.runId);
    expect(loaded?.status).toBe('pass'); // effective run status persisted
    const reviewed = loaded?.testCases.find((t) => t.id === failing.id);
    expect(reviewed?.status).toBe('fail'); // original automated status preserved
    expect(reviewed?.manualStatus).toBe('pass');
    expect(reviewed?.manualNote).toBe('looks correct on review');
    expect(reviewed?.reviewedAt).toBeTruthy();
  });

  it('overriding a passing test to fail flips the run to fail', () => {
    const passing = tc({ status: 'pass' });
    const run = makeRun([passing, tc({ status: 'pass' })], 'pass');
    insertRun(db, run);

    const { runStatus } = reviewTestCase(db, passing.id, 'fail');
    expect(runStatus).toBe('fail');
    expect(getRun(db, run.runId)?.status).toBe('fail');
  });

  it('clearing an override restores the automated verdict', () => {
    const failing = tc({ status: 'fail' });
    const run = makeRun([failing], 'fail');
    insertRun(db, run);

    reviewTestCase(db, failing.id, 'pass');
    expect(recomputeRunStatus(db, run.runId)).toBe('pass');

    reviewTestCase(db, failing.id, null);
    expect(recomputeRunStatus(db, run.runId)).toBe('fail');
    const reviewed = getRun(db, run.runId)?.testCases[0];
    expect(reviewed?.manualStatus).toBeNull();
    expect(reviewed?.reviewedAt).toBeNull();
  });

  it('throws for an unknown test case id', () => {
    expect(() => reviewTestCase(db, 'nope', 'pass')).toThrow(/Test case not found/);
  });

  it('rewrites meta.casesPassed at case granularity after an override', () => {
    const failing = tc({ caseId: 'only', status: 'fail' });
    const run = makeRun([failing], 'fail');
    run.meta = { passThreshold: 1, caseCount: 1, casesPassed: 0 };
    insertRun(db, run);

    reviewTestCase(db, failing.id, 'pass');
    const row = db.prepare('SELECT meta FROM runs WHERE run_id = ?').get(run.runId) as { meta: string };
    const meta = JSON.parse(row.meta) as { casesPassed: number; caseCount: number };
    expect(meta.casesPassed).toBe(1);
    expect(meta.caseCount).toBe(1);
  });

  it('migrates a legacy test_cases table missing the review columns', () => {
    db.exec('DROP TABLE assertions');
    db.exec('DROP TABLE test_cases');
    db.exec(`CREATE TABLE test_cases (
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL, case_id TEXT NOT NULL,
      status TEXT NOT NULL, output TEXT, duration REAL,
      input_tokens INTEGER, output_tokens INTEGER, cost REAL, trace TEXT)`);
    db.close();

    db = initDatabase(join(tmp, 'test.db'));
    const cols = (db.prepare('PRAGMA table_info(test_cases)').all() as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(['prompt', 'manual_status', 'manual_note', 'reviewed_at']));
  });
});
