import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import type Database from 'better-sqlite3';
import { initDatabase } from '../../src/storage/database.js';
import { insertSessionLog, getSessionLog, getSessionLogsForRun } from '../../src/storage/session-logs.js';
import type { SessionLogData } from '../../src/types.js';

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

  // Close the handle after every test: a Database left open when the vitest worker exits makes better-sqlite3 run
  // Statement destructors during Node's environment teardown — seen as a native abort ("Assertion failed: (env) !=
  // nullptr", ERR_IPC_CHANNEL_CLOSED) on Windows / Node 24 in CI, 2026-10-01.
  afterEach(() => {
    db.close();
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

    const row = db.prepare('SELECT * FROM session_logs WHERE test_case_id = ?').get('tc-1') as { runner: string; command: string; stdout: string };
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

  test('truncates large stderr', () => {
    const largeErr = 'e'.repeat(2 * 1024 * 1024);
    const data: SessionLogData = {
      testCaseId: 'tc-1',
      runner: 'opencode',
      command: 'opencode',
      args: [],
      stdout: '',
      stderr: largeErr,
      startedAt: '2026-08-25T10:00:00Z',
    };

    insertSessionLog(db, data);

    const row = db.prepare('SELECT stderr FROM session_logs WHERE test_case_id = ?').get('tc-1') as { stderr: string };
    expect(row.stderr.length).toBeLessThan(largeErr.length);
    expect(row.stderr).toContain('[TRUNCATED');
  });

  test('truncation handles multi-byte UTF-8 safely', () => {
    // Each emoji is 4 bytes; fill close to 1MB boundary with multi-byte chars
    const emoji = '🎉';
    const count = Math.ceil((1024 * 1024 + 100) / Buffer.byteLength(emoji));
    const largeUtf8 = emoji.repeat(count);
    const data: SessionLogData = {
      testCaseId: 'tc-1',
      runner: 'opencode',
      command: 'opencode',
      args: [],
      stdout: largeUtf8,
      stderr: '',
      startedAt: '2026-08-25T10:00:00Z',
    };

    insertSessionLog(db, data);

    const row = db.prepare('SELECT stdout FROM session_logs WHERE test_case_id = ?').get('tc-1') as { stdout: string };
    // Must not contain replacement char U+FFFD from broken UTF-8
    expect(row.stdout).not.toContain('\uFFFD');
    expect(row.stdout).toContain('[TRUNCATED');
  });

  test('getSessionLog returns parsed data', () => {
    const data: SessionLogData = {
      testCaseId: 'tc-1',
      runner: 'opencode',
      command: 'opencode',
      args: ['run'],
      cwd: '/home/user',
      stdout: 'hello',
      stderr: 'warn',
      exitCode: 0,
      startedAt: '2026-08-25T10:00:00Z',
      completedAt: '2026-08-25T10:00:05Z',
      durationMs: 5000,
      metadata: { truncated: false },
    };

    insertSessionLog(db, data);

    const result = getSessionLog(db, 'tc-1');
    expect(result).not.toBeNull();
    expect(result!.testCaseId).toBe('tc-1');
    expect(result!.args).toEqual(['run']);
    expect(result!.cwd).toBe('/home/user');
    expect(result!.exitCode).toBe(0);
    expect(result!.durationMs).toBe(5000);
    expect(result!.metadata).toEqual({ truncated: false });
  });

  test('getSessionLog returns null for missing test case', () => {
    const result = getSessionLog(db, 'nonexistent');
    expect(result).toBeNull();
  });

  test('getSessionLogsForRun returns logs ordered by started_at', () => {
    // Insert second test case
    db.prepare(`
      INSERT INTO test_cases (id, run_id, case_id, status, output)
      VALUES ('tc-2', 'run-1', 'case-2', 'pass', 'output2')
    `).run();

    insertSessionLog(db, {
      testCaseId: 'tc-2',
      runner: 'opencode',
      command: 'opencode',
      args: [],
      stdout: 'second',
      stderr: '',
      startedAt: '2026-08-25T10:00:00Z',
    });
    insertSessionLog(db, {
      testCaseId: 'tc-1',
      runner: 'opencode',
      command: 'opencode',
      args: [],
      stdout: 'first',
      stderr: '',
      startedAt: '2026-08-25T09:59:00Z',
    });

    const logs = getSessionLogsForRun(db, 'run-1');
    expect(logs).toHaveLength(2);
    expect(logs[0].stdout).toBe('first');
    expect(logs[1].stdout).toBe('second');
  });

  test('getSessionLogsForRun returns empty for unknown run', () => {
    const logs = getSessionLogsForRun(db, 'no-such-run');
    expect(logs).toEqual([]);
  });

  test('getSessionLogsForRun is empty when log uses YAML case_id instead of test_cases.id UUID', () => {
    // Regression: runners used to record spec `tc.id` (case_id) while insertRun
    // stored a UUID as test_cases.id. Dashboard JOIN then returned 0 rows.
    insertSessionLog(db, {
      testCaseId: 'case-1',
      runner: 'opencode',
      command: 'opencode',
      args: [],
      stdout: 'orphan',
      stderr: '',
      startedAt: '2026-08-25T10:00:00Z',
    });
    expect(getSessionLogsForRun(db, 'run-1')).toEqual([]);
    expect(getSessionLog(db, 'case-1')?.stdout).toBe('orphan');
  });

  test('getSessionLogsForRun returns the log when testCaseId matches test_cases.id UUID', () => {
    const uuid = '29f73972-26fa-415a-b254-b009082e65f8';
    db.prepare(`
      INSERT INTO test_cases (id, run_id, case_id, status, output)
      VALUES (?, 'run-1', 'tc001_greeting', 'pass', 'hello')
    `).run(uuid);
    insertSessionLog(db, {
      testCaseId: uuid,
      runner: 'opencode',
      command: 'opencode',
      args: ['run'],
      stdout: 'Hello, I am Greeter',
      stderr: '',
      startedAt: '2026-08-25T10:00:00Z',
    });
    const logs = getSessionLogsForRun(db, 'run-1');
    expect(logs).toHaveLength(1);
    expect(logs[0].testCaseId).toBe(uuid);
    expect(logs[0].stdout).toBe('Hello, I am Greeter');
  });

  test('handles optional fields as undefined', () => {
    const data: SessionLogData = {
      testCaseId: 'tc-1',
      runner: 'cli',
      command: 'my-cli',
      args: [],
      stdout: '',
      stderr: '',
      startedAt: '2026-08-25T10:00:00Z',
    };

    insertSessionLog(db, data);

    const result = getSessionLog(db, 'tc-1');
    expect(result).not.toBeNull();
    expect(result!.sessionId).toBeUndefined();
    expect(result!.cwd).toBeUndefined();
    expect(result!.exitCode).toBeUndefined();
    expect(result!.completedAt).toBeUndefined();
    expect(result!.durationMs).toBeUndefined();
    expect(result!.metadata).toBeUndefined();
  });
});
