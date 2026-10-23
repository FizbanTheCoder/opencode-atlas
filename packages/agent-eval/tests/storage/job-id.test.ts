import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';
import type { RunResult } from '../../src/types.js';
import { initDatabase } from '../../src/storage/database.js';
import { insertRun, getRun, listRuns, listRunIdsByJobIds } from '../../src/storage/runs.js';

/** Minimal valid run; `testCases` is fixed at one so the fixture stays small. */
function makeRun(overrides: Partial<RunResult> = {}): RunResult {
  const runId = overrides.runId ?? 'run-1';
  return {
    runId,
    evalSpec: 'spec',
    agent: 'test-wizard',
    timestamp: new Date('2025-01-15T10:00:00Z'),
    git: null,
    totalTokens: { input: 1, output: 1 },
    totalCost: 0,
    totalDuration: 1,
    status: 'pass',
    testCases: [
      {
        id: `${runId}-tc-1`,
        caseId: 'case-1',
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

describe('runs.job_id stamping (#50)', () => {
  let tmpDir: string;
  let db: Database.Database;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `agent-eval-job-id-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    mkdirSync(tmpDir, { recursive: true });
    db = initDatabase(join(tmpDir, 'test.db'));
  });

  afterEach(() => {
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  const jobIdOf = (runId: string): string | null =>
    (db.prepare('SELECT job_id FROM runs WHERE run_id = ?').get(runId) as { job_id: string | null })
      .job_id;

  it('writes the job id onto the run row', () => {
    insertRun(db, makeRun({ runId: 'run-a', jobId: 'job-1' }));

    expect(jobIdOf('run-a')).toBe('job-1');
    expect(getRun(db, 'run-a')?.jobId).toBe('job-1');
  });

  it('every run of one invocation shares one job id (20 specs = 1 run)', () => {
    // One Run-tab click over 20 specs writes 20 rows; they are one run.
    for (let i = 0; i < 20; i++) {
      insertRun(db, makeRun({ runId: `run-${i}`, jobId: 'job-1' }));
    }

    const ids = (
      db.prepare('SELECT DISTINCT job_id FROM runs').all() as { job_id: string }[]
    ).map((r) => r.job_id);
    expect(ids).toEqual(['job-1']);
    expect(listRunIdsByJobIds(db, ['job-1'])).toHaveLength(20);
    expect((db.prepare('SELECT COUNT(*) AS n FROM runs').get() as { n: number }).n).toBe(20);
  });

  it('separate invocations get separate job ids', () => {
    insertRun(db, makeRun({ runId: 'run-a', jobId: 'job-1' }));
    insertRun(db, makeRun({ runId: 'run-b', jobId: 'job-2' }));

    expect(listRunIdsByJobIds(db, ['job-1'])).toEqual(['run-a']);
    expect(listRunIdsByJobIds(db, ['job-2'])).toEqual(['run-b']);
  });

  it('omits job_id (NULL) when the run carries none — never backfills one', () => {
    insertRun(db, makeRun({ runId: 'legacy-style' }));

    expect(jobIdOf('legacy-style')).toBeNull();
    expect(getRun(db, 'legacy-style')?.jobId).toBeUndefined();
    expect(listRunIdsByJobIds(db, ['legacy-style'])).toEqual([]);
  });

  it('a batch of one behaves identically to a batch of many', () => {
    insertRun(db, makeRun({ runId: 'solo', jobId: 'job-1' }));

    expect(listRunIdsByJobIds(db, ['job-1'])).toEqual(['solo']);
  });

  it('listRuns exposes job_id so the rendering task can group on it', () => {
    insertRun(db, makeRun({ runId: 'run-a', jobId: 'job-1' }));
    insertRun(db, makeRun({ runId: 'run-b', jobId: 'job-1' }));
    insertRun(db, makeRun({ runId: 'old' }));

    const rows = listRuns(db);
    expect(rows.find((r) => r.run_id === 'run-a')?.job_id).toBe('job-1');
    expect(rows.find((r) => r.run_id === 'old')?.job_id).toBeNull();
  });

  describe('listRunIdsByJobIds', () => {
    it('returns [] for an empty list — never a wildcard over every run', () => {
      for (let i = 0; i < 3; i++) insertRun(db, makeRun({ runId: `run-${i}`, jobId: 'job-1' }));

      expect(listRunIdsByJobIds(db, [])).toEqual([]);
      expect(listRunIdsByJobIds(db, ['no-such-job'])).toEqual([]);
      // The table still holds all three rows — nothing was swept up.
      expect((db.prepare('SELECT COUNT(*) AS n FROM runs').get() as { n: number }).n).toBe(3);
    });

    it('accepts several job ids at once', () => {
      insertRun(db, makeRun({ runId: 'a', jobId: 'j1' }));
      insertRun(db, makeRun({ runId: 'b', jobId: 'j2' }));
      insertRun(db, makeRun({ runId: 'c', jobId: 'j3' }));

      expect(listRunIdsByJobIds(db, ['j1', 'j3']).sort()).toEqual(['a', 'c']);
    });

    it('ignores blank ids instead of matching rows with an empty job_id', () => {
      insertRun(db, makeRun({ runId: 'nulled' }));

      expect(listRunIdsByJobIds(db, ['', '   '])).toEqual([]);
    });
  });
});