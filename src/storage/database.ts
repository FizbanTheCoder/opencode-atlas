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
      timestamp      TEXT NOT NULL,
      git_branch     TEXT,
      git_commit     TEXT,
      git_dirty      INTEGER,
      total_input_tokens  INTEGER NOT NULL DEFAULT 0,
      total_output_tokens INTEGER NOT NULL DEFAULT 0,
      total_cost     REAL NOT NULL DEFAULT 0,
      total_duration REAL NOT NULL DEFAULT 0,
      status         TEXT NOT NULL CHECK(status IN ('pass','fail','error')),
      meta           TEXT
    );

    CREATE TABLE IF NOT EXISTS test_cases (
      id             TEXT PRIMARY KEY,
      run_id         TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
      case_id        TEXT NOT NULL,
      status         TEXT NOT NULL CHECK(status IN ('pass','fail','error','timeout')),
      output         TEXT NOT NULL DEFAULT '',
      duration       REAL NOT NULL DEFAULT 0,
      input_tokens   INTEGER NOT NULL DEFAULT 0,
      output_tokens  INTEGER NOT NULL DEFAULT 0,
      cost           REAL NOT NULL DEFAULT 0,
      trace          TEXT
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

    CREATE INDEX IF NOT EXISTS idx_runs_agent     ON runs(agent);
    CREATE INDEX IF NOT EXISTS idx_runs_timestamp  ON runs(timestamp);
    CREATE INDEX IF NOT EXISTS idx_runs_eval_spec  ON runs(eval_spec);
    CREATE INDEX IF NOT EXISTS idx_test_cases_run  ON test_cases(run_id);
    CREATE INDEX IF NOT EXISTS idx_assertions_tc   ON assertions(test_case_id);
  `);

  return db;
}
