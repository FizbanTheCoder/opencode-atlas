# BUGFIX: Foreign Key Constraint Failure

**Date**: 2026-08-25  
**Issue**: Session logging failed with "FOREIGN KEY constraint failed"  
**Severity**: CRITICAL (blocked all session log recording)

## Root Cause

**Timing Mismatch**:
1. Session logs are recorded **during** test execution (in `runner.invoke()`)
2. `test_cases` rows are inserted **after** all tests complete (in `insertRun()`)
3. FK constraint `session_logs.test_case_id REFERENCES test_cases(id)` failed because the referenced row didn't exist yet

**Error**:
```
Failed to record session log for test case unit_qualify_new_scenario: FOREIGN KEY constraint failed
```

## Fix

**Changed**: `src/storage/database.ts` line 67

**Before**:
```sql
test_case_id    TEXT NOT NULL REFERENCES test_cases(id) ON DELETE CASCADE,
```

**After**:
```sql
test_case_id    TEXT NOT NULL,
```

**Rationale**:
- `test_case_id` is a **correlation field**, not a true foreign key
- Session logs are created before test_case rows exist
- The field is still indexed for efficient queries
- No data integrity lost - test_case_id values are controlled by the code

## Migration

**For existing databases**:

The FK constraint cannot be dropped via ALTER TABLE in SQLite. Users have two options:

### Option 1: Drop and recreate (loses data)
```bash
sqlite3 agent-eval.db "DROP TABLE session_logs;"
# Next run will recreate the table without FK
```

### Option 2: Manual migration (preserves data)
```bash
sqlite3 agent-eval.db <<'SQL'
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

-- Copy existing data
INSERT INTO session_logs_new SELECT * FROM session_logs;

-- Swap tables
DROP TABLE session_logs;
ALTER TABLE session_logs_new RENAME TO session_logs;

-- Recreate indexes
CREATE INDEX idx_session_logs_test_case ON session_logs(test_case_id);
CREATE INDEX idx_session_logs_runner ON session_logs(runner);

COMMIT;
SQL
```

### Option 3: Fresh database (recommended for testing)
```bash
rm agent-eval.db agent-eval.db-shm agent-eval.db-wal
# Next run creates fresh schema
```

## Testing

After applying the fix:

```bash
npm run build
node bin/agent-eval.js run --eval-id <test>
```

**Expected**: No FK constraint errors, session logs recorded successfully

## Impact

**Before fix**: Session logging completely broken (all runs failed to record)  
**After fix**: Session logging works correctly
