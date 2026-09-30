# Task 1: Database Schema Foundation

**From Plan:** docs/superpowers/plans/2026-08-25-harness-session-logging.md

## Files

- Modify: `src/storage/database.ts:10-75`
- Test: `tests/storage/database.test.ts`

## Interfaces

- Consumes: None (foundation)
- Produces: `session_logs` table with indexes

## Steps

### Step 1: Write test for session_logs table creation

```typescript
// tests/storage/database.test.ts
import { describe, test, expect } from 'vitest';
import { initDatabase } from '../src/storage/database.js';

describe('session_logs table', () => {
  test('creates session_logs table on init', () => {
    const db = initDatabase(':memory:');
    const tables = db.prepare(`
      SELECT name FROM sqlite_master WHERE type='table' AND name='session_logs'
    `).all();
    expect(tables).toHaveLength(1);
    db.close();
  });

  test('session_logs has correct columns', () => {
    const db = initDatabase(':memory:');
    const columns = db.prepare(`PRAGMA table_info(session_logs)`).all() as Array<{ name: string; type: string }>;
    const colNames = columns.map(c => c.name);
    
    expect(colNames).toContain('id');
    expect(colNames).toContain('test_case_id');
    expect(colNames).toContain('runner');
    expect(colNames).toContain('session_id');
    expect(colNames).toContain('command');
    expect(colNames).toContain('args');
    expect(colNames).toContain('cwd');
    expect(colNames).toContain('stdout');
    expect(colNames).toContain('stderr');
    expect(colNames).toContain('events');
    expect(colNames).toContain('exit_code');
    expect(colNames).toContain('started_at');
    expect(colNames).toContain('completed_at');
    expect(colNames).toContain('duration_ms');
    expect(colNames).toContain('metadata');
    
    db.close();
  });

  test('creates indexes on session_logs', () => {
    const db = initDatabase(':memory:');
    const indexes = db.prepare(`
      SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='session_logs'
    `).all() as Array<{ name: string }>;
    const indexNames = indexes.map(i => i.name);
    
    expect(indexNames).toContain('idx_session_logs_test_case');
    expect(indexNames).toContain('idx_session_logs_runner');
    
    db.close();
  });
});
```

### Step 2: Run test to verify it fails

Run: `npm test -- tests/storage/database.test.ts`
Expected: FAIL with "table session_logs does not exist"

### Step 3: Add session_logs table to schema

```typescript
// src/storage/database.ts
// In initDatabase function, after the existing CREATE TABLE statements (around line 36)

export function initDatabase(filepath: string): Database.Database {
  const db = new Database(filepath);

  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS runs (
      /* existing runs schema */
    );

    CREATE TABLE IF NOT EXISTS test_cases (
      /* existing test_cases schema */
    );

    CREATE TABLE IF NOT EXISTS assertions (
      /* existing assertions schema */
    );

    CREATE TABLE IF NOT EXISTS session_logs (
      id              TEXT PRIMARY KEY,
      test_case_id    TEXT NOT NULL REFERENCES test_cases(id) ON DELETE CASCADE,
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

  migrateRuns(db);

  return db;
}
```

### Step 4: Run test to verify it passes

Run: `npm test -- tests/storage/database.test.ts`
Expected: All 3 tests PASS

### Step 5: Commit

```bash
git add src/storage/database.ts tests/storage/database.test.ts
git commit -m "feat(storage): add session_logs table schema

- Add session_logs table with foreign key to test_cases
- Create indexes on test_case_id and runner
- Add tests for table creation and schema validation
"
```
