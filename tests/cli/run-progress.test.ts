import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { initDatabase } from '../../src/storage/database.js';
import { executeSpecsForBackend } from '../../src/cli/run.js';
import { RunCancelledError } from '../../src/cli/parallel.js';
import type { ProgressEvent } from '../../src/eval/progress.js';
import type { AgentRunner } from '../../src/runner/interface.js';
import type { EvalSpec } from '../../src/types.js';
import type Database from 'better-sqlite3';

const spec: EvalSpec = {
  agent: 'calculator',
  description: 'adds',
  test_cases: [
    {
      id: 'tc001_add',
      prompt: '1+1',
      assert: [{ type: 'contains', value: '2' }],
    },
    {
      id: 'tc002_mul',
      prompt: '2*2',
      assert: [{ type: 'contains', value: '4' }],
    },
  ],
};

function stubRunner(outputFor: (prompt: string) => string, onInvoke?: () => Promise<void>): AgentRunner {
  return {
    async invoke(prompt) {
      await onInvoke?.();
      const output = outputFor(prompt);
      return {
        output,
        tokens: { input: 1, output: 1 },
        cost: 0,
        duration: 5,
        trace: [],
      };
    },
  };
}

describe('executeSpecsForBackend progress', () => {
  let tmpDir: string;
  let db: Database.Database;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `run-progress-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
    db = initDatabase(join(tmpDir, 't.db'));
  });

  afterEach(() => {
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('emits plan, per-case, and run-done events with percent-ready completed counts', async () => {
    const events: ProgressEvent[] = [];
    await executeSpecsForBackend({
      specs: [spec],
      runner: stubRunner((p) => (p.includes('1+1') ? '2' : '4')),
      label: 'cli',
      isolation: 'none',
      parallel: 1,
      json: true,
      db,
      git: null,
      onProgress: (e) => events.push(e),
    });

    expect(events[0]).toMatchObject({ type: 'plan', total: 2 });
    const starts = events.filter((e) => e.type === 'case-start');
    const dones = events.filter((e) => e.type === 'case-done');
    expect(starts.map((e) => e.type === 'case-start' && e.caseId)).toEqual(['tc001_add', 'tc002_mul']);
    expect(dones).toHaveLength(2);
    expect(dones[0]).toMatchObject({ type: 'case-done', completed: 1, status: 'pass' });
    expect(dones[1]).toMatchObject({ type: 'case-done', completed: 2, status: 'pass' });
    expect(events.some((e) => e.type === 'run-done')).toBe(true);
  });

  it('stops later cases when the abort signal fires', async () => {
    const ac = new AbortController();
    let calls = 0;
    await expect(
      executeSpecsForBackend({
        specs: [spec],
        runner: stubRunner(
          () => '2',
          async () => {
            calls += 1;
            if (calls === 1) ac.abort();
            await new Promise((r) => setTimeout(r, 20));
          },
        ),
        label: 'cli',
        isolation: 'none',
        parallel: 1,
        json: true,
        db,
        git: null,
        signal: ac.signal,
      }),
    ).rejects.toBeInstanceOf(RunCancelledError);
    expect(calls).toBe(1);
  });
});
