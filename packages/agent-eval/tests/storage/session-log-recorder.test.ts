import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import type Database from 'better-sqlite3';
import { initDatabase } from '../../src/storage/database.js';
import { SessionLogRecorder } from '../../src/storage/session-log-recorder.js';
import { getSessionLog } from '../../src/storage/session-logs.js';
import type { SessionLogData } from '../../src/types.js';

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

  // Close the handle after every test: a Database left open when the vitest worker exits makes better-sqlite3 run
  // Statement destructors during Node's environment teardown — seen as a native abort ("Assertion failed: (env) !=
  // nullptr", ERR_IPC_CHANNEL_CLOSED) on Windows / Node 24 in CI, 2026-10-01.
  afterEach(() => {
    db.close();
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
    const badDb = { prepare: () => { throw new Error('DB error'); } } as unknown as Database.Database;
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
      expect.stringContaining('Failed to record session log'),
      expect.any(String),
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
