#!/bin/bash
# Migrate agent-eval database to remove FK constraint

DB_PATH="${1:-agent-eval.db}"

echo "Migrating database: $DB_PATH"

if [ ! -f "$DB_PATH" ]; then
  echo "Database not found at $DB_PATH"
  echo "It will be created with the correct schema on next run."
  exit 0
fi

# Check if session_logs table exists
HAS_TABLE=$(sqlite3 "$DB_PATH" "SELECT name FROM sqlite_master WHERE type='table' AND name='session_logs';" 2>/dev/null)

if [ -z "$HAS_TABLE" ]; then
  echo "session_logs table doesn't exist yet - nothing to migrate"
  exit 0
fi

echo "Backing up to ${DB_PATH}.backup..."
cp "$DB_PATH" "${DB_PATH}.backup"

echo "Removing FK constraint from session_logs..."
sqlite3 "$DB_PATH" <<'SQL'
BEGIN TRANSACTION;

-- Create new table without FK
CREATE TABLE session_logs_new (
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

-- Copy existing data (may be empty)
INSERT INTO session_logs_new SELECT * FROM session_logs;

-- Swap tables
DROP TABLE session_logs;
ALTER TABLE session_logs_new RENAME TO session_logs;

-- Recreate indexes
CREATE INDEX IF NOT EXISTS idx_session_logs_test_case ON session_logs(test_case_id);
CREATE INDEX IF NOT EXISTS idx_session_logs_runner ON session_logs(runner);

COMMIT;
SQL

if [ $? -eq 0 ]; then
  echo "✓ Migration successful!"
  echo "Backup saved at: ${DB_PATH}.backup"
else
  echo "✗ Migration failed"
  exit 1
fi
