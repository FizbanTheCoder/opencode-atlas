import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { ensureDashboardSchema } from '../../src/dashboard/lib/db.js';

describe('ensureDashboardSchema', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `agent-eval-dash-db-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('adds runner (and other) columns to a legacy runs table', () => {
    const dbPath = join(tmpDir, 'legacy.db');
    const db = new Database(dbPath);
    db.exec(`CREATE TABLE runs (
      run_id TEXT PRIMARY KEY, eval_spec TEXT NOT NULL, agent TEXT NOT NULL,
      timestamp TEXT NOT NULL, git_branch TEXT, git_commit TEXT, git_dirty INTEGER,
      project TEXT, project_path TEXT,
      total_input_tokens INTEGER, total_output_tokens INTEGER, total_cost REAL,
      total_duration REAL, status TEXT NOT NULL, meta TEXT)`);
    db.exec(`CREATE TABLE test_cases (
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL, case_id TEXT NOT NULL,
      status TEXT NOT NULL, output TEXT, duration REAL, input_tokens INTEGER,
      output_tokens INTEGER, cost REAL, trace TEXT)`);

    ensureDashboardSchema(db);

    const runCols = (db.prepare('PRAGMA table_info(runs)').all() as { name: string }[]).map((c) => c.name);
    expect(runCols).toContain('runner');
    expect(runCols).toContain('description');
    expect(runCols).toContain('suite');
    expect(runCols).toContain('used_agents');
    expect(runCols).toContain('used_models');
    expect(runCols).toContain('archived_at');

    const tcCols = (db.prepare('PRAGMA table_info(test_cases)').all() as { name: string }[]).map((c) => c.name);
    expect(tcCols).toContain('description');

    // Query shape used by GET /api/runs must succeed after migration.
    db.prepare(
      `SELECT run_id as id, agent, eval_spec, description, status, timestamp,
        project, project_path, runner,
        total_input_tokens, total_output_tokens, total_cost, total_duration,
        git_branch, git_commit FROM runs WHERE agent = ? LIMIT 1`,
    ).all('test-wizard');

    db.close();
  });
});
