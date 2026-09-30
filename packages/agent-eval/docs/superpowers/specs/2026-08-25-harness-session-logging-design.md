# Harness Session Logging Design

**Date**: 2026-08-25  
**Status**: Approved  
**Owner**: Agent Eval Team

## Problem Statement

Users encounter "UnknownError: Unexpected server error" when running OpenCode evaluations with no visibility into what's happening. Currently:

- Error thrown at `opencode-cli-runner.ts:316` loses execution context
- No session logs, request/response traces, or error context available
- Database stores only final output and basic trace, not harness execution details
- Debugging requires re-running tests or guessing at root causes

## Goals

1. Capture complete harness session data for all test runs
2. Store session logs persistently in the database
3. Make session logs accessible via dashboard (view + download)
4. Enable debugging of failures without re-running tests
5. Support all runner types (OpenCode, Copilot, CLI)

## Non-Goals

- Real-time log streaming during execution
- Log aggregation across multiple runs
- Advanced search/filtering within logs (future enhancement)
- Log rotation or archival policies (manual cleanup for now)

## Architecture Overview

### Component Structure

```
┌─────────────────────────────────────────────────┐
│                  CLI / Runner                    │
│  ┌──────────────┐  ┌──────────────┐            │
│  │OpenCodeCli   │  │CopilotCli    │  (+ others)│
│  │Runner        │  │Runner        │            │
│  └──────┬───────┘  └──────┬───────┘            │
│         │                  │                     │
│         └──────────┬───────┘                     │
│                    │ SessionCapture              │
│                    ▼                             │
│         ┌─────────────────────┐                 │
│         │ SessionLogRecorder  │ (new)           │
│         └──────────┬──────────┘                 │
└────────────────────┼──────────────────────────┘
                     │
                     ▼
┌─────────────────────────────────────────────────┐
│              Storage Layer                       │
│  ┌──────────────┐  ┌──────────────┐            │
│  │ runs         │  │ test_cases   │            │
│  └──────────────┘  └──────┬───────┘            │
│                            │                     │
│                    ┌───────▼──────────┐         │
│                    │  session_logs    │ (new)   │
│                    └──────────────────┘         │
└─────────────────────────────────────────────────┘
                     ▲
                     │
┌─────────────────────────────────────────────────┐
│                Dashboard API                     │
│  GET /api/runs/[id]/session-logs                │
│  GET /api/test-cases/[id]/session-log           │
└─────────────────────────────────────────────────┘
```

### Key Principles

1. **Capture at runner level**: All runners benefit from session logging
2. **Store in dedicated table**: Better query performance and schema clarity
3. **Minimal interface changes**: Backward compatible with existing code
4. **Fail gracefully**: Recording failures don't fail test runs

## Database Schema

### New `session_logs` Table

```sql
CREATE TABLE IF NOT EXISTS session_logs (
  id              TEXT PRIMARY KEY,
  test_case_id    TEXT NOT NULL REFERENCES test_cases(id) ON DELETE CASCADE,
  runner          TEXT NOT NULL,  -- 'opencode', 'copilot', 'cli'
  session_id      TEXT,           -- OpenCode session ID (if available)
  command         TEXT NOT NULL,  -- Executable name
  args            TEXT NOT NULL,  -- JSON array of arguments
  cwd             TEXT,           -- Working directory
  stdout          TEXT NOT NULL DEFAULT '',
  stderr          TEXT NOT NULL DEFAULT '',
  events          TEXT,           -- JSONL event stream (OpenCode/Copilot)
  exit_code       INTEGER,
  started_at      TEXT NOT NULL,  -- ISO 8601 timestamp
  completed_at    TEXT,           -- ISO 8601 timestamp
  duration_ms     INTEGER,
  metadata        TEXT            -- JSON for future extension
);

CREATE INDEX IF NOT EXISTS idx_session_logs_test_case ON session_logs(test_case_id);
CREATE INDEX IF NOT EXISTS idx_session_logs_runner ON session_logs(runner);
```

