import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { RunResult } from '../../src/types.js';
import type Database from 'better-sqlite3';
import { initDatabase } from '../../src/storage/database.js';
import { insertRun, getRun, listRuns, archiveRun, restoreRun, deleteRun } from '../../src/storage/runs.js';
import { insertSessionLog, getSessionLogsForRun } from '../../src/storage/session-logs.js';

function makeRun(overrides: Partial<RunResult> = {}): RunResult {
  const runId = overrides.runId ?? 'run-1';
  return {
    runId,
    evalSpec: 'eval/test.yaml',
    agent: 'test-agent',
    timestamp: new Date('2025-01-15T10:00:00Z'),
    git: { branch: 'main', commit: 'abc123', dirty: false },
    totalTokens: { input: 100, output: 50 },
    totalCost: 0.005,
    totalDuration: 12.5,
    status: 'pass',
    testCases: overrides.testCases ?? [
      {
        id: `${runId}-tc-1`,
        caseId: 'case-hello',
        status: 'pass',
        output: 'Hello world',
        duration: 6.0,
        tokens: { input: 60, output: 30 },
        cost: 0.003,
        assertions: [
          { type: 'contains', expected: 'Hello', actual: 'Hello world', passed: true },
          { type: 'regex', expected: '\\w+', actual: 'Hello world', passed: true, message: 'matched' },
        ],
        trace: [
          { timestamp: 1, type: 'tool_call', name: 'read', duration: 0.5 },
        ],
      },
      {
        id: `${runId}-tc-2`,
        caseId: 'case-bye',
        status: 'fail',
        output: 'Goodbye',
        duration: 6.5,
        tokens: { input: 40, output: 20 },
        cost: 0.002,
        assertions: [
          { type: 'contains', expected: 'Hello', actual: 'Goodbye', passed: false, message: 'not found' },
        ],
        trace: [],
      },
    ],
    ...overrides,
  };
}

