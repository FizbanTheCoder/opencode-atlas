import { randomUUID } from 'node:crypto';
import type { SessionLogData } from '../types.js';

/**
 * Duck-typed better-sqlite3 handle.
 *
 * Do not `import type` from `better-sqlite3`. Dashboard CI runs
 * `npx tsc --noEmit` in `src/dashboard` after installing only that
 * package's deps; TypeScript still typechecks this file via the API
 * routes and resolves modules from the repo root, where `node_modules`
 * is absent in that job.
 */
type SqliteDatabase = {
  prepare(sql: string): {
    run(...params: unknown[]): unknown;
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown;
  };
};

const MAX_LOG_SIZE = 1024 * 1024; // 1 MB

/**
 * Truncate text to fit within maxBytes, preserving valid UTF-8.
 * Appends a truncation marker when content is cut.
 */
function truncate(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= maxBytes) return text;

  // Binary-search for the largest valid UTF-8 boundary ≤ maxBytes.
  // Buffer.toString('utf8') silently replaces broken trailing bytes with U+FFFD,
  // so we step back from the cut point until we land on a valid char start.
  let end = maxBytes;
  // A UTF-8 continuation byte has the pattern 10xxxxxx (0x80..0xBF).
  // Walk back past any continuation bytes to the lead byte of the char.
  while (end > 0 && buf.length > end && (buf[end]! & 0xc0) === 0x80) {
    end--;
  }
  // `end` now sits on a lead byte (or 0). The char starting at `end` may be
  // multi-byte and extend past maxBytes — drop it entirely.
  const truncated = buf.subarray(0, end).toString('utf8');
  return `${truncated}\n\n[TRUNCATED - exceeded ${maxBytes} bytes, original size: ${buf.length} bytes]`;
}

/** Row shape returned by better-sqlite3 for session_logs. */
interface SessionLogRow {
  id: string;
  test_case_id: string;
  runner: string;
  session_id: string | null;
  command: string;
  args: string;
  cwd: string | null;
  stdout: string;
  stderr: string;
  events: string | null;
  exit_code: number | null;
  started_at: string;
  completed_at: string | null;
  duration_ms: number | null;
  metadata: string | null;
}

/** Map a raw DB row to a SessionLogData object, parsing JSON fields. */
function rowToData(row: SessionLogRow): SessionLogData {
  return {
    id: row.id,
    testCaseId: row.test_case_id,
    runner: row.runner,
    sessionId: row.session_id ?? undefined,
    command: row.command,
    args: JSON.parse(row.args) as string[],
    cwd: row.cwd ?? undefined,
    stdout: row.stdout,
    stderr: row.stderr,
    events: row.events ?? undefined,
    exitCode: row.exit_code ?? undefined,
    startedAt: row.started_at,
    completedAt: row.completed_at ?? undefined,
    durationMs: row.duration_ms ?? undefined,
    metadata: row.metadata ? (JSON.parse(row.metadata) as Record<string, unknown>) : undefined,
  };
}

/**
 * Insert a session log record into the database.
 * stdout and stderr are truncated to MAX_LOG_SIZE (1 MB) with UTF-8 safety.
 */
export function insertSessionLog(
  db: SqliteDatabase,
  data: SessionLogData,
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
    data.metadata ? JSON.stringify(data.metadata) : null,
  );
}

/**
 * Get the session log for a specific test case.
 * Returns null if no log exists for the given testCaseId.
 */
export function getSessionLog(
  db: SqliteDatabase,
  testCaseId: string,
): SessionLogData | null {
  const row = db.prepare(
    'SELECT * FROM session_logs WHERE test_case_id = ?',
  ).get(testCaseId) as SessionLogRow | undefined;

  if (!row) return null;
  return rowToData(row);
}

/**
 * Get all session logs for a run, joined via test_cases.
 * Results are ordered by started_at ascending.
 */
export function getSessionLogsForRun(
  db: SqliteDatabase,
  runId: string,
): SessionLogData[] {
  const rows = db.prepare(`
    SELECT sl.* FROM session_logs sl
    INNER JOIN test_cases tc ON sl.test_case_id = tc.id
    WHERE tc.run_id = ?
    ORDER BY sl.started_at
  `).all(runId) as SessionLogRow[];

  return rows.map(rowToData);
}
