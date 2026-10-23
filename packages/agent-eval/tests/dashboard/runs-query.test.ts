import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type Database from 'better-sqlite3';
import type { RunResult } from '../../src/types.js';
import { initDatabase } from '../../src/storage/database.js';
import { archiveRun, insertRun } from '../../src/storage/runs.js';
import {
  DEFAULT_RUNS_LIMIT,
  MAX_RUNS_LIMIT,
  likeContains,
  parseRunsListSearchParams,
  queryRunsList,
} from '../../src/dashboard/lib/runs-query.js';

function makeRun(overrides: Partial<RunResult> = {}): RunResult {
  const runId = overrides.runId ?? 'run-1';
  return {
    runId,
    evalSpec: 'twu-caveman',
    agent: 'test-wizard',
    timestamp: new Date('2025-01-15T10:00:00Z'),
    git: { branch: 'main', commit: 'abc123', dirty: false },
    totalTokens: { input: 100, output: 50 },
    totalCost: 0.005,
    totalDuration: 12.5,
    status: 'pass',
    testCases: [
      {
        id: `${runId}-tc-1`,
        caseId: 'case-hello',
        status: 'pass',
        output: 'ok',
        duration: 1,
        tokens: { input: 1, output: 1 },
        cost: 0,
        assertions: [],
        trace: [],
      },
    ],
    ...overrides,
  };
}

describe('parseRunsListSearchParams', () => {
  it('applies defaults', () => {
    const q = parseRunsListSearchParams(new URLSearchParams());
    expect(q.page).toBe(1);
    expect(q.limit).toBe(DEFAULT_RUNS_LIMIT);
    expect(q.suite).toBe('');
    expect(q.status).toBe('');
    expect(q.archived).toBe(false);
  });

  it('parses archived=1', () => {
    expect(parseRunsListSearchParams(new URLSearchParams('archived=1')).archived).toBe(true);
  });

  it('clamps limit and rejects invalid status', () => {
    const q = parseRunsListSearchParams(
      new URLSearchParams('limit=9999&page=0&status=nope&suite=twu'),
    );
    expect(q.limit).toBe(MAX_RUNS_LIMIT);
    expect(q.page).toBe(1);
    expect(q.status).toBe('');
    expect(q.suite).toBe('twu');
  });

  it('accepts status/runner/search/model filters', () => {
    const q = parseRunsListSearchParams(
      new URLSearchParams('status=fail&runner=copilot&q=wizard&page=3&limit=25&model=opencode/gpt-5.5'),
    );
    expect(q.status).toBe('fail');
    expect(q.runner).toBe('copilot');
    expect(q.q).toBe('wizard');
    expect(q.page).toBe(3);
    expect(q.limit).toBe(25);
    expect(q.model).toBe('opencode/gpt-5.5');
  });
});

describe('likeContains', () => {
  it('wraps and escapes LIKE wildcards', () => {
    expect(likeContains('a_b%c')).toBe('%a\\_b\\%c%');
  });
});

