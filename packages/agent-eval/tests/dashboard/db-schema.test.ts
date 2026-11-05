import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { ensureDashboardSchema } from '../../src/dashboard/lib/db.js';
import { migrateEvalSchema, initDatabase } from '../../src/storage/database.js';

/** The pre-#50 `runs` table: no job_id, no archive columns. */
const LEGACY_RUNS_DDL = `CREATE TABLE runs (
  run_id TEXT PRIMARY KEY, eval_spec TEXT NOT NULL, agent TEXT NOT NULL,
  timestamp TEXT NOT NULL, git_branch TEXT, git_commit TEXT, git_dirty INTEGER,
  project TEXT, project_path TEXT,
  total_input_tokens INTEGER, total_output_tokens INTEGER, total_cost REAL,
  total_duration REAL, status TEXT NOT NULL, meta TEXT)`;

function runColumnNames(db: Database.Database): string[] {
  return (db.prepare('PRAGMA table_info(runs)').all() as { name: string }[]).map((c) => c.name);
}

function indexNames(db: Database.Database): string[] {
  return (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index'`).all() as { name: string }[]).map(
    (i) => i.name,
  );
}

describe('ensureDashboardSchema', () => {
  let tmpDir: string;
  let db: Database.Database | undefined;

  beforeEach(() => {
    // mkdtemp: unique even when the suite runs in parallel with other files in the same millisecond.
    tmpDir = mkdtempSync(join(tmpdir(), 'agent-eval-dash-db-'));
  });

  afterEach(() => {
    // Always release the SQLite handle before removing the directory — on Windows an open handle makes rmSync fail
    // with EBUSY/EPERM (seen as a flaky failure under load, 2026-10-01); retries cover the short window after close().
    db?.close();
    db = undefined;
    rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('adds runner (and other) columns to a legacy runs table', () => {
    const dbPath = join(tmpDir, 'legacy.db');
    db = new Database(dbPath);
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
  });
});

/**
 * #50 phase 1: `runs.job_id` groups the run rows of a single invocation into
 * one batch. `migrateEvalSchema` is shared by the CLI and the dashboard, and
 * the dashboard routinely opens DBs the CLI has never touched, so idempotency
 * is the property that actually matters.
 */
describe('migrateEvalSchema: job_id', () => {
  let tmpDir: string;
  let db: Database.Database | undefined;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'agent-eval-jobid-'));
  });

  afterEach(() => {
    db?.close();
    db = undefined;
    rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  /** A DB whose `runs` table predates batching. */
  function legacyDb(): Database.Database {
    const handle = new Database(join(tmpDir, 'legacy.db'));
    handle.exec(LEGACY_RUNS_DDL);
    handle.exec(`CREATE TABLE test_cases (
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL, case_id TEXT NOT NULL,
      status TEXT NOT NULL, output TEXT, duration REAL, input_tokens INTEGER,
      output_tokens INTEGER, cost REAL, trace TEXT)`);
    return handle;
  }

  function insertLegacyRun(handle: Database.Database, runId: string): void {
    handle
      .prepare(
        `INSERT INTO runs (run_id, eval_spec, agent, timestamp, status)
         VALUES (?, 'old-spec', 'old-agent', '2024-01-01T00:00:00.000Z', 'pass')`,
      )
      .run(runId);
  }

  it('adds job_id to a runs table that does not have it', () => {
    db = legacyDb();
    expect(runColumnNames(db)).not.toContain('job_id');

    migrateEvalSchema(db);

    expect(runColumnNames(db)).toContain('job_id');
    expect(indexNames(db)).toContain('idx_runs_job_id');
  });

  it('is safe to run twice — the second pass changes nothing', () => {
    db = legacyDb();
    insertLegacyRun(db, 'legacy-run');

    migrateEvalSchema(db);
    const afterFirst = runColumnNames(db);
    const indexesAfterFirst = indexNames(db);
    const insertStmt = db.prepare(
      `INSERT INTO runs (run_id, eval_spec, agent, timestamp, status, job_id)
       VALUES ('post-first', 's', 'a', '2024-01-01T00:00:00.000Z', 'pass', 'job-1')`,
    );

    // The double-run case: idempotent, no "duplicate column name" error, and a
    // write that works after the first pass still works after the second.
    expect(() => migrateEvalSchema(db!)).not.toThrow();
    insertStmt.run();

    expect(runColumnNames(db)).toEqual(afterFirst);
    expect(indexNames(db).filter((n) => n === 'idx_runs_job_id')).toHaveLength(1);
    expect(indexNames(db).sort()).toEqual(indexesAfterFirst.sort());
    expect(
      (db.prepare('SELECT job_id FROM runs WHERE run_id = ?').get('post-first') as { job_id: string }).job_id,
    ).toBe('job-1');
  });

  it('leaves pre-existing rows with job_id NULL and does NOT backfill', () => {
    db = legacyDb();
    insertLegacyRun(db, 'legacy-1');
    insertLegacyRun(db, 'legacy-2');

    migrateEvalSchema(db);

    // NULL means "predates batching" — the rendering task depends on it, so
    // inventing a batch id for runs that were never batched would be a lie.
    const rows = db
      .prepare('SELECT run_id, job_id FROM runs ORDER BY run_id')
      .all() as { run_id: string; job_id: string | null }[];
    expect(rows.map((r) => r.job_id)).toEqual([null, null]);
    const nonNull = db.prepare('SELECT COUNT(*) AS n FROM runs WHERE job_id IS NOT NULL').get() as { n: number };
    expect(nonNull.n).toBe(0);
  });

  it('creates job_id on a fresh database too', () => {
    db = initDatabase(join(tmpDir, 'fresh.db'));

    expect(runColumnNames(db)).toContain('job_id');
    expect(indexNames(db)).toContain('idx_runs_job_id');
  });

  it('initDatabase is idempotent too (CLI path, called on every open)', () => {
    const path = join(tmpDir, 'twice.db');
    db = initDatabase(path);
    const second = initDatabase(path);
    // The second handle has to be closed: on Windows the file stays locked until then, and the
    // cleanup in afterEach fails with EBUSY/EPERM.
    second.close();
    expect(runColumnNames(db)).toContain('job_id');
  });
});
