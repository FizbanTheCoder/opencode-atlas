import Database from 'better-sqlite3';

/**
 * Initialize the SQLite database at `filepath`.
 * Creates the runs, test_cases, and assertions tables if they don't exist,
 * enables WAL mode and foreign keys, and creates indexes for common queries.
 *
 * @returns The open better-sqlite3 Database instance.
 */
export function initDatabase(filepath: string): Database.Database {
  const db = new Database(filepath);

  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS runs (
      run_id         TEXT PRIMARY KEY,
      eval_spec      TEXT NOT NULL,
      agent          TEXT NOT NULL,
      description    TEXT,
      timestamp      TEXT NOT NULL,
      git_branch     TEXT,
      git_commit     TEXT,
      git_dirty      INTEGER,
      project        TEXT,
      project_path   TEXT,
      runner         TEXT,
      total_input_tokens  INTEGER NOT NULL DEFAULT 0,
      total_output_tokens INTEGER NOT NULL DEFAULT 0,
      total_cost     REAL NOT NULL DEFAULT 0,
      total_duration REAL NOT NULL DEFAULT 0,
      status         TEXT NOT NULL CHECK(status IN ('pass','fail','error')),
      meta           TEXT,
      suite          TEXT,
      skill          TEXT,
      parent         TEXT,
      mode           TEXT,
      command        TEXT,
      used_agents    TEXT,
      used_skills    TEXT,
      used_commands  TEXT,
      used_models    TEXT,
      archived_at    TEXT,
      -- #50: one invocation = one batch. Runs written by the same invocation
      -- share a job_id; NULL means the run predates batching and is never backfilled.
      job_id         TEXT
    );

    CREATE TABLE IF NOT EXISTS test_cases (
      id             TEXT PRIMARY KEY,
      run_id         TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
      case_id        TEXT NOT NULL,
      description    TEXT,
      status         TEXT NOT NULL CHECK(status IN ('pass','fail','error','timeout')),
      prompt         TEXT,
      output         TEXT NOT NULL DEFAULT '',
      duration       REAL NOT NULL DEFAULT 0,
      input_tokens   INTEGER NOT NULL DEFAULT 0,
      output_tokens  INTEGER NOT NULL DEFAULT 0,
      cost           REAL NOT NULL DEFAULT 0,
      trace          TEXT,
      manual_status  TEXT CHECK(manual_status IN ('pass','fail')),
      manual_note    TEXT,
      reviewed_at    TEXT
    );

    CREATE TABLE IF NOT EXISTS assertions (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      test_case_id   TEXT NOT NULL REFERENCES test_cases(id) ON DELETE CASCADE,
      type           TEXT NOT NULL,
      expected       TEXT,
      actual         TEXT,
      passed         INTEGER NOT NULL DEFAULT 0,
      message        TEXT
    );

    CREATE TABLE IF NOT EXISTS session_logs (
      id              TEXT PRIMARY KEY,
      test_case_id    TEXT NOT NULL,
      runner          TEXT NOT NULL,
      session_id      TEXT,
      command         TEXT NOT NULL,
      args            TEXT NOT NULL,
      cwd             TEXT,
      stdout          TEXT NOT NULL DEFAULT '',
      stderr          TEXT NOT NULL DEFAULT '',
      events          TEXT,
      exit_code       INTEGER,
      started_at      TEXT NOT NULL,
      completed_at    TEXT,
      duration_ms     INTEGER,
      metadata        TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_runs_agent     ON runs(agent);
    CREATE INDEX IF NOT EXISTS idx_runs_timestamp  ON runs(timestamp);
    CREATE INDEX IF NOT EXISTS idx_runs_eval_spec  ON runs(eval_spec);
    CREATE INDEX IF NOT EXISTS idx_test_cases_run  ON test_cases(run_id);
    CREATE INDEX IF NOT EXISTS idx_assertions_tc   ON assertions(test_case_id);
    CREATE INDEX IF NOT EXISTS idx_session_logs_test_case ON session_logs(test_case_id);
    CREATE INDEX IF NOT EXISTS idx_session_logs_runner ON session_logs(runner);
  `);

  migrateEvalSchema(db);

  return db;
}

/** SQL expression for the suite grouping key (filename stem, else historical eval_spec). */
export const SUITE_EXPR = `COALESCE(NULLIF(TRIM(suite), ''), eval_spec)`;

/** Active (not archived) runs. Used by every stats / default list query. */
export const ACTIVE_RUN_SQL = `archived_at IS NULL`;

/** Soft-hidden runs that still exist for inspect / restore. */
export const ARCHIVED_RUN_SQL = `archived_at IS NOT NULL`;

const RUN_OPTIONAL_COLUMNS = [
  'project',
  'project_path',
  'runner',
  'description',
  'suite',
  'skill',
  'parent',
  'mode',
  'command',
  'used_agents',
  'used_skills',
  'used_commands',
  'used_models',
  'archived_at',
  'job_id',
] as const;

/**
 * Idempotently bring an existing `runs` / `test_cases` table up to date.
 * Shared by the CLI (`initDatabase`) and the dashboard so read-only API
 * routes do not 500 against a DB that has never been opened by the CLI.
 */
export function migrateEvalSchema(db: Database.Database): void {
  const runCols = new Set(
    (db.prepare(`PRAGMA table_info(runs)`).all() as { name: string }[]).map((c) => c.name),
  );
  for (const col of RUN_OPTIONAL_COLUMNS) {
    if (!runCols.has(col)) db.exec(`ALTER TABLE runs ADD COLUMN ${col} TEXT`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_runs_project ON runs(project_path)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_runs_suite ON runs(suite)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_runs_archived ON runs(archived_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_runs_job_id ON runs(job_id)`);

  // Manual review + input preview columns on test_cases (added later).
  const tcCols = new Set(
    (db.prepare(`PRAGMA table_info(test_cases)`).all() as { name: string }[]).map((c) => c.name),
  );
  if (!tcCols.has('prompt')) db.exec(`ALTER TABLE test_cases ADD COLUMN prompt TEXT`);
  if (!tcCols.has('description')) db.exec(`ALTER TABLE test_cases ADD COLUMN description TEXT`);
  if (!tcCols.has('manual_status')) db.exec(`ALTER TABLE test_cases ADD COLUMN manual_status TEXT`);
  if (!tcCols.has('manual_note')) db.exec(`ALTER TABLE test_cases ADD COLUMN manual_note TEXT`);
  if (!tcCols.has('reviewed_at')) db.exec(`ALTER TABLE test_cases ADD COLUMN reviewed_at TEXT`);
}