describe('queryRunsList', () => {
  let tmpDir: string;
  let db: Database.Database;

  beforeEach(() => {
    tmpDir = join(tmpdir(), `agent-eval-runs-query-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    mkdirSync(tmpDir, { recursive: true });
    db = initDatabase(join(tmpDir, 'test.db'));

    const rows: Partial<RunResult>[] = [];
    for (let i = 0; i < 12; i++) {
      rows.push({
        runId: `pass-${i}`,
        suite: 'alpha-suite',
        evalSpec: 'alpha-suite',
        agent: 'wizard',
        runner: 'opencode',
        status: 'pass',
        usedAgents: ['wizard', 'reviewer'],
        usedSkills: ['qualify'],
        usedModels: ['opencode/gpt-5.5'],
        timestamp: new Date(`2025-02-01T00:${String(i).padStart(2, '0')}:00Z`),
        projectPath: '/p/a',
        // Distinct cost/duration/tokens so ORDER BY is observable. Without this
        // every row shares makeRun's defaults and asc/desc tie on the tiebreaker.
        totalCost: 0.001 * (i + 1),
        totalDuration: 10 + i,
        totalTokens: { input: 100 + i, output: 50 + i },
        git: { branch: 'main', commit: 'aaa', dirty: false },
      });
    }
    rows.push({
      runId: 'fail-skill',
      suite: 'beta-suite',
      evalSpec: 'beta-suite',
      agent: 'unknown',
      skill: 'gauge-code-guard',
      mode: 'skill',
      runner: 'copilot',
      status: 'fail',
      usedSkills: ['gauge-code-guard'],
      usedModels: ['anthropic/claude-sonnet-4-5'],
      description: 'legacy skill run',
      timestamp: new Date('2025-03-01T00:00:00Z'),
      projectPath: '/p/a',
      git: { branch: 'feature-x', commit: 'bbb', dirty: false },
    });
    rows.push({
      runId: 'error-cmd',
      suite: 'gamma-suite',
      evalSpec: 'gamma-suite',
      agent: 'greeter',
      command: 'greet',
      mode: 'command',
      runner: 'cli',
      status: 'error',
      usedCommands: ['greet'],
      usedModels: ['opencode/deepseek-v4-flash'],
      timestamp: new Date('2025-04-01T00:00:00Z'),
      projectPath: '/p/b',
      git: { branch: 'main', commit: 'ccc', dirty: false },
    });
    for (const row of rows) insertRun(db, makeRun(row));
  });

  afterEach(() => {
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  const q = (extra: Partial<Parameters<typeof queryRunsList>[1]> = {}) =>
    queryRunsList(db, {
      suite: '',
      status: '',
      runner: '',
      agent: '',
      skill: '',
      command: '',
      model: '',
      q: '',
      project: '',
      branch: '',
      sort: '',
      dir: 'desc',
      page: 1,
      limit: 50,
      archived: false,
      ...extra,
    });

  it('pages through all runs and reports total', () => {
    const first = q({ limit: 5, page: 1 });
    expect(first.total).toBe(14);
    expect(first.runs).toHaveLength(5);
    expect(first.page).toBe(1);
    expect(first.pageCount).toBe(3);
    expect(first.offset).toBe(0);
    expect(first.runs[0]?.['id']).toBe('error-cmd');

    const second = q({ limit: 5, page: 2 });
    expect(second.runs).toHaveLength(5);
    expect(second.page).toBe(2);
    expect(second.offset).toBe(5);
    expect(second.runs.map((r) => r['id'])).not.toContain('error-cmd');

    const last = q({ limit: 5, page: 3 });
    expect(last.runs).toHaveLength(4);
    expect(last.page).toBe(3);
  });

  it('clamps page when past the last page', () => {
    const over = q({ limit: 5, page: 99 });
    expect(over.page).toBe(3);
    expect(over.runs).toHaveLength(4);
  });

  it('filters by suite, status, and runner', () => {
    expect(q({ suite: 'beta-suite' }).total).toBe(1);
    expect(q({ status: 'fail' }).runs[0]?.['id']).toBe('fail-skill');
    expect(q({ runner: 'cli' }).total).toBe(1);
  });

  it('matches declared or used inventory for agent/skill/command', () => {
    expect(q({ agent: 'reviewer' }).total).toBe(12);
    expect(q({ skill: 'gauge-code-guard' }).total).toBe(1);
    expect(q({ command: 'greet' }).total).toBe(1);
  });

  it('filters by used model and lists model facets', () => {
    expect(q({ model: 'opencode/gpt-5.5' }).total).toBe(12);
    expect(q({ model: 'anthropic/claude-sonnet-4-5' }).runs[0]?.['id']).toBe('fail-skill');
    const listed = q({ project: '/p/a' });
    expect(listed.filters.models).toEqual(['anthropic/claude-sonnet-4-5', 'opencode/gpt-5.5']);
    expect(q({ suite: 'alpha-suite' }).runs[0]?.['usedModels']).toEqual(['opencode/gpt-5.5']);
  });

  it('searches suite, description, and run id', () => {
    expect(q({ q: 'legacy skill' }).total).toBe(1);
    expect(q({ q: 'error-cmd' }).runs[0]?.['id']).toBe('error-cmd');
    expect(q({ q: 'alpha-suite' }).total).toBe(12);
  });

  // #52: the Branch column is visible on the same row the search box filters, so typing a
  // branch name has to find it. Before this, q searched suite/eval_spec/description only.
  it('searches git_branch', () => {
    expect(q({ q: 'feature-x' }).runs.map((r) => r['id'])).toEqual(['fail-skill']);
    expect(q({ q: 'main' }).total).toBe(13);
  });

  it('scopes facets to project/branch without applying other filters', () => {
    const listed = q({ status: 'fail', project: '/p/a' });
    expect(listed.total).toBe(1);
    expect(listed.filters.suites).toEqual(['alpha-suite', 'beta-suite']);
    expect(listed.filters.runners.sort()).toEqual(['copilot', 'opencode']);
    expect(listed.filters.agents).toContain('wizard');
    expect(listed.filters.agents).toContain('reviewer');
    expect(listed.filters.skills).toContain('gauge-code-guard');
    expect(listed.filters.commands).toEqual([]);
  });

  it('maps target and used lists on each row', () => {
    const skillRun = q({ suite: 'beta-suite' }).runs[0];
    expect(skillRun?.['target']).toBe('skill:gauge-code-guard');
    expect(skillRun?.['usedSkills']).toEqual(['gauge-code-guard']);
  });

  it('excludes archived runs from the default list and lists them with archived=true', () => {
    expect(archiveRun(db, 'fail-skill')).toBe(true);
    const active = q();
    expect(active.runs.map((r) => r['id'])).not.toContain('fail-skill');
    expect(active.filters.suites).not.toContain('beta-suite');

    const hidden = q({ archived: true });
    expect(hidden.total).toBe(1);
    expect(hidden.runs[0]?.['id']).toBe('fail-skill');
    expect(hidden.runs[0]?.['archived_at']).toBeTruthy();
    expect(hidden.filters.suites).toEqual(['beta-suite']);
  });

  // #51: the table headers sort client-visible columns. ORDER BY cannot be
  // parameterised, so the column must come from an allow-list, never the URL.
  it('sorts by an allow-listed column', () => {
    const cheapest = q({ sort: 'cost', dir: 'asc' });
    const dearest = q({ sort: 'cost', dir: 'desc' });
    expect(cheapest.runs[0]?.['id']).not.toBe(dearest.runs[0]?.['id']);
    expect(cheapest.pageCount).toBe(1);

    // Ascending puts the cheapest run first, descending the dearest. The
    // fail-skill/error-cmd rows keep makeRun's default cost of 0.005, so
    // pass-0 (0.001) is cheapest and pass-11 (0.012) is dearest.
    expect(cheapest.runs[0]?.['id']).toBe('pass-0');
    expect(dearest.runs[0]?.['id']).toBe('pass-11');

    const costs = cheapest.runs.map((r) => Number(r['total_cost']));
    expect([...costs].sort((a, b) => a - b)).toEqual(costs);
  });

  it('sorts by duration, status and tokens too', () => {
    const slowestFirst = q({ sort: 'duration', dir: 'desc' }).runs[0]?.['id'];
    const fastestFirst = q({ sort: 'duration', dir: 'asc' }).runs[0]?.['id'];
    expect(slowestFirst).not.toBe(fastestFirst);
    // pass-11 has the largest duration (10+11 = 21), above the default 12.5
    // that fail-skill/error-cmd keep from makeRun; pass-0 is the smallest (10).
    expect(slowestFirst).toBe('pass-11');
    expect(fastestFirst).toBe('pass-0');

    // Tokens: fail-skill/error-cmd/pass-0 all total 150, so the run_id
    // tiebreaker decides the lead; pass-11 (172) is the largest.
    expect(q({ sort: 'tokens', dir: 'asc' }).runs[0]?.['id']).toBe('error-cmd');
    expect(q({ sort: 'tokens', dir: 'desc' }).runs[0]?.['id']).toBe('pass-11');

    // Status ASC sorts alphabetically: error < fail < pass.
    expect(q({ sort: 'status', dir: 'asc' }).runs[0]?.['id']).toBe('error-cmd');
    expect(q({ sort: 'status', dir: 'desc' }).runs[0]?.['id']).toBe('pass-0');
  });

  it('keeps pagination stable across pages when the sort column ties', () => {
    // Every run here shares the same cost, so only the run_id tiebreaker
    // decides the order — without it, rows would shift between pages.
    const page1 = q({ sort: 'cost', dir: 'asc', limit: 5, page: 1 }).runs.map((r) => r['id']);
    const page2 = q({ sort: 'cost', dir: 'asc', limit: 5, page: 2 }).runs.map((r) => r['id']);
    const page3 = q({ sort: 'cost', dir: 'asc', limit: 5, page: 3 }).runs.map((r) => r['id']);
    const seen = [...page1, ...page2, ...page3];
    expect(seen).toHaveLength(14);
    expect(new Set(seen).size).toBe(14);
  });

  it('ignores an unknown sort column and falls back to timestamp', () => {
    const bad = q({ sort: 'cost; DROP TABLE runs' });
    expect(bad.total).toBe(14);
    // Injected text is not treated as a column: falls back to timestamp DESC,
    // the same order as the default query.
    expect(bad.runs.map((r) => r['id'])).toEqual(q().runs.map((r) => r['id']));
  });

  it('coerces an unrecognised direction to desc', () => {
    expect(q({ sort: 'cost', dir: 'asc; DROP TABLE runs' }).runs.map((r) => r['id'])).toEqual(
      q({ sort: 'cost', dir: 'desc' }).runs.map((r) => r['id']),
    );
  });

  // #50: the Runs table groups one row per batch, and grouping happens on the
  // client from `job_id`. Without it on the row there is no batch identity and
  // every run looks like its own batch.
  describe('job_id on the row', () => {
    const insertBatched = (...rows: Array<Partial<RunResult>>) => {
      for (const row of rows) insertRun(db, makeRun(row));
    };

    it('returns job_id on every run that shares one batch id', () => {
      insertBatched(
        {
          runId: 'batch-a-1',
          evalSpec: 'spec-one',
          jobId: 'job-alpha',
          timestamp: new Date('2025-05-01T00:00:00Z'),
          projectPath: '/p/batch',
          testCases: [],
        },
        {
          runId: 'batch-a-2',
          evalSpec: 'spec-two',
          jobId: 'job-alpha',
          timestamp: new Date('2025-05-01T00:01:00Z'),
          projectPath: '/p/batch',
          testCases: [],
        },
      );

      const listed = q({ project: '/p/batch' });
      expect(listed.total).toBe(2);
      // Both carry the id verbatim — the client's grouping key.
      expect(listed.runs.map((r) => r['id']).sort()).toEqual(['batch-a-1', 'batch-a-2']);
      expect(listed.runs.map((r) => r['job_id'])).toEqual(['job-alpha', 'job-alpha']);
    });

    // NULL means "this run predates batching". Inventing a batch id here would
    // be a lie: the dashboard would group unrelated runs under a fake batch
    // and a bulk action on it would expand to runs that never belonged to one
    // invocation. So the row must come back with no job_id at all.
    it('leaves job_id absent on a run that predates batching', () => {
      insertBatched({
        runId: 'legacy-run',
        evalSpec: 'old-spec',
        timestamp: new Date('2025-05-02T00:00:00Z'),
        projectPath: '/p/legacy',
        testCases: [],
      });

      const row = q({ project: '/p/legacy' }).runs[0];
      expect(row?.['id']).toBe('legacy-run');
      expect(row?.['job_id']).toBeFalsy();
      expect(row?.['job_id'] ?? null).toBeNull();
    });

    it('does not group two different batches under one job_id', () => {
      insertBatched(
        {
          runId: 'batch-b-1',
          evalSpec: 'spec-one',
          jobId: 'job-beta',
          timestamp: new Date('2025-05-03T00:00:00Z'),
          projectPath: '/p/batch2',
          testCases: [],
        },
        {
          runId: 'batch-c-1',
          evalSpec: 'spec-one',
          jobId: 'job-gamma',
          timestamp: new Date('2025-05-03T00:00:00Z'),
          projectPath: '/p/batch2',
          testCases: [],
        },
      );

      const ids = q({ project: '/p/batch2' }).runs.map((r) => r['job_id']);
      expect(new Set(ids)).toEqual(new Set(['job-beta', 'job-gamma']));
    });
  });
});