### Field Descriptions

- **id**: UUID primary key
- **test_case_id**: Foreign key to test_cases table
- **runner**: Backend type (opencode | copilot | cli)
- **session_id**: OpenCode session ID for multi-turn conversations
- **command**: Base executable (e.g., "opencode", "copilot")
- **args**: JSON array of command-line arguments
- **cwd**: Working directory where command executed
- **stdout**: Complete stdout capture
- **stderr**: Complete stderr capture
- **events**: JSONL event stream for structured output (OpenCode `--format json`)
- **exit_code**: Process exit code
- **started_at**: Execution start timestamp
- **completed_at**: Execution completion timestamp
- **duration_ms**: Execution duration in milliseconds
- **metadata**: JSON object for extensibility (truncation markers, retry info, etc.)

### Migration Strategy

- Extend `migrateRuns()` in `src/storage/database.ts`
- Check if `session_logs` table exists using `PRAGMA table_info`
- Create table and indexes if missing (idempotent)
- No data migration needed (new feature)

### Storage Considerations

- **Average log size**: 10-50 KB per test case
- **1000 test cases**: ~10-50 MB total
- **Truncation policy**: Limit stdout/stderr to 1 MB each (configurable)
- **Retention**: Manual cleanup (future: auto-archive old logs)

## Runner Integration

### SessionLogRecorder Interface

New file: `src/storage/session-log-recorder.ts`

```typescript
interface SessionLogData {
  testCaseId: string;
  runner: string;
  sessionId?: string;
  command: string;
  args: string[];
  cwd?: string;
  stdout: string;
  stderr: string;
  events?: string;
  exitCode?: number;
  startedAt: string;
  completedAt?: string;
  durationMs?: number;
  metadata?: Record<string, unknown>;
}

class SessionLogRecorder {
  constructor(private db: Database.Database) {}
  
  record(data: SessionLogData): void {
    // Insert into session_logs table
    // Handle truncation if stdout/stderr > 1 MB
    // Graceful error handling (log warning, don't throw)
  }
}
```

### Capture Points

#### 1. OpenCodeCliRunner (`src/runner/opencode-cli-runner.ts`)

**Current issue**: Line 316 throws error without capturing context

```typescript
// BEFORE
if (jsonErr) {
  throw new Error(`opencode run reported an error: ${jsonErr}`);
}

// AFTER
if (jsonErr) {
  this.recorder?.record({
    testCaseId: config.testCaseId,
    runner: 'opencode',
    command: exe,
    args,
    cwd: config.cwd,
    stdout: result.stdout,
    stderr: result.stderr,
    exitCode: result.code,
    startedAt: new Date().toISOString(),
    completedAt: new Date().toISOString(),
    durationMs: elapsedMs,
  });
  throw new Error(`opencode run reported an error: ${jsonErr}`);
}
```

**Wrap execution in try/finally** to ensure logs saved even on errors:

```typescript
async invoke(prompt: string, config: RunConfig): Promise<RunOutput> {
  const startTime = Date.now();
  try {
    // ... existing execution logic
    
    // On success, record session
    this.recorder?.record({
      testCaseId: config.testCaseId,
      runner: 'opencode',
      sessionId,
      command: exe,
      args: buildOpenCodeCliArgs(...),
      cwd: config.cwd,
      stdout: combinedStdout,
      stderr: result.stderr,
      events: combinedStdout, // JSONL stream
      exitCode: 0,
      startedAt: new Date(startTime).toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: Date.now() - startTime,
    });
    
    return { output, tokens, cost, duration, trace };
  } catch (error) {
    // Record on error (critical for debugging)
    this.recorder?.record({
      testCaseId: config.testCaseId,
      runner: 'opencode',
      command: exe,
      args: buildOpenCodeCliArgs(...),
      cwd: config.cwd,
      stdout: result?.stdout || '',
      stderr: result?.stderr || '',
      exitCode: result?.code,
      startedAt: new Date(startTime).toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: Date.now() - startTime,
      metadata: { error: error.message },
    });
    throw error;
  }
}
```

