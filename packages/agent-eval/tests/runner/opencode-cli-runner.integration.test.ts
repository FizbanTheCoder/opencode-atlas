import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { OpenCodeCliRunner } from '../../src/runner/opencode-cli-runner.js';
import { SessionLogRecorder } from '../../src/storage/session-log-recorder.js';
import { initDatabase } from '../../src/storage/database.js';
import { getSessionLog } from '../../src/storage/session-logs.js';
import type { RunConfig } from '../../src/types.js';
import type Database from 'better-sqlite3';

// Mock opencode executable - use echo for simple success case
const mockOpenCodeBin = process.env['AGENT_EVAL_OPENCODE_BIN'] || 'echo';

describe('OpenCodeCliRunner integration with session logging', () => {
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
      VALUES ('tc-integration-1', 'run-1', 'case-1', 'pass', 'output')
    `).run();
  });

  // Close the handle after every test: a Database left open when the vitest worker exits makes better-sqlite3 run
  // Statement destructors during Node's environment teardown — seen as a native abort ("Assertion failed: (env) !=
  // nullptr", ERR_IPC_CHANNEL_CLOSED) on Windows / Node 24 in CI, 2026-10-01.
  afterEach(() => {
    db.close();
  });

  test('records session log on successful execution', async () => {
    const runner = new OpenCodeCliRunner({
      executable: mockOpenCodeBin,
      recorder,
    });

    // testCaseId must be the test_cases.id UUID (not the YAML case id) so
    // getSessionLogsForRun can JOIN session_logs.test_case_id = test_cases.id.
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
    expect(log?.args).toBeDefined();
    expect(log?.startedAt).toBeDefined();
    expect(log?.stdout).toBeDefined();
    expect(log?.stderr).toBeDefined();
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
    expect(log?.testCaseId).toBe('tc-integration-1');
    expect(log?.metadata?.error).toBeDefined();
  });
});