describe('runs storage', () => {
  let tmpDir: string;
  let db: Database.Database;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `agent-eval-runs-test-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
    db = initDatabase(join(tmpDir, 'test.db'));
  });

  afterEach(() => {
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('insertRun + getRun', () => {
    it('persists eval and case descriptions', () => {
      const run = makeRun({
        description: 'Spec-level description',
        testCases: [
          {
            id: 'run-desc-tc',
            caseId: 'case-with-desc',
            description: 'Case-level description',
            status: 'pass',
            output: 'ok',
            duration: 1,
            tokens: { input: 1, output: 1 },
            cost: 0,
            assertions: [],
            trace: [],
          },
        ],
      });
      insertRun(db, run);
      const got = getRun(db, run.runId)!;
      expect(got.description).toBe('Spec-level description');
      expect(got.testCases[0]!.description).toBe('Case-level description');
      expect(listRuns(db)[0]!.description).toBe('Spec-level description');
    });

    it('round-trips a full RunResult', () => {
      const run = makeRun();
      insertRun(db, run);
      const got = getRun(db, 'run-1');
      expect(got).not.toBeNull();
      expect(got!.runId).toBe('run-1');
      expect(got!.agent).toBe('test-agent');
      expect(got!.status).toBe('pass');
      expect(got!.totalTokens).toEqual({ input: 100, output: 50 });
      expect(got!.totalCost).toBeCloseTo(0.005);
      expect(got!.git).toEqual({ branch: 'main', commit: 'abc123', dirty: false });
      expect(got!.testCases).toHaveLength(2);

      const tc1 = got!.testCases[0]!;
      expect(tc1.id).toBe('run-1-tc-1');
      expect(tc1.assertions).toHaveLength(2);
      expect(tc1.assertions[0]!.passed).toBe(true);
      expect(tc1.trace).toHaveLength(1);

      const tc2 = got!.testCases[1]!;
      expect(tc2.assertions[0]!.passed).toBe(false);
      expect(tc2.assertions[0]!.message).toBe('not found');
    });

    it('round-trips runner backend on a RunResult', () => {
      const run = makeRun({ runner: 'copilot' });
      insertRun(db, run);
      const got = getRun(db, 'run-1');
      expect(got!.runner).toBe('copilot');
    });

    it('round-trips suite identity and used inventory', () => {
      const run = makeRun({
        runId: 'run-suite',
        evalSpec: 'twu-caveman',
        agent: 'test-wizard',
        suite: 'twu-caveman',
        skill: undefined,
        parent: 'orchestrator',
        mode: 'subagent',
        usedAgents: ['orchestrator', 'test-wizard'],
        usedSkills: ['gauge-code-guard'],
        usedCommands: ['write-eval'],
        usedModels: ['opencode/gpt-5.5', 'anthropic/claude-sonnet-4-5'],
      });
      insertRun(db, run);
      const got = getRun(db, 'run-suite')!;
      expect(got.suite).toBe('twu-caveman');
      expect(got.evalSpec).toBe('twu-caveman');
      expect(got.mode).toBe('subagent');
      expect(got.parent).toBe('orchestrator');
      expect(got.usedAgents).toEqual(['orchestrator', 'test-wizard']);
      expect(got.usedSkills).toEqual(['gauge-code-guard']);
      expect(got.usedCommands).toEqual(['write-eval']);
      expect(got.usedModels).toEqual(['anthropic/claude-sonnet-4-5', 'opencode/gpt-5.5']);
      expect(listRuns(db, { suite: 'twu-caveman' })[0]?.used_models).toContain('opencode/gpt-5.5');
      expect(listRuns(db, { suite: 'twu-caveman' })).toHaveLength(1);
    });

    it('returns null for non-existent run', () => {
      expect(getRun(db, 'nope')).toBeNull();
    });

    it('handles run without git info', () => {
      insertRun(db, makeRun({ runId: 'run-nogit', git: null }));
      const got = getRun(db, 'run-nogit');
      expect(got!.git).toBeNull();
    });

    it('handles run with meta', () => {
      insertRun(db, makeRun({ runId: 'run-meta', meta: { foo: 'bar', n: 42 } }));
      const got = getRun(db, 'run-meta');
      expect(got!.meta).toEqual({ foo: 'bar', n: 42 });
    });
  });

  describe('listRuns', () => {
    beforeEach(() => {
      insertRun(db, makeRun({ runId: 'r1', agent: 'alpha', timestamp: new Date('2025-01-01') }));
      insertRun(db, makeRun({ runId: 'r2', agent: 'alpha', timestamp: new Date('2025-01-02') }));
      insertRun(db, makeRun({ runId: 'r3', agent: 'beta', timestamp: new Date('2025-01-03') }));
    });

    it('lists all runs ordered by timestamp desc', () => {
      const rows = listRuns(db);
      expect(rows).toHaveLength(3);
      expect(rows[0]!.run_id).toBe('r3');
      expect(rows[2]!.run_id).toBe('r1');
    });

    it('filters by agent', () => {
      const rows = listRuns(db, { agent: 'alpha' });
      expect(rows).toHaveLength(2);
      expect(rows.every((r) => r.agent === 'alpha')).toBe(true);
    });

    it('respects limit', () => {
      const rows = listRuns(db, { limit: 2 });
      expect(rows).toHaveLength(2);
    });

    it('respects limit + agent', () => {
      const rows = listRuns(db, { agent: 'alpha', limit: 1 });
      expect(rows).toHaveLength(1);
      expect(rows[0]!.agent).toBe('alpha');
    });
  });

  describe('archive / restore / delete', () => {
    beforeEach(() => {
      insertRun(db, makeRun({ runId: 'keep', agent: 'alpha', timestamp: new Date('2025-01-02') }));
      insertRun(db, makeRun({ runId: 'hide', agent: 'alpha', timestamp: new Date('2025-01-01') }));
    });

    it('hides archived runs from the default list and restores them', () => {
      expect(archiveRun(db, 'hide')).toBe(true);
      expect(listRuns(db).map((r) => r.run_id)).toEqual(['keep']);
      expect(listRuns(db, { archived: 'only' }).map((r) => r.run_id)).toEqual(['hide']);
      expect(listRuns(db, { archived: 'only' })[0]!.archived_at).toBeTruthy();
      expect(getRun(db, 'hide')).not.toBeNull();

      expect(restoreRun(db, 'hide')).toBe(true);
      expect(listRuns(db).map((r) => r.run_id).sort()).toEqual(['hide', 'keep']);
      expect(listRuns(db, { archived: 'only' })).toHaveLength(0);
    });

    it('returns false when the run does not exist', () => {
      expect(archiveRun(db, 'missing')).toBe(false);
      expect(restoreRun(db, 'missing')).toBe(false);
      expect(deleteRun(db, 'missing')).toBe(false);
    });

    it('permanently deletes a run and its session logs', () => {
      insertSessionLog(db, {
        testCaseId: 'hide-tc-1',
        runner: 'cli',
        command: 'opencode',
        args: [],
        stdout: 'out',
        stderr: '',
        startedAt: new Date().toISOString(),
      });
      expect(getSessionLogsForRun(db, 'hide')).toHaveLength(1);
      expect(deleteRun(db, 'hide')).toBe(true);
      expect(getRun(db, 'hide')).toBeNull();
      expect(listRuns(db, { archived: 'all' }).map((r) => r.run_id)).toEqual(['keep']);
      expect(getSessionLogsForRun(db, 'hide')).toHaveLength(0);
    });
  });
});
