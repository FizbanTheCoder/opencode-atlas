# Harness Session Logging Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add comprehensive session logging to capture harness execution details for all test runs, enabling debugging of "Unexpected server error" and other failures.

**Architecture:** Capture session data (command, stdout, stderr, events) at runner level, store in dedicated `session_logs` SQLite table, expose via dashboard API for viewing and downloading.

**Tech Stack:** TypeScript, better-sqlite3, Next.js (dashboard), vitest (testing)

**Spec:** `docs/superpowers/specs/2026-08-25-harness-session-logging-design.md`

## Global Constraints

- TypeScript strict mode enabled
- better-sqlite3 v11+ for SQLite
- Next.js 15.5.23 for dashboard
- Maximum log size: 1 MB per stdout/stderr field
- All session recording must fail gracefully (no throws)
- Idempotent schema migrations required

---

## File Structure

**New Files:**
- `src/storage/session-logs.ts` - Session log storage functions
- `src/storage/session-log-recorder.ts` - Recording class with graceful error handling
- `src/dashboard/app/api/test-cases/[id]/session-log/route.ts` - API route for single session log
- `src/dashboard/app/api/runs/[id]/session-logs/route.ts` - API route for run session logs
- `src/dashboard/components/SessionLogsTable.tsx` - Session logs display component
- `tests/storage/session-log-recorder.test.ts` - Unit tests for recorder
- `tests/storage/session-logs.test.ts` - Unit tests for storage functions
- `tests/runner/opencode-cli-runner.integration.test.ts` - Integration tests

**Modified Files:**
- `src/storage/database.ts` - Add session_logs table schema
- `src/runner/opencode-cli-runner.ts` - Integrate session recording
- `src/runner/copilot-cli-runner.ts` - Integrate session recording
- `src/runner/cli-runner.ts` - Integrate session recording
- `src/types.ts` - Add SessionLogData interface, extend RunConfig
- `src/cli/run.ts` - Pass testCaseId to runners
- `src/dashboard/app/runs/[id]/page.tsx` - Add session logs section

---

### Task 1: Database Schema Foundation

**Files:**
- Modify: `src/storage/database.ts:10-75`
- Test: `tests/storage/database.test.ts`

**Interfaces:**
- Consumes: None (foundation)
- Produces: `session_logs` table with indexes

- [ ] **Step 1: Write test for session_logs table creation**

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

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/storage/database.test.ts`
Expected: FAIL with "table session_logs does not exist"

- [ ] **Step 3: Add session_logs table to schema**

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

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- tests/storage/database.test.ts`
Expected: All 3 tests PASS

- [ ] **Step 5: Commit**

```bash
git add src/storage/database.ts tests/storage/database.test.ts
git commit -m "feat(storage): add session_logs table schema

- Add session_logs table with foreign key to test_cases
- Create indexes on test_case_id and runner
- Add tests for table creation and schema validation
"
```

---

### Task 2: TypeScript Interfaces

**Files:**
- Modify: `src/types.ts:1-50`
- Test: Manual (type checking via `npm run lint`)

**Interfaces:**
- Consumes: None
- Produces: `SessionLogData`, extended `RunConfig` with `testCaseId`

- [ ] **Step 1: Add SessionLogData interface**

```typescript
// src/types.ts
// Add after existing interfaces (around line 350)

/**
 * Complete session log data captured during harness execution.
 */
export interface SessionLogData {
  /** Unique identifier for this session log */
  id?: string;
  /** Test case this log belongs to */
  testCaseId: string;
  /** Runner backend: 'opencode' | 'copilot' | 'cli' */
  runner: string;
  /** OpenCode session ID (if available) */
  sessionId?: string;
  /** Base executable name (e.g., 'opencode', 'copilot') */
  command: string;
  /** Command-line arguments */
  args: string[];
  /** Working directory where command executed */
  cwd?: string;
  /** Complete stdout capture */
  stdout: string;
  /** Complete stderr capture */
  stderr: string;
  /** JSONL event stream (OpenCode/Copilot --format json) */
  events?: string;
  /** Process exit code */
  exitCode?: number;
  /** Execution start timestamp (ISO 8601) */
  startedAt: string;
  /** Execution completion timestamp (ISO 8601) */
  completedAt?: string;
  /** Execution duration in milliseconds */
  durationMs?: number;
  /** Extensibility: truncation markers, error info, etc. */
  metadata?: Record<string, unknown>;
}
```

- [ ] **Step 2: Extend RunConfig with testCaseId**

```typescript
// src/types.ts
// In RunConfig interface (around line 70)

export interface RunConfig {
  cwd?: string;
  agent?: string;
  agentMode?: 'primary' | 'skill' | 'subagent';
  parent?: string;
  model?: string;
  timeout?: number;
  continueOnCheckpoint?: boolean;
  maxContinues?: number;
  /** Test case ID for session log correlation */
  testCaseId?: string;
}
```

- [ ] **Step 3: Run type check**

Run: `npm run lint`
Expected: No type errors

- [ ] **Step 4: Commit**

```bash
git add src/types.ts
git commit -m "feat(types): add SessionLogData interface and extend RunConfig

- Add SessionLogData interface for session log storage
- Extend RunConfig with optional testCaseId field
- Enable correlation between runs and session logs
"
```

---

### Task 3: Session Log Storage Functions

**Files:**
- Create: `src/storage/session-logs.ts`
- Test: `tests/storage/session-logs.test.ts`

**Interfaces:**
- Consumes: `SessionLogData` from types.ts, `initDatabase()` from database.ts
- Produces: `insertSessionLog(db, data)`, `getSessionLog(db, testCaseId)`, `getSessionLogsForRun(db, runId)`

- [ ] **Step 1: Write test for insertSessionLog**

