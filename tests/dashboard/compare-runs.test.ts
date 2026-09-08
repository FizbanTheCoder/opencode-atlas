import { describe, it, expect } from 'vitest';
import { normalizeRunDetail, normalizeRunSummary, unwrapRunsList } from '../../src/dashboard/lib/compare-runs.js';

describe('normalizeRunSummary', () => {
  it('maps list-API fields (id, timestamp, total_input_tokens)', () => {
    const s = normalizeRunSummary({
      id: 'abc',
      agent: 'greeter',
      eval_spec: 'greeter',
      status: 'pass',
      timestamp: '2026-01-01T00:00:00.000Z',
      total_input_tokens: 10,
      total_output_tokens: 4,
      total_cost: 0.1,
      total_duration: 50,
      git_branch: 'master',
      git_commit: 'deadbeef',
    });
    expect(s.id).toBe('abc');
    expect(s.timestamp).toBe('2026-01-01T00:00:00.000Z');
    expect(s.total_input_tokens).toBe(10);
    expect(s.usedModels).toEqual([]);
  });

  it('maps usedModels from list-API camelCase or used_models JSON', () => {
    expect(
      normalizeRunSummary({
        id: 'm1',
        usedModels: ['opencode/gpt-5.5', 'anthropic/claude-sonnet-4-5'],
      }).usedModels,
    ).toEqual(['anthropic/claude-sonnet-4-5', 'opencode/gpt-5.5']);
    expect(
      normalizeRunSummary({
        run_id: 'm2',
        used_models: '["opencode/gpt-5.5"]',
      }).usedModels,
    ).toEqual(['opencode/gpt-5.5']);
  });

  it('maps legacy Compare DTO aliases (started_at, total_tokens_in, run_id)', () => {
    const s = normalizeRunSummary({
      run_id: 'xyz',
      agent: 'a',
      eval_spec: 'a',
      status: 'fail',
      started_at: '2026-02-02T00:00:00.000Z',
      total_tokens_in: 3,
      total_tokens_out: 1,
      total_cost: 0,
      total_duration: 1,
      git_branch: '',
      git_commit: '',
    });
    expect(s.id).toBe('xyz');
    expect(s.timestamp).toBe('2026-02-02T00:00:00.000Z');
    expect(s.total_input_tokens).toBe(3);
    expect(s.total_output_tokens).toBe(1);
  });
});

describe('normalizeRunDetail', () => {
  it('maps SQLite test_cases columns onto compare rows', () => {
    const d = normalizeRunDetail({
      run_id: 'r1',
      agent: 'a',
      eval_spec: 'a',
      status: 'pass',
      timestamp: 't',
      total_input_tokens: 1,
      total_output_tokens: 1,
      total_cost: 0,
      total_duration: 1,
      git_branch: '',
      git_commit: '',
      testCases: [
        {
          case_id: 'tc1',
          status: 'fail',
          manual_status: 'pass',
          output: 'hi',
          input_tokens: 2,
          output_tokens: 3,
          cost: 0.01,
          duration: 9,
        },
      ],
    });
    expect(d.testCases[0]).toMatchObject({
      case_id: 'tc1',
      status: 'pass',
      input_tokens: 2,
      output_tokens: 3,
    });
  });
});

describe('unwrapRunsList', () => {
  it('returns a legacy bare array', () => {
    expect(unwrapRunsList([{ id: 'a' }])).toEqual([{ id: 'a' }]);
  });

  it('unwraps the paginated { runs } payload', () => {
    expect(unwrapRunsList({ runs: [{ id: 'b' }], total: 1 })).toEqual([{ id: 'b' }]);
  });

  it('returns [] for unexpected payloads', () => {
    expect(unwrapRunsList(null)).toEqual([]);
    expect(unwrapRunsList({ error: 'nope' })).toEqual([]);
  });
});
