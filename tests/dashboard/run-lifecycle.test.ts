import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';
import type { RunResult } from '../../src/types.js';
import { initDatabase } from '../../src/storage/database.js';
import { insertRun } from '../../src/storage/runs.js';
import { archiveRun, deleteRun, restoreRun } from '../../src/dashboard/lib/run-lifecycle.js';

function makeRun(runId: string): RunResult {
  return {
    runId,
    evalSpec: 's',
    agent: 'a',
    timestamp: new Date('2025-01-01T00:00:00Z'),
    git: null,
    totalTokens: { input: 1, output: 1 },
    totalCost: 0,
    totalDuration: 1,
    status: 'pass',
    testCases: [
      {
        id: `${runId}-tc`,
        caseId: 'c1',
        status: 'pass',
        output: 'ok',
        duration: 1,
        tokens: { input: 1, output: 1 },
        cost: 0,
        assertions: [],
        trace: [],
      },
    ],
  };
}

describe('dashboard run-lifecycle', () => {
  let tmpDir: string;
  let db: Database.Database;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `agent-eval-lifecycle-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
    db = initDatabase(join(tmpDir, 'test.db'));
    insertRun(db, makeRun('r1'));
  });

  afterEach(() => {
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('archives and restores', () => {
    expect(archiveRun(db, 'r1')).toBe(true);
    const hidden = db.prepare('SELECT archived_at FROM runs WHERE run_id = ?').get('r1') as { archived_at: string };
    expect(hidden.archived_at).toBeTruthy();
    expect(restoreRun(db, 'r1')).toBe(true);
    const live = db.prepare('SELECT archived_at FROM runs WHERE run_id = ?').get('r1') as { archived_at: string | null };
    expect(live.archived_at).toBeNull();
  });

  it('deletes a missing run as false and an existing run as true', () => {
    expect(deleteRun(db, 'nope')).toBe(false);
    expect(deleteRun(db, 'r1')).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM runs').get() as { n: number }).toEqual({ n: 0 });
  });
});
