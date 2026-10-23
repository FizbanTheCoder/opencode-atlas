import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';
import type { RunResult } from '../../src/types.js';
import { initDatabase } from '../../src/storage/database.js';
import { insertRun } from '../../src/storage/runs.js';
import { bulkArchiveRuns, bulkDeleteRuns } from '../../src/dashboard/lib/run-lifecycle.js';

function makeRun(overrides: Partial<RunResult> = {}): RunResult {
  const runId = overrides.runId ?? 'run-1';
  return {
    runId,
    evalSpec: 'twu-caveman',
    agent: 'test-wizard',
    timestamp: new Date('2025-01-15T10:00:00Z'),
    git: null,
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

const ALL_IDS = ['run-a', 'run-b', 'run-c', 'run-d'];

describe('bulk archive / delete', () => {
  let tmpDir: string;
  let db: Database.Database;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `agent-eval-runs-bulk-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    mkdirSync(tmpDir, { recursive: true });
    db = initDatabase(join(tmpDir, 'test.db'));
    for (const id of ALL_IDS) insertRun(db, makeRun({ runId: id }));
  });

  afterEach(() => {
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  /** Run ids still present, so "which rows survived" is asserted directly. */
  const remainingIds = (): string[] =>
    (db.prepare('SELECT run_id FROM runs ORDER BY run_id').all() as { run_id: string }[]).map(
      (r) => r.run_id,
    );

  const countRuns = (): number =>
    (db.prepare('SELECT COUNT(*) AS n FROM runs').get() as { n: number }).n;

  const archivedIds = (): string[] =>
    (
      db
        .prepare('SELECT run_id FROM runs WHERE archived_at IS NOT NULL ORDER BY run_id')
        .all() as { run_id: string }[]
    ).map((r) => r.run_id);

  describe('bulk archive', () => {
    it('archives exactly the ids given and leaves the others alone', () => {
      const result = bulkArchiveRuns(db, ['run-a', 'run-c']);

      expect(result.affected).toEqual(['run-a', 'run-c']);
      expect(result.missing).toEqual([]);
      // Row count must not move: archiving is a soft hide, never a removal.
      expect(countRuns()).toBe(4);
      expect(archivedIds()).toEqual(['run-a', 'run-c']);
      // The untouched rows are still active.
      const active = (
        db
          .prepare('SELECT run_id FROM runs WHERE archived_at IS NULL ORDER BY run_id')
          .all() as { run_id: string }[]
      ).map((r) => r.run_id);
      expect(active).toEqual(['run-b', 'run-d']);
    });

    it('an empty runIds array changes nothing and never becomes a wildcard', () => {
      const before = countRuns();
      const result = bulkArchiveRuns(db, []);

      expect(result.affected).toEqual([]);
      expect(result.missing).toEqual([]);
      expect(countRuns()).toBe(before);
      expect(countRuns()).toBe(4);
      // Nothing got archived — an empty IN () must not degrade to "archive all".
      expect(archivedIds()).toEqual([]);
    });

    it('reports ids that do not exist without touching the real ones', () => {
      const result = bulkArchiveRuns(db, ['run-a', 'ghost']);

      expect(result.affected).toEqual(['run-a']);
      expect(result.missing).toEqual(['ghost']);
      expect(countRuns()).toBe(4);
      expect(archivedIds()).toEqual(['run-a']);
    });
  });

  describe('bulk delete', () => {
    it('removes exactly the ids given and leaves the others alone', () => {
      const result = bulkDeleteRuns(db, ['run-b', 'run-d']);

      expect(result.affected).toEqual(['run-b', 'run-d']);
      expect(result.missing).toEqual([]);
      expect(countRuns()).toBe(2);
      expect(remainingIds()).toEqual(['run-a', 'run-c']);
    });

    it('an empty runIds array removes nothing', () => {
      const before = countRuns();
      const result = bulkDeleteRuns(db, []);

      expect(result.affected).toEqual([]);
      expect(result.missing).toEqual([]);
      // The whole-table-wipe guard: an empty list must leave all 4 rows intact.
      expect(countRuns()).toBe(before);
      expect(countRuns()).toBe(4);
      expect(remainingIds()).toEqual(ALL_IDS);
    });

    it('cascades test cases for deleted runs and spares the survivors', () => {
      bulkDeleteRuns(db, ['run-a']);

      expect(countRuns()).toBe(3);
      const orphans = (
        db.prepare('SELECT COUNT(*) AS n FROM test_cases WHERE run_id = ?').get('run-a') as { n: number }
      ).n;
      expect(orphans).toBe(0);
      expect(
        (db.prepare('SELECT COUNT(*) AS n FROM test_cases WHERE run_id = ?').get('run-b') as { n: number }).n,
      ).toBe(1);
    });
  });
});