import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { initDatabase } from '../../src/storage/database.js';
import { executeSpecsForBackend } from '../../src/cli/run.js';
import type { AgentRunner } from '../../src/runner/interface.js';
import type { EvalSpec } from '../../src/types.js';
import type Database from 'better-sqlite3';

function throwingRunner(err: Error): AgentRunner {
  return {
    async invoke() {
      throw err;
    },
  };
}

function sequenceRunner(steps: Array<{ output?: string; error?: Error }>): AgentRunner {
  let i = 0;
  return {
    async invoke() {
      const step = steps[i++] ?? steps[steps.length - 1]!;
      if (step.error) throw step.error;
      return {
        output: step.output ?? '',
        tokens: { input: 1, output: 1 },
        cost: 0,
        duration: 5,
        trace: [],
      };
    },
  };
}

describe('executeSpecsForBackend status', () => {
  let tmpDir: string;
  let db: Database.Database;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `run-status-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
    db = initDatabase(join(tmpDir, 't.db'));
  });

  afterEach(() => {
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('records timeout (not error) when the runner times out', async () => {
    const spec: EvalSpec = {
      agent: 'calculator',
      test_cases: [
        { id: 'tc001', prompt: '1+1', assert: [{ type: 'contains', value: '2' }] },
      ],
    };
    const [run] = await executeSpecsForBackend({
      specs: [spec],
      runner: throwingRunner(new Error('opencode run timed out after 300000ms')),
      label: 'cli',
      isolation: 'none',
      parallel: 1,
      json: true,
      db,
      git: null,
    });
    expect(run.testCases[0].status).toBe('timeout');
    expect(run.status).toBe('error');
  });

  it('does not let pass_threshold hide an infrastructure error repeat', async () => {
    const spec: EvalSpec = {
      agent: 'calculator',
      pass_threshold: 0.5,
      repeats: 2,
      test_cases: [
        { id: 'tc001', prompt: '1+1', assert: [{ type: 'contains', value: '2' }] },
      ],
    };
    const [run] = await executeSpecsForBackend({
      specs: [spec],
      runner: sequenceRunner([
        { error: new Error('spawn opencode ENOENT') },
        { output: '2' },
      ]),
      label: 'cli',
      isolation: 'none',
      parallel: 1,
      json: true,
      db,
      git: null,
    });
    expect(run.testCases.map((tc) => tc.status).sort()).toEqual(['error', 'pass']);
    expect(run.status).toBe('error');
  });
});