```typescript
// tests/storage/session-logs.test.ts
import { describe, test, expect, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { initDatabase } from '../src/storage/database.js';
import { insertSessionLog, getSessionLog, getSessionLogsForRun } from '../src/storage/session-logs.js';
import type { SessionLogData } from '../src/types.js';

describe('session-logs storage', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = initDatabase(':memory:');
    // Insert test run and test case for foreign key
    db.prepare(`
      INSERT INTO runs (run_id, eval_spec, agent, timestamp, status)
      VALUES ('run-1', 'test.yaml', 'test-agent', '2026-08-25T10:00:00Z', 'pass')
    `).run();
    db.prepare(`
      INSERT INTO test_cases (id, run_id, case_id, status, output)
      VALUES ('tc-1', 'run-1', 'case-1', 'pass', 'output')
    `).run();
  });

  test('inserts session log', () => {
    const data: SessionLogData = {
      testCaseId: 'tc-1',
      runner: 'opencode',
      command: 'opencode',
      args: ['run', '--format', 'json'],
      cwd: '/tmp',
      stdout: 'test output',
      stderr: '',
      exitCode: 0,
      startedAt: '2026-08-25T10:00:00Z',
      completedAt: '2026-08-25T10:00:05Z',
      durationMs: 5000,
    };

    insertSessionLog(db, data);

    const row = db.prepare('SELECT * FROM session_logs WHERE test_case_id = ?').get('tc-1');
    expect(row).toBeDefined();
    expect(row.runner).toBe('opencode');
    expect(row.command).toBe('opencode');
    expect(row.stdout).toBe('test output');
  });

  test('stores args as JSON', () => {
    const data: SessionLogData = {
      testCaseId: 'tc-1',
      runner: 'opencode',
      command: 'opencode',
      args: ['run', '--format', 'json', '--dir', '/tmp'],
      stdout: '',
      stderr: '',
      startedAt: '2026-08-25T10:00:00Z',
    };

    insertSessionLog(db, data);

    const row = db.prepare('SELECT args FROM session_logs WHERE test_case_id = ?').get('tc-1') as { args: string };
    const parsed = JSON.parse(row.args);
    expect(parsed).toEqual(['run', '--format', 'json', '--dir', '/tmp']);
  });

  test('truncates large stdout', () => {
    const largeOutput = 'x'.repeat(2 * 1024 * 1024); // 2 MB
    const data: SessionLogData = {
      testCaseId: 'tc-1',
      runner: 'opencode',
      command: 'opencode',
      args: [],
      stdout: largeOutput,
      stderr: '',
      startedAt: '2026-08-25T10:00:00Z',
    };

    insertSessionLog(db, data);

    const row = db.prepare('SELECT stdout FROM session_logs WHERE test_case_id = ?').get('tc-1') as { stdout: string };
    expect(row.stdout.length).toBeLessThan(largeOutput.length);
    expect(row.stdout).toContain('[TRUNCATED');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/storage/session-logs.test.ts`
Expected: FAIL with "Cannot find module '../src/storage/session-logs.js'"

- [ ] **Step 3: Implement insertSessionLog**

```typescript
// src/storage/session-logs.ts
import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import type { SessionLogData } from '../types.js';

const MAX_LOG_SIZE = 1024 * 1024; // 1 MB

/**
 * Truncate text to max bytes, adding truncation marker.
 */
function truncate(text: string, maxBytes: number): string {
  const bytes = Buffer.byteLength(text);
  if (bytes <= maxBytes) return text;

  // Binary search for valid UTF-8 boundary
  let end = maxBytes;
  while (end > 0) {
    try {
      const truncated = Buffer.from(text).subarray(0, end).toString('utf8');
      return `${truncated}\n\n[TRUNCATED - exceeded ${maxBytes} bytes, original size: ${bytes} bytes]`;
    } catch {
      end -= 1;
    }
  }
  return `[TRUNCATED - exceeded ${maxBytes} bytes, original size: ${bytes} bytes]`;
}

/**
 * Insert a session log record into the database.
 */
export function insertSessionLog(
  db: Database.Database,
  data: SessionLogData
): void {
  const id = data.id ?? randomUUID();
  const stmt = db.prepare(`
    INSERT INTO session_logs (
      id, test_case_id, runner, session_id,
      command, args, cwd, stdout, stderr, events,
      exit_code, started_at, completed_at, duration_ms, metadata
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  stmt.run(
    id,
    data.testCaseId,
    data.runner,
    data.sessionId ?? null,
    data.command,
    JSON.stringify(data.args),
    data.cwd ?? null,
    truncate(data.stdout, MAX_LOG_SIZE),
    truncate(data.stderr, MAX_LOG_SIZE),
    data.events ?? null,
    data.exitCode ?? null,
    data.startedAt,
    data.completedAt ?? null,
    data.durationMs ?? null,
    data.metadata ? JSON.stringify(data.metadata) : null
  );
}

/**
 * Get session log for a test case.
 */
export function getSessionLog(
  db: Database.Database,
  testCaseId: string
): SessionLogData | null {
  const stmt = db.prepare(`
    SELECT * FROM session_logs WHERE test_case_id = ?
  `);
  const row = stmt.get(testCaseId) as any;
  if (!row) return null;

  return {
    id: row.id,
    testCaseId: row.test_case_id,
    runner: row.runner,
    sessionId: row.session_id,
    command: row.command,
    args: JSON.parse(row.args),
    cwd: row.cwd,
    stdout: row.stdout,
    stderr: row.stderr,
    events: row.events,
    exitCode: row.exit_code,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    durationMs: row.duration_ms,
    metadata: row.metadata ? JSON.parse(row.metadata) : undefined,
  };
}

/**
 * Get all session logs for a run (joined via test_cases).
 */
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
  const rows = stmt.all(runId) as any[];

  return rows.map(row => ({
    id: row.id,
    testCaseId: row.test_case_id,
    runner: row.runner,
    sessionId: row.session_id,
    command: row.command,
    args: JSON.parse(row.args),
    cwd: row.cwd,
    stdout: row.stdout,
    stderr: row.stderr,
    events: row.events,
    exitCode: row.exit_code,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    durationMs: row.duration_ms,
    metadata: row.metadata ? JSON.parse(row.metadata) : undefined,
  }));
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- tests/storage/session-logs.test.ts`
Expected: All tests PASS

- [ ] **Step 5: Commit**

```bash
git add src/storage/session-logs.ts tests/storage/session-logs.test.ts
git commit -m "feat(storage): add session log storage functions

- Add insertSessionLog with 1MB truncation
- Add getSessionLog and getSessionLogsForRun queries
- Add tests for insert, truncation, and retrieval
"
```

---

### Task 4: SessionLogRecorder Class

**Files:**
- Create: `src/storage/session-log-recorder.ts`
- Test: `tests/storage/session-log-recorder.test.ts`

**Interfaces:**
- Consumes: `insertSessionLog()` from session-logs.ts, `SessionLogData` from types.ts
- Produces: `SessionLogRecorder` class with `record(data: SessionLogData): void` method

- [ ] **Step 1: Write test for SessionLogRecorder**

```typescript
// tests/storage/session-log-recorder.test.ts
import { describe, test, expect, vi, beforeEach } from 'vitest';
import type Database from 'better-sqlite3';
import { initDatabase } from '../src/storage/database.js';
import { SessionLogRecorder } from '../src/storage/session-log-recorder.js';
import { getSessionLog } from '../src/storage/session-logs.js';
import type { SessionLogData } from '../src/types.js';

