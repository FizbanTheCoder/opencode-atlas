import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';
import type { RunResult } from '../../src/types.js';
import { initDatabase } from '../../src/storage/database.js';
import { insertRun } from '../../src/storage/runs.js';
import {
  bulkArchiveRuns,
  bulkDeleteRuns,
  expandRunSelection,
} from '../../src/dashboard/lib/run-lifecycle.js';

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

/**
 * #50 phase 1: the Runs table shows one row per batch, so a bulk action on that
 * one row must reach every run of the batch — and must report both numbers.
 */
describe('bulk actions over a batch (job_id)', () => {
  let tmpDir: string;
  let db: Database.Database;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `agent-eval-bulk-job-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    mkdirSync(tmpDir, { recursive: true });
    db = initDatabase(join(tmpDir, 'test.db'));
    // Job A: 20 runs (a 20-spec invocation). Job B: 1 run. Plus an unbatched
    // run that must be immune to every batch action below.
    for (let i = 0; i < 20; i++) insertRun(db, makeRun({ runId: `a-${i}`, jobId: 'job-a' }));
    insertRun(db, makeRun({ runId: 'b-0', jobId: 'job-b' }));
    insertRun(db, makeRun({ runId: 'legacy-0' }));
  });

  afterEach(() => {
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  const archivedIds = (): string[] =>
    (
      db
        .prepare('SELECT run_id FROM runs WHERE archived_at IS NOT NULL ORDER BY run_id')
        .all() as { run_id: string }[]
    ).map((r) => r.run_id);

  const remainingIds = (): string[] =>
    (db.prepare('SELECT run_id FROM runs ORDER BY run_id').all() as { run_id: string }[]).map(
      (r) => r.run_id,
    );

  describe('expandRunSelection', () => {
    it('expands one jobId into every run_id carrying it', () => {
      const expanded = expandRunSelection(db, { runIds: [], jobIds: ['job-a'] });

      expect(expanded).toHaveLength(20);
      expect(expanded).toContain('a-0');
      expect(expanded).toContain('a-19');
      expect(expanded).not.toContain('b-0');
      expect(expanded).not.toContain('legacy-0');
    });

    it('unions explicit run ids with batch expansion, without duplicates', () => {
      const expanded = expandRunSelection(db, { runIds: ['a-0', 'b-0'], jobIds: ['job-a'] });

      expect(new Set(expanded).size).toBe(expanded.length);
      // 20 from job-a + b-0; a-0 appears in both inputs and is listed once.
      expect(expanded).toHaveLength(21);
      expect(expanded).toContain('b-0');
    });

    it('an empty selection expands to nothing — never "every run"', () => {
      expect(expandRunSelection(db, { runIds: [], jobIds: [] })).toEqual([]);
    });

    it('an unknown jobId expands to nothing and does not fall back to a global query', () => {
      expect(expandRunSelection(db, { runIds: [], jobIds: ['ghost'] })).toEqual([]);
    });
  });

  describe('bulkArchiveRuns over a batch', () => {
    it('archives every run of the batch and reports asked-for vs touched', () => {
      const result = bulkArchiveRuns(db, { runIds: [], jobIds: ['job-a'] });

      // What the client asked for...
      expect(result.requestedRunIds).toEqual([]);
      expect(result.requestedJobIds).toEqual(['job-a']);
      // ...and what was actually touched. The gap is the whole point: one row in
      // the UI hid 20 runs, and the response has to say so.
      expect(result.expandedRunIds).toHaveLength(20);
      expect(result.affected).toHaveLength(20);
      expect(result.missing).toEqual([]);
      expect(archivedIds()).toHaveLength(20);
    });

    it('leaves other jobs and unbatched runs untouched', () => {
      bulkArchiveRuns(db, { runIds: [], jobIds: ['job-b'] });

      expect(archivedIds()).toEqual(['b-0']);
      expect((db.prepare('SELECT COUNT(*) AS n FROM runs').get() as { n: number }).n).toBe(22);
    });

    it('never sweeps in runs that predate batching', () => {
      bulkArchiveRuns(db, { runIds: [], jobIds: ['job-a'] });

      const legacy = db
        .prepare('SELECT archived_at FROM runs WHERE run_id = ?')
        .get('legacy-0') as { archived_at: string | null };
      expect(legacy.archived_at).toBeNull();
    });

    it('handles several job ids in one call', () => {
      const result = bulkArchiveRuns(db, { runIds: [], jobIds: ['job-a', 'job-b'] });

      expect(result.affected).toHaveLength(21);
      expect(archivedIds()).toHaveLength(21);
    });

    it('an empty selection archives nothing and is never a wildcard', () => {
      const result = bulkArchiveRuns(db, { runIds: [], jobIds: [] });

      expect(result.affected).toEqual([]);
      expect(result.expandedRunIds).toEqual([]);
      expect(archivedIds()).toEqual([]);
      expect((db.prepare('SELECT COUNT(*) AS n FROM runs').get() as { n: number }).n).toBe(22);
    });
  });

  describe('bulkDeleteRuns over a batch', () => {
    it('deletes every run of the batch and reports the expansion', () => {
      const result = bulkDeleteRuns(db, { runIds: [], jobIds: ['job-a'] });

      expect(result.requestedJobIds).toEqual(['job-a']);
      expect(result.affected).toHaveLength(20);
      expect(result.missing).toEqual([]);
      expect(remainingIds()).toEqual(['b-0', 'legacy-0']);
    });

    it('cascades test cases for the deleted batch rows', () => {
      bulkDeleteRuns(db, { runIds: [], jobIds: ['job-a'] });

      const orphans = db
        .prepare(
          `SELECT COUNT(*) AS n FROM test_cases WHERE run_id NOT IN (SELECT run_id FROM runs)`,
        )
        .get() as { n: number };
      expect(orphans.n).toBe(0);
      expect((db.prepare('SELECT COUNT(*) AS n FROM test_cases').get() as { n: number }).n).toBe(2);
    });

    it('an empty selection deletes nothing', () => {
      bulkDeleteRuns(db, { runIds: [], jobIds: [] });

      expect(remainingIds()).toHaveLength(22);
    });

    it('reports ids that do not exist without touching the real ones', () => {
      const result = bulkDeleteRuns(db, { runIds: ['ghost'], jobIds: ['job-b'] });

      expect(result.requestedRunIds).toEqual(['ghost']);
      expect(result.affected).toEqual(['b-0']);
      expect(result.missing).toEqual(['ghost']);
      expect(remainingIds()).toHaveLength(21);
    });
  });
});