# Session Logging Architecture

## Overview

Session logging captures the complete harness execution context for every test-case run, giving developers full visibility into what happened when an agent was invoked — regardless of whether the test passed, failed, or crashed.

## Components

### Storage Layer

| File | Responsibility |
|------|----------------|
| `src/storage/database.ts` | `session_logs` table (15 columns, no FK on `test_case_id`, 2 indexes) |
| `src/storage/session-logs.ts` | `insertSessionLog`, `getSessionLog`, `getSessionLogsForRun` |
| `src/storage/session-log-recorder.ts` | `SessionLogRecorder` — wraps insert with catch/warn/no-throw |

Key decisions:

- **1 MB truncation** — `stdout` and `stderr` are capped at 1 MB with UTF-8-safe binary-search truncation (no broken multi-byte sequences).
- **Graceful recording** — `SessionLogRecorder.record()` catches all errors and emits `console.warn`; a recording failure never causes a test to fail.
- **Null database** — the recorder accepts `Database | null`; when null, `record()` is a no-op (useful when running without persistence).

### Runner Integration

All three runners inject `SessionLogRecorder`:

| Runner | File |
|--------|------|
| OpenCode CLI | `src/runner/opencode-cli-runner.ts` |
| Copilot CLI | `src/runner/copilot-cli-runner.ts` |
| CLI (stub) | `src/runner/cli-runner.ts` |

Each runner captures the session in a `try/finally` block so that logs are recorded on both success and error paths. The recorder is instantiated once in `src/cli/run.ts` and passed into the runner factory.

### API Layer

| Endpoint | File | Description |
|----------|------|-------------|
| `GET /api/test-cases/[id]/session-log` | `src/dashboard/app/api/test-cases/[id]/session-log/route.ts` | Single session log by test-case ID |
| `GET /api/runs/[id]/session-logs` | `src/dashboard/app/api/runs/[id]/session-logs/route.ts` | All session logs for a run |

### Dashboard UI

| Component | File |
|-----------|------|
| `SessionLogsTable` | `src/dashboard/components/SessionLogsTable.tsx` |

The table is rendered on the run detail page (`src/dashboard/app/runs/[id]/page.tsx`). It fetches logs via SWR, shows a summary row per test case (runner, exit code, duration), and supports expand/collapse for stdout, stderr, and events, plus a per-log download button.

## Data Flow

```
1. CLI: run.ts creates SessionLogRecorder(db)
2. Runner executes agent (opencode / copilot / cli stub)
3. Runner builds SessionLogData (command, args, stdout, stderr, events, exit code, timing)
4. SessionLogRecorder.record(data)  →  insertSessionLog(db, data)
   └─ stdout/stderr truncated to 1 MB; args/metadata serialized as JSON
5. Dashboard API queries session_logs via getSessionLog / getSessionLogsForRun
6. SessionLogsTable renders logs with expand/download
```

## Database Schema

```sql
CREATE TABLE session_logs (
  id              TEXT PRIMARY KEY,
  test_case_id    TEXT NOT NULL,  -- UUID of test_cases.id (no FK: logs are written before the row exists)
  runner          TEXT NOT NULL,
  session_id      TEXT,
  command         TEXT NOT NULL,
  args            TEXT NOT NULL,      -- JSON array
  cwd             TEXT,
  stdout          TEXT NOT NULL DEFAULT '',
  stderr          TEXT NOT NULL DEFAULT '',
  events          TEXT,               -- JSONL event stream
  exit_code       INTEGER,
  started_at      TEXT NOT NULL,      -- ISO 8601
  completed_at    TEXT,               -- ISO 8601
  duration_ms     INTEGER,
  metadata        TEXT                -- JSON object
);

CREATE INDEX idx_session_logs_test_case ON session_logs(test_case_id);
CREATE INDEX idx_session_logs_runner    ON session_logs(runner);
```

## Storage Considerations

- **Average size**: 10–50 KB per test case (typical agent stdout).
- **Truncation**: 1 MB per stdout/stderr field; UTF-8 safe (no broken codepoints).
- **Retention**: Manual cleanup — no automatic archival or purging. `test_case_id` is a correlation UUID matching `test_cases.id` (not a SQLite FK, because logs are recorded during `invoke()` before `insertRun()` writes the case row).
- **Indexes**: `test_case_id` for single-log lookup; `runner` for filtering by backend.