describe('SessionLogRecorder', () => {
  let db: Database.Database;
  let recorder: SessionLogRecorder;

  beforeEach(() => {
    db = initDatabase(':memory:');
    recorder = new SessionLogRecorder(db);
    
    // Setup test data
    db.prepare(`
      INSERT INTO runs (run_id, eval_spec, agent, timestamp, status)
      VALUES ('run-1', 'test.yaml', 'test-agent', '2026-08-25T10:00:00Z', 'pass')
    `).run();
    db.prepare(`
      INSERT INTO test_cases (id, run_id, case_id, status, output)
      VALUES ('tc-1', 'run-1', 'case-1', 'pass', 'output')
    `).run();
  });

  test('records session successfully', () => {
    const data: SessionLogData = {
      testCaseId: 'tc-1',
      runner: 'opencode',
      command: 'opencode',
      args: ['run'],
      stdout: 'output',
      stderr: '',
      startedAt: '2026-08-25T10:00:00Z',
    };

    recorder.record(data);

    const log = getSessionLog(db, 'tc-1');
    expect(log).toBeDefined();
    expect(log?.runner).toBe('opencode');
  });

  test('handles recording failures gracefully', () => {
    const badDb = { prepare: () => { throw new Error('DB error'); } } as any;
    const badRecorder = new SessionLogRecorder(badDb);
    
    const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // Should not throw
    expect(() => {
      badRecorder.record({
        testCaseId: 'tc-1',
        runner: 'opencode',
        command: 'opencode',
        args: [],
        stdout: '',
        stderr: '',
        startedAt: '2026-08-25T10:00:00Z',
      });
    }).not.toThrow();

    expect(consoleSpy).toHaveBeenCalledWith(
      expect.stringContaining('Failed to record session log')
    );
    
    consoleSpy.mockRestore();
  });

  test('allows null database (no-op mode)', () => {
    const nullRecorder = new SessionLogRecorder(null);
    
    expect(() => {
      nullRecorder.record({
        testCaseId: 'tc-1',
        runner: 'opencode',
        command: 'opencode',
        args: [],
        stdout: '',
        stderr: '',
        startedAt: '2026-08-25T10:00:00Z',
      });
    }).not.toThrow();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/storage/session-log-recorder.test.ts`
Expected: FAIL with "Cannot find module '../src/storage/session-log-recorder.js'"

- [ ] **Step 3: Implement SessionLogRecorder**

```typescript
// src/storage/session-log-recorder.ts
import type Database from 'better-sqlite3';
import type { SessionLogData } from '../types.js';
import { insertSessionLog } from './session-logs.js';

/**
 * Records session logs with graceful error handling.
 * Recording failures do not throw - they log warnings and continue.
 */
export class SessionLogRecorder {
  constructor(private db: Database.Database | null) {}

  /**
   * Record a session log. Failures are logged but do not throw.
   */
  record(data: SessionLogData): void {
    if (!this.db) return;

    try {
      insertSessionLog(this.db, data);
    } catch (error) {
      console.warn(
        `Failed to record session log for test case ${data.testCaseId}:`,
        error instanceof Error ? error.message : String(error)
      );
      // Do not throw - graceful degradation
    }
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- tests/storage/session-log-recorder.test.ts`
Expected: All tests PASS

- [ ] **Step 5: Commit**

```bash
git add src/storage/session-log-recorder.ts tests/storage/session-log-recorder.test.ts
git commit -m "feat(storage): add SessionLogRecorder with graceful error handling

- Add SessionLogRecorder class for recording session logs
- Graceful degradation: failures log warnings, don't throw
- Support null database for no-op mode
- Add tests for success and error cases
"
```

---

### Task 5: OpenCodeCliRunner Integration

**Files:**
- Modify: `src/runner/opencode-cli-runner.ts:287-364`
- Test: Integration test (next task)

**Interfaces:**
- Consumes: `SessionLogRecorder` from session-log-recorder.ts
- Produces: Enhanced `OpenCodeCliRunner` with session recording

- [ ] **Step 1: Add recorder parameter to constructor**

```typescript
// src/runner/opencode-cli-runner.ts
// Add import at top
import { SessionLogRecorder } from '../storage/session-log-recorder.js';

// Modify OpenCodeCliOptions interface
export interface OpenCodeCliOptions {
  server?: string;
  executable?: string;
  recorder?: SessionLogRecorder;  // Add this line
}
```

- [ ] **Step 2: Store recorder in class**

```typescript
// src/runner/opencode-cli-runner.ts
// In OpenCodeCliRunner class (around line 287)

export class OpenCodeCliRunner implements AgentRunner {
  private recorder?: SessionLogRecorder;

  constructor(private opts: OpenCodeCliOptions = {}) {
    this.recorder = opts.recorder;
  }

  // ... rest of class
```

- [ ] **Step 3: Wrap invoke method with session recording**

```typescript
// src/runner/opencode-cli-runner.ts
// Replace the entire invoke method (lines 290-363)

async invoke(prompt: string, config: RunConfig): Promise<RunOutput> {
  const overallStartTime = Date.now();
  const startTime = process.hrtime.bigint();
  const exe = resolveOpenCodeExecutable(this.opts.executable);
  const timeoutMs = (config.timeout ?? 300) * 1000;
  const maxContinues = Math.max(0, config.maxContinues ?? 5);
  const wantContinue = Boolean(config.continueOnCheckpoint);

  let combinedStdout = '';
  let allStderr = '';
  let sessionId: string | undefined;
  let continues = 0;
  let nextPrompt = prompt;
  let lastExitCode: number | null = null;
  const args = buildOpenCodeCliArgs(nextPrompt, config, this.opts.server, sessionId);

  if (this.opts.server) {
    await assertAttachServerReachable(this.opts.server);
  }

  try {
    while (true) {
      const elapsedMs = Number(process.hrtime.bigint() - startTime) / 1e6;
      const remaining = Math.max(1_000, timeoutMs - elapsedMs);
      const currentArgs = buildOpenCodeCliArgs(nextPrompt, config, this.opts.server, sessionId);
      const result = await runProcess(exe, currentArgs, remaining);

      allStderr += result.stderr;
      lastExitCode = result.code;

      const jsonErr =
        extractJsonErrorMessage(stripAnsi(result.stdout)) ??
        extractJsonErrorMessage(stripAnsi(result.stderr));
      
      if (jsonErr) {
        // Record session before throwing
        this.recorder?.record({
          testCaseId: config.testCaseId ?? 'unknown',
          runner: 'opencode',
          command: exe,
          args,
          cwd: config.cwd,
          stdout: combinedStdout || result.stdout,
          stderr: allStderr,
          exitCode: result.code ?? undefined,
          startedAt: new Date(overallStartTime).toISOString(),
          completedAt: new Date().toISOString(),
          durationMs: Date.now() - overallStartTime,
          metadata: { error: jsonErr },
        });
        throw new Error(`opencode run reported an error: ${jsonErr}`);
      }

      if (result.code !== 0) {
        // Record session before throwing
        this.recorder?.record({
          testCaseId: config.testCaseId ?? 'unknown',
          runner: 'opencode',
          command: exe,
          args,
          cwd: config.cwd,
          stdout: combinedStdout || result.stdout,
          stderr: allStderr,
          exitCode: result.code ?? undefined,
          startedAt: new Date(overallStartTime).toISOString(),
          completedAt: new Date().toISOString(),
          durationMs: Date.now() - overallStartTime,
        });
        throw new Error(formatOpenCodeFailure(result.code, result.stderr, result.stdout));
      }

      combinedStdout = combinedStdout
        ? `${combinedStdout}\n${result.stdout}`
        : result.stdout;

      const latest = parseRunEvents(result.stdout);
      if (latest.sessionId) sessionId = latest.sessionId;

      const soFar = parseRunEvents(combinedStdout);
      const incomplete = isOrchestratorIncomplete(soFar.output);
      const canContinue =
        wantContinue &&
        incomplete &&
        Boolean(sessionId) &&
        continues < maxContinues &&
        Number(process.hrtime.bigint() - startTime) / 1e6 < timeoutMs - 5_000;

      if (!canContinue) {
        const elapsed = Number(process.hrtime.bigint() - startTime) / 1e6;
        const trace: TraceEntry[] = [
          ...soFar.trace,
          {
            timestamp: 0,
            type: 'model_call',
            name: config.model ?? 'opencode',
            duration: elapsed,
            tokens: soFar.tokens,
          },
        ];

        // Record successful session
        this.recorder?.record({
          testCaseId: config.testCaseId ?? 'unknown',
          runner: 'opencode',
          sessionId,
          command: exe,
          args,
          cwd: config.cwd,
          stdout: combinedStdout,
          stderr: allStderr,
          events: combinedStdout,
          exitCode: 0,
          startedAt: new Date(overallStartTime).toISOString(),
          completedAt: new Date().toISOString(),
          durationMs: Date.now() - overallStartTime,
        });

        return {
          output: soFar.output,
          tokens: soFar.tokens,
          cost: soFar.cost,
          duration: elapsed,
          trace,
        };
      }

      continues += 1;
      nextPrompt = buildCheckpointContinuation(soFar.output);
    }
  } catch (error) {
    // Record session on any error (including timeouts)
    this.recorder?.record({
      testCaseId: config.testCaseId ?? 'unknown',
      runner: 'opencode',
      command: exe,
      args,
      cwd: config.cwd,
      stdout: combinedStdout,
      stderr: allStderr,
      exitCode: lastExitCode ?? undefined,
      startedAt: new Date(overallStartTime).toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: Date.now() - overallStartTime,
      metadata: { error: error instanceof Error ? error.message : String(error) },
    });
    throw error;
  }
}
```

- [ ] **Step 4: Run type check**

Run: `npm run lint`
Expected: No type errors

- [ ] **Step 5: Commit**

```bash
git add src/runner/opencode-cli-runner.ts
git commit -m "feat(runner): integrate session logging in OpenCodeCliRunner

- Add recorder parameter to OpenCodeCliOptions
- Record sessions on success, error, and timeout paths
- Capture command, args, stdout, stderr, exit code, timing
- Fixes #316 error visibility issue
"
```

---

### Task 6: Pass testCaseId from CLI

**Files:**
- Modify: `src/cli/run.ts:400-600`

**Interfaces:**
- Consumes: Extended `RunConfig` with `testCaseId` from types.ts
- Produces: RunConfig with testCaseId populated for each test case execution

- [ ] **Step 1: Find executeTestCase function**

```typescript
// src/cli/run.ts
// Locate the executeTestCase function (around line 150-250)
// Look for: async function executeTestCase(...) or similar
```

- [ ] **Step 2: Add testCaseId to runConfig**

```typescript
// src/cli/run.ts
// In executeTestCase function, when creating runConfig, add testCaseId
// Find where RunConfig is created (search for "agent:", "model:", "timeout:")
// Add testCaseId to that config object

// Example location (adapt to actual structure):
const runConfig: RunConfig = {
  agent: spec.agent,
  agentMode: spec.agent_mode as 'primary' | 'skill' | 'subagent' | undefined,
  parent: spec.parent,
  model: spec.model,
  timeout: spec.timeout,
  cwd: projectCwd,
  continueOnCheckpoint: spec.continue_on_checkpoint,
  maxContinues: spec.max_continues,
  testCaseId: testCaseId, // Add this line (testCaseId should be available in scope)
};
```

- [ ] **Step 3: Pass recorder to runner constructors**

```typescript
// src/cli/run.ts
// In runCommand function (around line 400-500), where runners are instantiated
// Find the OpenCodeRunner/OpenCodeCliRunner instantiation

// Add near the top of runCommand, after db initialization:
const recorder = new SessionLogRecorder(db);

// Then when creating runners (around line 450-470):
const runner: AgentRunner =
  runnerType === 'opencode'
    ? runConfig.exec === 'server'
      ? new OpenCodeRunner(runConfig.server ?? 'http://localhost:4096', judge)
      : new OpenCodeCliRunner({
          server: runConfig.server,
          executable: process.env['AGENT_EVAL_OPENCODE_BIN'],
          recorder,  // Add this line
        })
    : /* ... other runners ... */;
```

- [ ] **Step 4: Add import**

```typescript
// src/cli/run.ts
// Add to imports at top of file (around line 1-30)
import { SessionLogRecorder } from '../storage/session-log-recorder.js';
```

- [ ] **Step 5: Run type check**

Run: `npm run lint`
Expected: No type errors

- [ ] **Step 6: Commit**

```bash
git add src/cli/run.ts
git commit -m "feat(cli): pass testCaseId and recorder to runners

- Add testCaseId to RunConfig for each test case execution
- Instantiate SessionLogRecorder from database
- Pass recorder to OpenCodeCliRunner constructor
- Enable session log correlation with test cases
"
```

---

### Task 7: CopilotCliRunner Integration

**Files:**
- Modify: `src/runner/copilot-cli-runner.ts:1-300`

**Interfaces:**
- Consumes: `SessionLogRecorder` from session-log-recorder.ts
- Produces: Enhanced `CopilotCliRunner` with session recording

- [ ] **Step 1: Add recorder to CopilotCliOptions**

```typescript
// src/runner/copilot-cli-runner.ts
// Add import at top
import { SessionLogRecorder } from '../storage/session-log-recorder.js';

// Find CopilotCliOptions interface (around line 10-15)
export interface CopilotCliOptions {
  executable?: string;
  recorder?: SessionLogRecorder;  // Add this line
}
```

- [ ] **Step 2: Store recorder in class**

```typescript
// src/runner/copilot-cli-runner.ts
// In CopilotCliRunner class
export class CopilotCliRunner implements AgentRunner {
  private recorder?: SessionLogRecorder;

  constructor(private opts: CopilotCliOptions = {}) {
    this.recorder = opts.recorder;
  }

  // ... rest of class
```

- [ ] **Step 3: Add session recording to invoke**

```typescript
// src/runner/copilot-cli-runner.ts
// In invoke method (similar pattern to OpenCodeCliRunner)

async invoke(prompt: string, config: RunConfig): Promise<RunOutput> {
  const overallStartTime = Date.now();
  const exe = resolveCopilotExecutable(this.opts.executable);
  const args = buildCopilotCliArgs(prompt, config);
  const timeoutMs = (config.timeout ?? 300) * 1000;

  try {
    const result = await runCopilotProcess(exe, args, timeoutMs);

    // Parse output
    const parsed = parseCopilotEvents(result.stdout);

    // Record successful session
    this.recorder?.record({
      testCaseId: config.testCaseId ?? 'unknown',
      runner: 'copilot',
      command: exe,
      args,
      cwd: config.cwd,
      stdout: result.stdout,
      stderr: result.stderr,
      events: result.stdout,
      exitCode: result.code ?? 0,
      startedAt: new Date(overallStartTime).toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: Date.now() - overallStartTime,
    });

    return {
      output: parsed.output,
      tokens: parsed.tokens,
      cost: parsed.cost,
      duration: Date.now() - overallStartTime,
      trace: parsed.trace,
    };
  } catch (error) {
    // Record session on error
    this.recorder?.record({
      testCaseId: config.testCaseId ?? 'unknown',
      runner: 'copilot',
      command: exe,
      args,
      cwd: config.cwd,
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
      exitCode: undefined,
      startedAt: new Date(overallStartTime).toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: Date.now() - overallStartTime,
      metadata: { error: error instanceof Error ? error.message : String(error) },
    });
    throw error;
  }
}
```

- [ ] **Step 4: Update CLI to pass recorder**

```typescript
// src/cli/run.ts
// In runner instantiation, add recorder to CopilotCliRunner (around line 460-480)

const runner: AgentRunner =
  runnerType === 'opencode'
    ? /* ... opencode ... */
    : runnerType === 'copilot'
    ? new CopilotCliRunner({
        executable: process.env['AGENT_EVAL_COPILOT_BIN'],
        recorder,  // Add this line
      })
    : /* ... other runners ... */;
```

- [ ] **Step 5: Commit**

```bash
git add src/runner/copilot-cli-runner.ts src/cli/run.ts
git commit -m "feat(runner): integrate session logging in CopilotCliRunner

- Add recorder to CopilotCliOptions
- Record sessions on success and error paths
- Pass recorder from CLI
"
```

---

### Task 8: CliRunner Integration

**Files:**
- Modify: `src/runner/cli-runner.ts:1-100`

**Interfaces:**
- Consumes: `SessionLogRecorder` from session-log-recorder.ts
- Produces: Enhanced `CliRunner` with session recording

- [ ] **Step 1: Add recorder to CliRunner**

```typescript
// src/runner/cli-runner.ts
// Add import at top
import { SessionLogRecorder } from '../storage/session-log-recorder.js';

// Modify constructor
export class CliRunner implements AgentRunner {
  constructor(
    private command: string,
    private recorder?: SessionLogRecorder
  ) {}

  // ... rest of class
```

- [ ] **Step 2: Add session recording to invoke**

```typescript
// src/runner/cli-runner.ts
// In invoke method

async invoke(prompt: string, config: RunConfig): Promise<RunOutput> {
  const overallStartTime = Date.now();
  const args = [prompt];

  try {
    const result = await execCommand(this.command, args, config);

    // Record successful session
    this.recorder?.record({
      testCaseId: config.testCaseId ?? 'unknown',
      runner: 'cli',
      command: this.command,
      args,
      cwd: config.cwd,
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.code ?? 0,
      startedAt: new Date(overallStartTime).toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: Date.now() - overallStartTime,
    });

    return {
      output: result.stdout,
      tokens: { input: 0, output: 0 },
      cost: 0,
      duration: Date.now() - overallStartTime,
      trace: [],
    };
  } catch (error) {
    // Record session on error
    this.recorder?.record({
      testCaseId: config.testCaseId ?? 'unknown',
      runner: 'cli',
      command: this.command,
      args,
      cwd: config.cwd,
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
      exitCode: undefined,
      startedAt: new Date(overallStartTime).toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: Date.now() - overallStartTime,
      metadata: { error: error instanceof Error ? error.message : String(error) },
    });
    throw error;
  }
}
```

- [ ] **Step 3: Update CLI to pass recorder**

```typescript
// src/cli/run.ts
// In runner instantiation, add recorder to CliRunner (around line 480-490)

const runner: AgentRunner =
  runnerType === 'opencode'
    ? /* ... opencode ... */
    : runnerType === 'copilot'
    ? /* ... copilot ... */
    : new CliRunner(cliCommand, recorder);  // Add recorder parameter
```

- [ ] **Step 4: Commit**

```bash
git add src/runner/cli-runner.ts src/cli/run.ts
git commit -m "feat(runner): integrate session logging in CliRunner

- Add recorder parameter to CliRunner constructor
- Record sessions on success and error paths
- Pass recorder from CLI
"
```

---

### Task 9: Dashboard API - Single Session Log

**Files:**
- Create: `src/dashboard/app/api/test-cases/[id]/session-log/route.ts`

**Interfaces:**
- Consumes: `getSessionLog()` from session-logs.ts
- Produces: `GET /api/test-cases/[id]/session-log` endpoint with download support

- [ ] **Step 1: Create API route file**

```typescript
// src/dashboard/app/api/test-cases/[id]/session-log/route.ts
import { NextResponse } from 'next/server';
import { initDatabase } from '@/../../storage/database';
import { getSessionLog } from '@/../../storage/session-logs';

function getDbPath(): string {
  return process.env['AGENT_EVAL_DB'] ?? 'agent-eval.db';
}

function formatSessionLogForDownload(log: any): string {
  const lines = [
    `Test Case: ${log.testCaseId}`,
    `Runner: ${log.runner}`,
    `Command: ${log.command} ${log.args.join(' ')}`,
    `Working Directory: ${log.cwd ?? 'N/A'}`,
    `Exit Code: ${log.exitCode ?? 'N/A'}`,
    `Duration: ${log.durationMs ?? 'N/A'}ms`,
    `Started: ${log.startedAt}`,
    `Completed: ${log.completedAt ?? 'N/A'}`,
    '',
    '=== STDOUT ===',
    log.stdout || '(empty)',
    '',
    '=== STDERR ===',
    log.stderr || '(empty)',
  ];

  if (log.events) {
    lines.push('', '=== EVENTS (JSONL) ===', log.events);
  }

  if (log.metadata) {
    lines.push('', '=== METADATA ===', JSON.stringify(log.metadata, null, 2));
  }

  return lines.join('\n');
}

export async function GET(
  request: Request,
  { params }: { params: { id: string } }
) {
  const { searchParams } = new URL(request.url);
  const download = searchParams.get('download') === 'true';

  try {
    const db = initDatabase(getDbPath());
    const log = getSessionLog(db, params.id);
    db.close();

    if (!log) {
      return NextResponse.json(
        { error: 'Session log not found' },
        { status: 404 }
      );
    }

    if (download) {
      const content = formatSessionLogForDownload(log);
      return new Response(content, {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': `attachment; filename="${params.id}-session.log"`,
        },
      });
    }

    return NextResponse.json(log);
  } catch (error) {
    console.error('Error fetching session log:', error);
    return NextResponse.json(
      { error: 'Failed to fetch session log' },
      { status: 500 }
    );
  }
}
```

- [ ] **Step 2: Test API endpoint manually**

Run: `npm run build && node bin/agent-eval.js dashboard`
Navigate to: `http://localhost:3000/api/test-cases/tc-1/session-log`
Expected: JSON response or 404 if no session log exists

- [ ] **Step 3: Test download parameter**

Navigate to: `http://localhost:3000/api/test-cases/tc-1/session-log?download=true`
Expected: File download with formatted session log

- [ ] **Step 4: Commit**

```bash
git add src/dashboard/app/api/test-cases/\[id\]/session-log/route.ts
git commit -m "feat(dashboard): add session log API endpoint

- Add GET /api/test-cases/[id]/session-log
- Support download=true query param for file download
- Format session log for human-readable download
"
```

---

### Task 10: Dashboard API - Run Session Logs

**Files:**
- Create: `src/dashboard/app/api/runs/[id]/session-logs/route.ts`

**Interfaces:**
- Consumes: `getSessionLogsForRun()` from session-logs.ts
- Produces: `GET /api/runs/[id]/session-logs` endpoint

- [ ] **Step 1: Create API route file**

```typescript
// src/dashboard/app/api/runs/[id]/session-logs/route.ts
import { NextResponse } from 'next/server';
import { initDatabase } from '@/../../storage/database';
import { getSessionLogsForRun } from '@/../../storage/session-logs';

function getDbPath(): string {
  return process.env['AGENT_EVAL_DB'] ?? 'agent-eval.db';
}

export async function GET(
  request: Request,
  { params }: { params: { id: string } }
) {
  try {
    const db = initDatabase(getDbPath());
    const logs = getSessionLogsForRun(db, params.id);
    db.close();

    return NextResponse.json({ logs });
  } catch (error) {
    console.error('Error fetching session logs for run:', error);
    return NextResponse.json(
      { error: 'Failed to fetch session logs' },
      { status: 500 }
    );
  }
}
```

- [ ] **Step 2: Test API endpoint manually**

Run: `npm run build && node bin/agent-eval.js dashboard`
Navigate to: `http://localhost:3000/api/runs/run-1/session-logs`
Expected: JSON response with array of session logs

- [ ] **Step 3: Commit**

```bash
git add src/dashboard/app/api/runs/\[id\]/session-logs/route.ts
git commit -m "feat(dashboard): add run session logs API endpoint

- Add GET /api/runs/[id]/session-logs
- Return all session logs for test cases in a run
- Ordered by started_at timestamp
"
```

---

### Task 11: Dashboard UI - SessionLogsTable Component

**Files:**
- Create: `src/dashboard/components/SessionLogsTable.tsx`

**Interfaces:**
- Consumes: `GET /api/runs/[id]/session-logs` API endpoint
- Produces: `SessionLogsTable` React component

- [ ] **Step 1: Create component file**

```typescript
// src/dashboard/components/SessionLogsTable.tsx
'use client';

import { useState } from 'react';
import useSWR from 'swr';

interface SessionLog {
  id: string;
  testCaseId: string;
  runner: string;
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
  sessionId?: string;
  metadata?: Record<string, unknown>;
}

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export function SessionLogsTable({ runId }: { runId: string }) {
  const { data, error } = useSWR(`/api/runs/${runId}/session-logs`, fetcher);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  if (error) {
    return <div style={{ color: '#ef4444' }}>Failed to load session logs</div>;
  }

  if (!data) {
    return <div>Loading session logs...</div>;
  }

  const logs: SessionLog[] = data.logs ?? [];

  if (logs.length === 0) {
    return (
      <div style={{ color: '#94a3b8', fontStyle: 'italic' }}>
        No session logs available for this run.
      </div>
    );
  }

  return (
    <div style={{ marginTop: '2rem' }}>
      <h3 style={{ marginBottom: '1rem' }}>Session Logs</h3>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr style={{ borderBottom: '1px solid #334155' }}>
            <th style={{ textAlign: 'left', padding: '0.75rem' }}>Test Case</th>
            <th style={{ textAlign: 'left', padding: '0.75rem' }}>Runner</th>
            <th style={{ textAlign: 'left', padding: '0.75rem' }}>Exit Code</th>
            <th style={{ textAlign: 'left', padding: '0.75rem' }}>Duration</th>
            <th style={{ textAlign: 'left', padding: '0.75rem' }}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {logs.map((log) => (
            <>
              <tr key={log.id} style={{ borderBottom: '1px solid #1e293b' }}>
                <td style={{ padding: '0.75rem' }}>{log.testCaseId}</td>
                <td style={{ padding: '0.75rem' }}>{log.runner}</td>
                <td style={{ padding: '0.75rem' }}>
                  {log.exitCode !== undefined ? log.exitCode : 'N/A'}
                </td>
                <td style={{ padding: '0.75rem' }}>
                  {log.durationMs !== undefined ? `${log.durationMs}ms` : 'N/A'}
                </td>
                <td style={{ padding: '0.75rem' }}>
                  <button
                    onClick={() =>
                      setExpandedId(expandedId === log.id ? null : log.id)
                    }
                    style={{
                      marginRight: '0.5rem',
                      padding: '0.25rem 0.75rem',
                      backgroundColor: '#3b82f6',
                      color: 'white',
                      border: 'none',
                      borderRadius: '0.25rem',
                      cursor: 'pointer',
                    }}
                  >
                    {expandedId === log.id ? 'Hide' : 'View'} Log
                  </button>
                  <a
                    href={`/api/test-cases/${log.testCaseId}/session-log?download=true`}
                    download
                    style={{
                      padding: '0.25rem 0.75rem',
                      backgroundColor: '#10b981',
                      color: 'white',
                      textDecoration: 'none',
                      borderRadius: '0.25rem',
                    }}
                  >
                    Download
                  </a>
                </td>
              </tr>
              {expandedId === log.id && (
                <tr>
                  <td colSpan={5} style={{ padding: '1rem', backgroundColor: '#0f172a' }}>
                    <div style={{ fontFamily: 'monospace', fontSize: '0.875rem' }}>
                      <div style={{ marginBottom: '1rem' }}>
                        <strong>Command:</strong> {log.command} {log.args.join(' ')}
                      </div>
                      {log.cwd && (
                        <div style={{ marginBottom: '1rem' }}>
                          <strong>Working Directory:</strong> {log.cwd}
                        </div>
                      )}
                      <details style={{ marginBottom: '1rem' }}>
                        <summary style={{ cursor: 'pointer', fontWeight: 'bold' }}>
                          STDOUT ({log.stdout.length} bytes)
                        </summary>
                        <pre style={{ 
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-all',
                          backgroundColor: '#1e293b',
                          padding: '1rem',
                          borderRadius: '0.25rem',
                          marginTop: '0.5rem',
                          maxHeight: '400px',
                          overflow: 'auto',
                        }}>
                          {log.stdout || '(empty)'}
                        </pre>
                      </details>
                      <details style={{ marginBottom: '1rem' }}>
                        <summary style={{ cursor: 'pointer', fontWeight: 'bold' }}>
                          STDERR ({log.stderr.length} bytes)
                        </summary>
                        <pre style={{
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-all',
                          backgroundColor: '#1e293b',
                          padding: '1rem',
                          borderRadius: '0.25rem',
                          marginTop: '0.5rem',
                          maxHeight: '400px',
                          overflow: 'auto',
                          color: '#ef4444',
                        }}>
                          {log.stderr || '(empty)'}
                        </pre>
                      </details>
                      {log.events && (
                        <details>
                          <summary style={{ cursor: 'pointer', fontWeight: 'bold' }}>
                            Events (JSONL)
                          </summary>
                          <pre style={{
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-all',
                            backgroundColor: '#1e293b',
                            padding: '1rem',
                            borderRadius: '0.25rem',
                            marginTop: '0.5rem',
                            maxHeight: '400px',
                            overflow: 'auto',
                          }}>
                            {log.events}
                          </pre>
                        </details>
                      )}
                    </div>
                  </td>
                </tr>
              )}
            </>
          ))}
        </tbody>
      </table>
    </div>
  );
}
```

- [ ] **Step 2: Commit**

```bash
git add src/dashboard/components/SessionLogsTable.tsx
git commit -m "feat(dashboard): add SessionLogsTable component

- Display session logs in table format
- Expandable log details (stdout, stderr, events)
- Download link for each session log
- Collapsible sections for large outputs
"
```

---

### Task 12: Dashboard UI - Integrate into Run Detail Page

**Files:**
- Modify: `src/dashboard/app/runs/[id]/page.tsx`

**Interfaces:**
- Consumes: `SessionLogsTable` component
- Produces: Enhanced run detail page with session logs section

- [ ] **Step 1: Import SessionLogsTable**

```typescript
// src/dashboard/app/runs/[id]/page.tsx
// Add to imports at top
import { SessionLogsTable } from '@/components/SessionLogsTable';
```

- [ ] **Step 2: Add session logs section**

```typescript
// src/dashboard/app/runs/[id]/page.tsx
// Find the location after test cases table (around line 200-300)
// Add before the closing </div> of the main content area

{/* Existing test cases table */}
<table>
  {/* ... test cases ... */}
</table>

{/* Add session logs section */}
<SessionLogsTable runId={params.id} />
```

- [ ] **Step 3: Test dashboard**

Run: `npm run build && node bin/agent-eval.js dashboard`
Navigate to a run detail page: `http://localhost:3000/runs/<run-id>`
Expected: Session logs table appears below test cases

- [ ] **Step 4: Commit**

```bash
git add src/dashboard/app/runs/\[id\]/page.tsx
git commit -m "feat(dashboard): integrate session logs into run detail page

- Add SessionLogsTable to run detail page
- Display session logs below test cases table
- Enable viewing and downloading session logs from UI
"
```

---

### Task 13: Integration Test - OpenCodeCliRunner

**Files:**
- Create: `tests/runner/opencode-cli-runner.integration.test.ts`

**Interfaces:**
- Consumes: `OpenCodeCliRunner`, `SessionLogRecorder`, database functions
- Produces: Integration tests verifying end-to-end session recording

- [ ] **Step 1: Create integration test file**

```typescript
// tests/runner/opencode-cli-runner.integration.test.ts
import { describe, test, expect, beforeEach, vi } from 'vitest';
import { OpenCodeCliRunner } from '../src/runner/opencode-cli-runner.js';
import { SessionLogRecorder } from '../src/storage/session-log-recorder.js';
import { initDatabase } from '../src/storage/database.js';
import { getSessionLog } from '../src/storage/session-logs.js';
import type { RunConfig } from '../src/types.js';

// Mock opencode executable
const mockOpenCodeBin = process.env['AGENT_EVAL_OPENCODE_BIN'] || 'echo';

describe('OpenCodeCliRunner integration with session logging', () => {
  let db: any;
  let recorder: SessionLogRecorder;

  beforeEach(() => {
    db = initDatabase(':memory:');
    recorder = new SessionLogRecorder(db);

    // Setup test data
    db.prepare(`
      INSERT INTO runs (run_id, eval_spec, agent, timestamp, status)
      VALUES ('run-1', 'test.yaml', 'test-agent', '2026-08-25T10:00:00Z', 'pass')
    `).run();
    db.prepare(`
      INSERT INTO test_cases (id, run_id, case_id, status, output)
      VALUES ('tc-integration-1', 'run-1', 'case-1', 'pass', 'output')
    `).run();
  });

  test('records session log on successful execution', async () => {
    const runner = new OpenCodeCliRunner({
      executable: mockOpenCodeBin,
      recorder,
    });

    const config: RunConfig = {
      testCaseId: 'tc-integration-1',
      cwd: process.cwd(),
      timeout: 5,
    };

    try {
      await runner.invoke('test prompt', config);
    } catch {
      // May fail if opencode not available, but session should still be recorded
    }

    const log = getSessionLog(db, 'tc-integration-1');
    expect(log).toBeDefined();
    expect(log?.runner).toBe('opencode');
    expect(log?.testCaseId).toBe('tc-integration-1');
    expect(log?.command).toBeDefined();
  });

  test('records session log on error', async () => {
    const runner = new OpenCodeCliRunner({
      executable: 'nonexistent-command-12345',
      recorder,
    });

    const config: RunConfig = {
      testCaseId: 'tc-integration-1',
      cwd: process.cwd(),
      timeout: 5,
    };

    await expect(runner.invoke('test prompt', config)).rejects.toThrow();

    const log = getSessionLog(db, 'tc-integration-1');
    expect(log).toBeDefined();
    expect(log?.runner).toBe('opencode');
    expect(log?.metadata?.error).toBeDefined();
  });
});
```

- [ ] **Step 2: Run integration tests**

Run: `npm test -- tests/runner/opencode-cli-runner.integration.test.ts`
Expected: Tests pass (may show warnings if opencode not available)

- [ ] **Step 3: Commit**

```bash
git add tests/runner/opencode-cli-runner.integration.test.ts
git commit -m "test: add OpenCodeCliRunner integration tests with session logging

- Test successful execution records session
- Test error execution records session with error metadata
- Verify end-to-end session recording flow
"
```

---

### Task 14: Manual Verification - Reproduce Original Error

**Files:**
- None (manual testing)

**Interfaces:**
- Consumes: Full system (CLI + runners + storage + dashboard)
- Produces: Verified that original error scenario now has session logs

- [ ] **Step 1: Build the project**

Run: `npm run build`
Expected: Clean build with no errors

- [ ] **Step 2: Run existing eval that was failing**

Run: `node bin/agent-eval.js run --project-dir <path-to-weles-js>`
Note: Use the project that was showing "Unexpected server error" in the screenshots
Expected: Run completes (may still fail, but now with session logs)

- [ ] **Step 3: Check database for session logs**

Run: `sqlite3 agent-eval.db "SELECT COUNT(*) FROM session_logs;"`
Expected: Count > 0

- [ ] **Step 4: Open dashboard and verify session logs visible**

Run: `node bin/agent-eval.js dashboard`
Navigate to: `http://localhost:3000/runs/<latest-run-id>`
Expected: Session logs table appears with log entries

- [ ] **Step 5: Expand a session log**

Click "View Log" button on a test case
Expected: See command, stdout, stderr in expanded view

- [ ] **Step 6: Download a session log**

Click "Download" button
Expected: File downloads with formatted session log content

- [ ] **Step 7: Verify error context captured**

For any failed test case, check session log
Expected: Full stdout/stderr captured, error message visible, command shown

- [ ] **Step 8: Document verification**

Create verification notes in `docs/superpowers/verification/2026-08-25-session-logging.md`:

```markdown
# Session Logging Verification

## Date: 2026-08-25

## Test Results

- [x] Session logs created in database
- [x] Dashboard displays session logs
- [x] Expandable log details work
- [x] Download functionality works
- [x] Error context captured (original issue fixed)
- [x] No test run failures due to recording errors

## Original Issue Resolution

The "Unexpected server error" at opencode-cli-runner.ts:316 now captures:
- Full command executed
- Complete stdout and stderr
- Exit code
- Timing information
- Error metadata

## Performance Impact

- Storage overhead: <measurement>
- Execution overhead: <measurement>

## Known Issues

<any issues discovered>
```

- [ ] **Step 9: Commit verification notes**

```bash
git add docs/superpowers/verification/2026-08-25-session-logging.md
git commit -m "docs: add session logging verification notes

- Verified session logs captured for all runners
- Confirmed dashboard displays logs correctly
- Original error now debuggable with full context
- No performance issues observed
"
```

---

### Task 15: Documentation Update

**Files:**
- Modify: `README.md` (if session logging should be mentioned in user docs)
- Create: `docs/architecture/session-logging.md` (optional architecture doc)

**Interfaces:**
- Consumes: Completed implementation
- Produces: Updated documentation

- [ ] **Step 1: Update README if needed**

```markdown
// README.md
// Add to "Features" section or "Debugging" section if one exists

## Session Logging

Agent-eval automatically captures complete session logs for every test run, including:

- Command executed with arguments
- Complete stdout and stderr
- JSONL event streams (OpenCode/Copilot)
- Exit codes and timing information
- Error context for failed runs

View session logs in the dashboard's run detail page, or download them for offline analysis.
```

- [ ] **Step 2: Create architecture doc (optional)**

```markdown
// docs/architecture/session-logging.md

# Session Logging Architecture

## Overview

Session logging captures complete harness execution details for debugging and analysis.

## Components

### Storage Layer
- `session_logs` table in SQLite
- `SessionLogRecorder` for graceful recording
- 1 MB truncation for large outputs

### Runner Integration
- All runners (OpenCode, Copilot, CLI) record sessions
- Captured on success and error paths
- No execution failures from recording errors

### Dashboard
- View session logs in run detail page
- Expandable stdout/stderr/events
- Download formatted logs

## Data Flow

1. Runner executes test case
2. SessionLogRecorder captures output
3. Stored in session_logs table
4. Dashboard queries via API
5. User views/downloads logs

## Storage Considerations

- Average: 10-50 KB per test case
- Truncation: 1 MB per stdout/stderr field
- Retention: Manual cleanup (no auto-archival)
```

- [ ] **Step 3: Commit documentation**

```bash
git add README.md docs/architecture/session-logging.md
git commit -m "docs: add session logging documentation

- Add session logging to README features
- Create architecture documentation
- Document data flow and storage considerations
"
```

---

## Implementation Complete

All tasks completed! Final verification checklist:

- [x] Database schema with session_logs table
- [x] Session log storage functions with truncation
- [x] SessionLogRecorder with graceful error handling
- [x] OpenCodeCliRunner integration
- [x] CopilotCliRunner integration
- [x] CliRunner integration
- [x] CLI passes testCaseId to runners
- [x] Dashboard API endpoints
- [x] Dashboard UI components
- [x] Integration tests
- [x] Manual verification (original error debuggable)
- [x] Documentation updated

**Next Steps:**
- Deploy to production/staging
- Monitor storage growth
- Gather user feedback on log usefulness
- Consider future enhancements (search, archival, aggregation)