#### 2. CopilotCliRunner (`src/runner/copilot-cli-runner.ts`)

Same pattern as OpenCodeCliRunner:
- Capture command, args, cwd before execution
- Record stdout, stderr, events after execution
- Ensure recording in error paths

#### 3. CliRunner (`src/runner/cli-runner.ts`)

Basic capture without structured events:
- Record command, stdout, stderr
- No JSONL events (plain CLI output)

### RunConfig Extension

Add `testCaseId` to `RunConfig` interface:

```typescript
// src/types.ts
export interface RunConfig {
  // ... existing fields
  testCaseId?: string;  // For session log correlation
}
```

Populated in `src/cli/run.ts` when creating run config for each test case.

## Storage Layer

### New Functions

File: `src/storage/session-logs.ts`

```typescript
export function insertSessionLog(
  db: Database.Database,
  data: SessionLogData
): void {
  const stmt = db.prepare(`
    INSERT INTO session_logs (
      id, test_case_id, runner, session_id,
      command, args, cwd, stdout, stderr, events,
      exit_code, started_at, completed_at, duration_ms, metadata
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  
  stmt.run(
    randomUUID(),
    data.testCaseId,
    data.runner,
    data.sessionId,
    data.command,
    JSON.stringify(data.args),
    data.cwd,
    truncate(data.stdout, MAX_LOG_SIZE),
    truncate(data.stderr, MAX_LOG_SIZE),
    data.events,
    data.exitCode,
    data.startedAt,
    data.completedAt,
    data.durationMs,
    data.metadata ? JSON.stringify(data.metadata) : null
  );
}

export function getSessionLog(
  db: Database.Database,
  testCaseId: string
): SessionLogData | null {
  const stmt = db.prepare(`
    SELECT * FROM session_logs WHERE test_case_id = ?
  `);
  const row = stmt.get(testCaseId);
  return row ? deserializeSessionLog(row) : null;
}

export function getSessionLogsForRun(
  db: Database.Database,
  runId: string
): SessionLogData[] {
  const stmt = db.prepare(`
    SELECT sl.* FROM session_logs sl
    INNER JOIN test_cases tc ON sl.test_case_id = tc.id
    WHERE tc.run_id = ?
    ORDER BY sl.started_at
  `);
  const rows = stmt.all(runId);
  return rows.map(deserializeSessionLog);
}

