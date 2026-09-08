import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { RunResult } from '../../src/types.js';
import type Database from 'better-sqlite3';
import { initDatabase } from '../../src/storage/database.js';
import { archiveRun, insertRun } from '../../src/storage/runs.js';
import { getAgentSummaries, getSuiteSummaries, getTrends } from '../../src/storage/queries.js';

function makeRun(overrides: Partial<RunResult> & { runId: string }): RunResult {
  return {
    evalSpec: 'eval/test.yaml',
    agent: 'agent-a',
    timestamp: new Date('2025-01-15T10:00:00Z'),
    git: null,
    totalTokens: { input: 100, output: 50 },
    totalCost: 0.01,
    totalDuration: 10,
    status: 'pass',
    testCases: [
      {
        id: `tc-${overrides.runId}`,
        caseId: 'c1',
        status: 'pass',
        output: '',
        duration: 5,
        tokens: { input: 50, output: 25 },
        cost: 0.005,
        assertions: [],
        trace: [],
      },
    ],
    ...overrides,
  };
}

describe('queries', () => {
  let tmpDir: string;
  let db: Database.Database;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `agent-eval-queries-test-${Date.now()}`);
    mkdirSync(tmpDir, { recursive: true });
    db = initDatabase(join(tmpDir, 'test.db'));
  });

  afterEach(() => {
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('getAgentSummaries', () => {
    it('returns empty array when no runs exist', () => {
      expect(getAgentSummaries(db)).toEqual([]);
    });

    it('groups and aggregates by agent', () => {
      insertRun(db, makeRun({ runId: 'r1', agent: 'alpha', status: 'pass', totalCost: 0.01, totalDuration: 10 }));
      insertRun(db, makeRun({ runId: 'r2', agent: 'alpha', status: 'fail', totalCost: 0.02, totalDuration: 20 }));
      insertRun(db, makeRun({ runId: 'r3', agent: 'beta', status: 'pass', totalCost: 0.03, totalDuration: 5 }));

      const summaries = getAgentSummaries(db);
      expect(summaries).toHaveLength(2);

      const alpha = summaries.find((s) => s.agent === 'alpha')!;
      expect(alpha.totalRuns).toBe(2);
      expect(alpha.passCount).toBe(1);
      expect(alpha.failCount).toBe(1);
      expect(alpha.passRate).toBe(50);
      expect(alpha.avgDuration).toBe(15);

      const beta = summaries.find((s) => s.agent === 'beta')!;
      expect(beta.totalRuns).toBe(1);
      expect(beta.passCount).toBe(1);
      expect(beta.passRate).toBe(100);
    });
  });

  describe('getTrends', () => {
    it('returns daily trend points', () => {
      insertRun(db, makeRun({ runId: 'r1', timestamp: new Date('2025-01-10T08:00:00Z'), status: 'pass' }));
      insertRun(db, makeRun({ runId: 'r2', timestamp: new Date('2025-01-10T12:00:00Z'), status: 'fail' }));
      insertRun(db, makeRun({ runId: 'r3', timestamp: new Date('2025-01-11T08:00:00Z'), status: 'pass' }));

      const trends = getTrends(db);
      expect(trends).toHaveLength(2);
      expect(trends[0]!.date).toBe('2025-01-10');
      expect(trends[0]!.runCount).toBe(2);
      expect(trends[0]!.passRate).toBe(50);
      expect(trends[1]!.date).toBe('2025-01-11');
      expect(trends[1]!.runCount).toBe(1);
      expect(trends[1]!.passRate).toBe(100);
    });

    it('filters trends by agent', () => {
      insertRun(db, makeRun({ runId: 'r1', agent: 'alpha', timestamp: new Date('2025-01-10') }));
      insertRun(db, makeRun({ runId: 'r2', agent: 'beta', timestamp: new Date('2025-01-10') }));

      const trends = getTrends(db, 'alpha');
      expect(trends).toHaveLength(1);
      expect(trends[0]!.runCount).toBe(1);
    });

    it('filters trends by used model', () => {
      insertRun(db, makeRun({
        runId: 'r1',
        usedModels: ['opencode/gpt-5.5'],
        timestamp: new Date('2025-01-10'),
      }));
      insertRun(db, makeRun({
        runId: 'r2',
        usedModels: ['anthropic/claude-sonnet-4-5'],
        timestamp: new Date('2025-01-10'),
      }));

      const trends = getTrends(db, { model: 'opencode/gpt-5.5' });
      expect(trends).toHaveLength(1);
      expect(trends[0]!.runCount).toBe(1);
    });

    it('filters trends by suite', () => {
      insertRun(db, makeRun({
        runId: 'r1',
        suite: 'twu-caveman',
        evalSpec: 'twu-caveman',
        timestamp: new Date('2025-01-10'),
      }));
      insertRun(db, makeRun({
        runId: 'r2',
        suite: 'java-write',
        evalSpec: 'java-write',
        timestamp: new Date('2025-01-10'),
      }));

      const trends = getTrends(db, { suite: 'twu-caveman' });
      expect(trends).toHaveLength(1);
      expect(trends[0]!.runCount).toBe(1);
    });
  });

  describe('getSuiteSummaries', () => {
    it('groups by eval file stem instead of collapsing agents', () => {
      insertRun(db, makeRun({
        runId: 'r1',
        agent: 'test-wizard',
        suite: 'test-wizard-unit',
        evalSpec: 'test-wizard-unit',
        status: 'pass',
      }));
      insertRun(db, makeRun({
        runId: 'r2',
        agent: 'test-wizard',
        suite: 'twu-caveman',
        evalSpec: 'twu-caveman',
        status: 'fail',
      }));
      insertRun(db, makeRun({
        runId: 'r3',
        agent: 'unknown',
        suite: 'gauge-code-guard',
        evalSpec: 'gauge-code-guard',
        skill: 'gauge-code-guard',
        status: 'pass',
      }));

      const summaries = getSuiteSummaries(db);
      expect(summaries.map((s) => s.suite).sort()).toEqual([
        'gauge-code-guard',
        'test-wizard-unit',
        'twu-caveman',
      ]);
      expect(summaries.find((s) => s.suite === 'test-wizard-unit')!.totalRuns).toBe(1);
    });

    it('falls back to eval_spec when suite is missing (legacy rows)', () => {
      insertRun(db, makeRun({ runId: 'legacy', agent: 'unknown', evalSpec: 'gauge-code-guard' }));
      const summaries = getSuiteSummaries(db);
      expect(summaries).toHaveLength(1);
      expect(summaries[0]!.suite).toBe('gauge-code-guard');
    });
  });

  describe('archived runs', () => {
    it('excludes archived runs from agent, suite, and trend stats', () => {
      insertRun(db, makeRun({
        runId: 'live',
        agent: 'alpha',
        suite: 'alpha-suite',
        evalSpec: 'alpha-suite',
        timestamp: new Date('2025-01-10T08:00:00Z'),
        status: 'pass',
      }));
      insertRun(db, makeRun({
        runId: 'old',
        agent: 'alpha',
        suite: 'alpha-suite',
        evalSpec: 'alpha-suite',
        timestamp: new Date('2025-01-10T12:00:00Z'),
        status: 'fail',
      }));
      expect(archiveRun(db, 'old')).toBe(true);

      const agents = getAgentSummaries(db);
      expect(agents).toHaveLength(1);
      expect(agents[0]!.totalRuns).toBe(1);
      expect(agents[0]!.passCount).toBe(1);

      const suites = getSuiteSummaries(db);
      expect(suites).toHaveLength(1);
      expect(suites[0]!.totalRuns).toBe(1);
      expect(suites[0]!.passCount).toBe(1);

      const trends = getTrends(db);
      expect(trends).toHaveLength(1);
      expect(trends[0]!.runCount).toBe(1);
      expect(trends[0]!.passRate).toBe(100);
    });
  });
});
