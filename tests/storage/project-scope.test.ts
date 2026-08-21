import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type BetterSqlite3 from 'better-sqlite3';
import { initDatabase } from '../../src/storage/database.js';
import { insertRun, getRun, listRuns } from '../../src/storage/runs.js';
import type { RunResult } from '../../src/types.js';

function makeRun(overrides: Partial<RunResult> & { branch?: string } = {}): RunResult {
  const { branch, ...rest } = overrides;
  return {
    runId: rest.runId ?? crypto.randomUUID(),
    evalSpec: 'spec',
    agent: rest.agent ?? 'agentA',
    timestamp: new Date(),
    project: rest.project,
    projectPath: rest.projectPath,
    runner: rest.runner,
    git: branch ? { branch, commit: 'a'.repeat(40), dirty: false } : (rest.git ?? null),
    totalTokens: { input: 1, output: 1 },
    totalCost: 0,
    totalDuration: 100,
    status: rest.status ?? 'pass',
    testCases: [],
  };
}

describe('project-scoped storage', () => {
  let tmp: string;
  let dbPath: string;
  let db: BetterSqlite3.Database;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'proj-scope-'));
    dbPath = join(tmp, 'test.db');
    db = initDatabase(dbPath);
  });

  afterEach(() => {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  it('persists project and project_path and hydrates them back', () => {
    const run = makeRun({ project: 'Project A', projectPath: '/abs/project-a' });
    insertRun(db, run);
    const loaded = getRun(db, run.runId);
    expect(loaded?.project).toBe('Project A');
    expect(loaded?.projectPath).toBe('/abs/project-a');
  });

  it('treats a run with no project as unassigned (undefined fields)', () => {
    const run = makeRun();
    insertRun(db, run);
    const loaded = getRun(db, run.runId);
    expect(loaded?.project).toBeUndefined();
    expect(loaded?.projectPath).toBeUndefined();
  });

  it('filters runs by project path', () => {
    insertRun(db, makeRun({ project: 'A', projectPath: '/p/a' }));
    insertRun(db, makeRun({ project: 'A', projectPath: '/p/a' }));
    insertRun(db, makeRun({ project: 'B', projectPath: '/p/b' }));
    insertRun(db, makeRun()); // unassigned

    expect(listRuns(db, { project: '/p/a' })).toHaveLength(2);
    expect(listRuns(db, { project: '/p/b' })).toHaveLength(1);
    expect(listRuns(db)).toHaveLength(4);
  });

  it('filters runs by git branch and combines with project scope', () => {
    insertRun(db, makeRun({ project: 'A', projectPath: '/p/a', branch: 'main' }));
    insertRun(db, makeRun({ project: 'A', projectPath: '/p/a', branch: 'feature-x' }));
    insertRun(db, makeRun({ project: 'B', projectPath: '/p/b', branch: 'feature-x' }));
    insertRun(db, makeRun()); // no branch, no project

    expect(listRuns(db, { branch: 'feature-x' })).toHaveLength(2);
    expect(listRuns(db, { branch: 'main' })).toHaveLength(1);
    expect(listRuns(db, { project: '/p/a', branch: 'feature-x' })).toHaveLength(1);
    expect(listRuns(db, { branch: 'none' })).toHaveLength(1);
  });

  it('exposes git_branch on flat run rows', () => {
    insertRun(db, makeRun({ branch: 'release-1' }));
    const [row] = listRuns(db);
    expect(row?.git_branch).toBe('release-1');
  });

  it('filters unassigned runs with the "unassigned" sentinel', () => {
    insertRun(db, makeRun({ project: 'A', projectPath: '/p/a' }));
    insertRun(db, makeRun());
    insertRun(db, makeRun());

    const unassigned = listRuns(db, { project: 'unassigned' });
    expect(unassigned).toHaveLength(2);
    expect(unassigned.every((r) => r.project_path === null)).toBe(true);
  });

  it('migrates a pre-existing runs table that lacks the project columns', () => {
    // Simulate an old DB: drop the new columns by recreating the table without them.
    db.exec('DROP TABLE runs');
    db.exec(`CREATE TABLE runs (
      run_id TEXT PRIMARY KEY, eval_spec TEXT NOT NULL, agent TEXT NOT NULL,
      timestamp TEXT NOT NULL, git_branch TEXT, git_commit TEXT, git_dirty INTEGER,
      total_input_tokens INTEGER, total_output_tokens INTEGER, total_cost REAL,
      total_duration REAL, status TEXT NOT NULL, meta TEXT)`);
    db.close();

    // Re-open through initDatabase, which should add the missing columns.
    db = initDatabase(dbPath);
    const cols = (db.prepare('PRAGMA table_info(runs)').all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain('project');
    expect(cols).toContain('project_path');
    expect(cols).toContain('runner');

    // And inserts with project attribution now work.
    const run = makeRun({ project: 'A', projectPath: '/p/a' });
    insertRun(db, run);
    expect(getRun(db, run.runId)?.projectPath).toBe('/p/a');
  });

  it('migrates a pre-existing runs table that lacks the runner column', () => {
    db.exec('DROP TABLE runs');
    db.exec(`CREATE TABLE runs (
      run_id TEXT PRIMARY KEY, eval_spec TEXT NOT NULL, agent TEXT NOT NULL,
      timestamp TEXT NOT NULL, git_branch TEXT, git_commit TEXT, git_dirty INTEGER,
      project TEXT, project_path TEXT,
      total_input_tokens INTEGER, total_output_tokens INTEGER, total_cost REAL,
      total_duration REAL, status TEXT NOT NULL, meta TEXT)`);
    db.close();

    db = initDatabase(dbPath);
    const cols = (db.prepare('PRAGMA table_info(runs)').all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain('runner');

    const run = makeRun({ runner: 'copilot', project: 'A', projectPath: '/p/a' });
    insertRun(db, run);
    expect(getRun(db, run.runId)?.runner).toBe('copilot');
    expect(listRuns(db, { agent: run.agent })[0]?.runner).toBe('copilot');
  });
});