function truncate(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text) <= maxBytes) return text;
  // Truncate and add marker
  const truncated = text.slice(0, maxBytes);
  return `${truncated}\n\n[TRUNCATED - exceeded ${maxBytes} bytes]`;
}
```

## Dashboard Integration

### API Routes

#### 1. `GET /api/test-cases/[id]/session-log`

File: `src/dashboard/app/api/test-cases/[id]/session-log/route.ts`

```typescript
export async function GET(
  request: Request,
  { params }: { params: { id: string } }
) {
  const { searchParams } = new URL(request.url);
  const download = searchParams.get('download') === 'true';
  
  const db = initDatabase(getDbPath());
  const log = getSessionLog(db, params.id);
  db.close();
  
  if (!log) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  
  if (download) {
    const content = formatSessionLogForDownload(log);
    return new Response(content, {
      headers: {
        'Content-Type': 'text/plain',
        'Content-Disposition': `attachment; filename="${params.id}-session.log"`,
      },
    });
  }
  
  return NextResponse.json(log);
}
```

#### 2. `GET /api/runs/[id]/session-logs`

File: `src/dashboard/app/api/runs/[id]/session-logs/route.ts`

```typescript
export async function GET(
  request: Request,
  { params }: { params: { id: string } }
) {
  const db = initDatabase(getDbPath());
  const logs = getSessionLogsForRun(db, params.id);
  db.close();
  
  return NextResponse.json({ logs });
}
```

### UI Changes

#### 1. Run Detail Page (`src/dashboard/app/runs/[id]/page.tsx`)

Add "Session Logs" section after test cases table:

```typescript
<h2>Session Logs</h2>
<SessionLogsTable runId={params.id} />
```

#### 2. SessionLogsTable Component

New file: `src/dashboard/components/SessionLogsTable.tsx`

```typescript
export function SessionLogsTable({ runId }: { runId: string }) {
  const { logs } = useSWR(`/api/runs/${runId}/session-logs`, fetcher);
  
  return (
    <table>
      <thead>
        <tr>
          <th>Test Case</th>
          <th>Runner</th>
          <th>Exit Code</th>
          <th>Duration</th>
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>
        {logs?.map(log => (
          <tr key={log.id}>
            <td>{log.testCaseId}</td>
            <td>{log.runner}</td>
            <td>{log.exitCode ?? 'N/A'}</td>
            <td>{log.durationMs}ms</td>
            <td>
              <button onClick={() => setExpanded(log.id)}>
                View Log
              </button>
              <a href={`/api/test-cases/${log.testCaseId}/session-log?download=true`}>
                Download
              </a>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
```

#### 3. Session Log Viewer

Collapsible panel showing:
- Command: `{command} {args.join(' ')}`
- Exit Code: `{exitCode}`
- Duration: `{durationMs}ms`
- Working Directory: `{cwd}`
- **STDOUT** (collapsible, monospace)
- **STDERR** (collapsible, monospace, red text)
- **Events** (collapsible, formatted JSONL)

## Error Handling

### Graceful Degradation

Session log recording failures must not fail test runs:

```typescript
class SessionLogRecorder {
  record(data: SessionLogData): void {
    try {
      insertSessionLog(this.db, data);
    } catch (error) {
      console.warn('Failed to record session log:', error);
      // Continue execution - don't throw
    }
  }
}
```

### Storage Errors

- Catch SQLite errors (disk full, permissions, etc.)
- Log warning to console
- Store error info in `metadata` field if possible

### Large Log Truncation

- Limit stdout/stderr to 1 MB each (configurable via `MAX_LOG_SIZE`)
- Add truncation marker: `[TRUNCATED - exceeded N bytes]`
- Store truncation info in `metadata` field

## Testing Strategy

### Unit Tests

**File**: `src/storage/session-log-recorder.test.ts`

```typescript
describe('SessionLogRecorder', () => {
  test('records successful execution', () => {
    const recorder = new SessionLogRecorder(mockDb);
    recorder.record({
      testCaseId: 'tc-1',
      runner: 'opencode',
      command: 'opencode',
      args: ['run', '--format', 'json'],
      stdout: 'output',
      stderr: '',
      exitCode: 0,
      startedAt: '2026-08-25T10:00:00Z',
    });
    
    const log = getSessionLog(mockDb, 'tc-1');
    expect(log).toBeDefined();
    expect(log.exitCode).toBe(0);
  });
  
  test('records failed execution', () => {
    // Test error case recording
  });
  
  test('truncates large logs', () => {
    // Test 1 MB truncation
  });
  
  test('handles recording failures gracefully', () => {
    // Mock DB error, verify no throw
  });
});
```

**File**: `src/storage/database.test.ts`

```typescript
describe('session_logs schema', () => {
  test('creates table on init', () => {
    const db = initDatabase(':memory:');
    const tables = db.prepare(`
      SELECT name FROM sqlite_master WHERE type='table'
    `).all();
    expect(tables.some(t => t.name === 'session_logs')).toBe(true);
  });
  
  test('enforces foreign key constraint', () => {
    // Test CASCADE delete
  });
});
```

### Integration Tests

**File**: `src/runner/opencode-cli-runner.integration.test.ts`

```typescript
describe('OpenCodeCliRunner with session logging', () => {
  test('records session for successful run', async () => {
    const db = initDatabase(':memory:');
    const recorder = new SessionLogRecorder(db);
    const runner = new OpenCodeCliRunner({ recorder });
    
    await runner.invoke('test prompt', {
      testCaseId: 'tc-1',
      cwd: '/tmp',
    });
    
    const log = getSessionLog(db, 'tc-1');
    expect(log).toBeDefined();
    expect(log.stdout).toContain('test prompt');
  });
  
  test('records session for failed run', async () => {
    // Test error case
  });
});
```

### Dashboard API Tests

**File**: `src/dashboard/app/api/test-cases/[id]/session-log/route.test.ts`

```typescript
describe('GET /api/test-cases/[id]/session-log', () => {
  test('returns session log', async () => {
    const response = await GET(request, { params: { id: 'tc-1' } });
    const data = await response.json();
    expect(data.testCaseId).toBe('tc-1');
  });
  
  test('downloads session log', async () => {
    const response = await GET(
      new Request('http://localhost?download=true'),
      { params: { id: 'tc-1' } }
    );
    expect(response.headers.get('Content-Disposition')).toContain('attachment');
  });
});
```

### Manual Verification

1. **Reproduce the error**:
   - Run the eval spec that's currently failing (from screenshots)
   - Verify session log captured with full context
   - Check dashboard displays the error correctly

2. **End-to-end flow**:
   - Run `npm run build && node bin/agent-eval.js run`
   - Navigate to dashboard
   - Open run detail page
   - Expand test case, verify session log visible
   - Download log, verify file content

3. **Error scenarios**:
   - Test with OpenCode server down
   - Test with invalid agent
   - Verify logs captured for all error cases

### Test Coverage Targets

- Session recording: **90%+**
- Storage layer: **85%+**
- API routes: **80%+**
- Overall: **85%+**

## Implementation Phases

### Phase 1: Database Schema (Core Foundation)
- Add `session_logs` table to schema
- Implement migration logic
- Add storage functions (insert, query)
- Unit tests for storage layer

### Phase 2: Runner Integration (Critical Path)
- Add `SessionLogRecorder` class
- Integrate with `OpenCodeCliRunner` (fix line 316 error)
- Add error-path recording
- Integration tests

### Phase 3: Additional Runners
- Integrate with `CopilotCliRunner`
- Integrate with `CliRunner`
- Tests for all runners

### Phase 4: Dashboard (User Visibility)
- Add API routes
- Create `SessionLogsTable` component
- Add UI to run detail page
- Dashboard tests

### Phase 5: Polish & Verification
- Manual end-to-end testing
- Reproduce original error scenario
- Performance testing
- Documentation updates

## Future Enhancements

- **Log search/filtering**: Full-text search within logs
- **Log archival**: Auto-archive old logs to reduce DB size
- **Real-time streaming**: Show logs while test is running
- **Log aggregation**: Compare logs across multiple runs
- **Structured log parsing**: Parse JSONL events into queryable format

## Risks & Mitigations

| Risk | Impact | Mitigation |
|------|--------|------------|
| Large logs fill disk | High | Truncate at 1 MB, add archival policy |
| Recording failures break tests | High | Graceful error handling, no throws |
| Performance overhead | Medium | Async recording, minimal processing |
| Schema migration issues | Medium | Idempotent migrations, thorough testing |
| Dashboard performance | Low | Pagination, lazy loading for large runs |

## Success Metrics

1. **Error visibility**: 100% of failed runs have session logs
2. **Debug time reduction**: 50%+ faster failure diagnosis
3. **Storage overhead**: < 100 MB for 1000 test cases
4. **Performance impact**: < 5% overhead on test execution
5. **User adoption**: Session logs viewed for 80%+ of failed runs

## Acceptance Criteria

- [ ] Database schema created with migration
- [ ] Session logs captured for all runners (OpenCode, Copilot, CLI)
- [ ] Error paths record session context (fix line 316 issue)
- [ ] Dashboard displays session logs with view/download
- [ ] Unit tests: 90%+ coverage on recording
- [ ] Integration tests: All runners tested
- [ ] Manual verification: Original error scenario debuggable
- [ ] Documentation updated
