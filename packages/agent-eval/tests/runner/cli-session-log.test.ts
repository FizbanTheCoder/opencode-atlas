import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { OpenCodeCliRunner } from '../../src/runner/opencode-cli-runner.js';
import { CopilotCliRunner } from '../../src/runner/copilot-cli-runner.js';
import { SessionLogRecorder } from '../../src/storage/session-log-recorder.js';
import { initDatabase } from '../../src/storage/database.js';
import type Database from 'better-sqlite3';

function seed(db: Database.Database, id: string): void {
  db.prepare(`
    INSERT INTO runs (run_id, eval_spec, agent, timestamp, status)
    VALUES ('run-1', 'test.yaml', 'test-agent', '2026-08-25T10:00:00Z', 'pass')
  `).run();
  db.prepare(`
    INSERT INTO test_cases (id, run_id, case_id, status, output)
    VALUES (?, 'run-1', 'case-1', 'fail', 'output')
  `).run(id);
}

function failingBin(dir: string, name: string): string {
  const file = join(dir, name);
  writeFileSync(file, 'process.stderr.write("boom\\n"); process.exit(7);\n');
  return file;
}

describe('CLI runners record a session log once', () => {
  let dir: string;
  let db: Database.Database;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sess-'));
    db = initDatabase(join(dir, 't.db'));
  });

  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('OpenCodeCliRunner writes one row on a non-zero exit (not success-path + catch)', async () => {
    seed(db, 'tc-oc');
    const runner = new OpenCodeCliRunner({
      executable: failingBin(dir, 'fake-opencode.js'),
      recorder: new SessionLogRecorder(db),
    });
    await expect(
      runner.invoke('hi', { testCaseId: 'tc-oc', timeout: 5 }),
    ).rejects.toThrow(/exited 7/);
    const n = db.prepare('SELECT COUNT(*) as n FROM session_logs WHERE test_case_id = ?').get('tc-oc') as { n: number };
    expect(n.n).toBe(1);
  });

  it('CopilotCliRunner writes one row on a non-zero exit', async () => {
    seed(db, 'tc-cp');
    const runner = new CopilotCliRunner({
      executable: failingBin(dir, 'fake-copilot.js'),
      recorder: new SessionLogRecorder(db),
    });
    await expect(
      runner.invoke('hi', { testCaseId: 'tc-cp', timeout: 5 }),
    ).rejects.toThrow(/exited 7/);
    const n = db.prepare('SELECT COUNT(*) as n FROM session_logs WHERE test_case_id = ?').get('tc-cp') as { n: number };
    expect(n.n).toBe(1);
  });
});
