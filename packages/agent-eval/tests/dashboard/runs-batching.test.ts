import { describe, it, expect } from 'vitest';
import { groupRunsByBatch, worstStatus } from '../../src/dashboard/components/RunsView.js';

/**
 * The Runs page renders one row per batch. These are the pure functions that
 * decide what a row is, exercised against the exact shape /api/runs returns.
 */
function run(over: Record<string, unknown> = {}) {
  return {
    id: 'r1',
    agent: 'qa',
    eval_spec: 'spec',
    description: null,
    status: 'pass',
    timestamp: '2026-10-26T00:00:00.000Z',
    runner: 'opencode',
    total_input_tokens: 1,
    total_output_tokens: 1,
    total_cost: 0.1,
    total_duration: 1,
    git_branch: 'main',
    git_commit: 'abc',
    suite: null,
    target: 'agent:qa',
    usedAgents: [],
    usedSkills: [],
    usedCommands: [],
    usedModels: [],
    job_id: null,
    pass_threshold: null,
    case_count: 1,
    cases_passed: 1,
    ...over,
  } as never;
}

describe('groupRunsByBatch', () => {
  it('keeps a run without job_id on its own', () => {
    const groups = groupRunsByBatch([run({ id: 'a' }), run({ id: 'b' })]);
    expect(groups).toHaveLength(2);
    expect(groups.every((g: { jobId: string | null }) => g.jobId === null)).toBe(true);
  });

  it('groups runs that share a job_id', () => {
    const groups = groupRunsByBatch([
      run({ id: 'a', job_id: 'j1' }),
      run({ id: 'b', job_id: 'j1' }),
      run({ id: 'c', job_id: 'j2' }),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups.find((g: { jobId: string | null }) => g.jobId === 'j1')?.runs).toHaveLength(2);
  });

  it('treats an empty or whitespace job_id as no batch', () => {
    const groups = groupRunsByBatch([run({ id: 'a', job_id: '' }), run({ id: 'b', job_id: '  ' })]);
    expect(groups).toHaveLength(2);
  });

  it('does not blow up on an empty list', () => {
    expect(groupRunsByBatch([])).toEqual([]);
  });
});

describe('worstStatus', () => {
  it('takes the worst status', () => {
    expect(worstStatus(['pass', 'fail'])).toBe('fail');
    expect(worstStatus(['pass', 'error'])).toBe('error');
  });
});
