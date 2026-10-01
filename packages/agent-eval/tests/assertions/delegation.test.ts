import { describe, it, expect } from 'vitest';
import { assertDelegation, collectDelegations, formatDelegations } from '../../src/assertions/delegation.js';
import type { TraceEntry } from '../../src/types.js';

function sub(name: string, parentAgent?: string): TraceEntry {
  return { timestamp: 0, duration: 0, type: 'subagent', name, agent: name, parentAgent };
}
function task(input: string): TraceEntry {
  return { timestamp: 0, duration: 0, type: 'tool_call', name: 'task', input };
}

describe('collectDelegations', () => {
  it('uses parentAgent when present and falls back to the root agent', () => {
    const calls = collectDelegations([sub('calc-helper', 'orchestrator'), sub('validator')], 'orchestrator');
    expect(calls.map((c) => `${c.from}>${c.to}`)).toEqual(['orchestrator>calc-helper', 'orchestrator>validator']);
  });

  it('attributes nested delegations to the nested caller (Claude parent_tool_use_id chain)', () => {
    const calls = collectDelegations([sub('composer', 'test-wizard'), sub('qualify', 'composer')], 'test-wizard');
    expect(calls[1]).toMatchObject({ from: 'composer', to: 'qualify' });
  });

  it('falls back to task tool calls only when no subagent entries exist', () => {
    const viaTask = collectDelegations([task('{"subagent_type":"calc-helper","prompt":"x"}'), task('ask @validator')], 'orch');
    expect(viaTask.map((c) => c.to)).toEqual(['calc-helper', 'validator']);
    const mixed = collectDelegations([task('{"subagent_type":"calc-helper"}'), sub('calc-helper', 'orch')], 'orch');
    expect(mixed).toHaveLength(1);
  });

  it('formats actual pairs with counts', () => {
    const calls = collectDelegations([sub('a', 'o'), sub('a', 'o'), sub('b', 'o')], 'o');
    expect(formatDelegations(calls)).toBe('o → a ×2, o → b');
    expect(formatDelegations([])).toBe('none');
  });
});

describe('assertDelegation', () => {
  const trace = [sub('calc-helper', 'orchestrator'), sub('calc-helper', 'orchestrator'), sub('validator', 'calc-helper')];

  it('passes when expected pairs occur within min/max and forbidden ones do not', () => {
    const r = assertDelegation(
      trace,
      {
        expect_delegations: [
          { from: 'orchestrator', to: 'calc-helper', min: 2, max: 2 },
          { to: 'validator' },
        ],
        forbid_delegations: [{ from: 'orchestrator', to: 'validator' }],
      },
      'orchestrator',
    );
    expect(r.passed).toBe(true);
    expect(r.type).toBe('delegation');
    expect(r.actual).toBe('orchestrator → calc-helper ×2, calc-helper → validator');
  });

  it('reports every violated rule and prints the actual pairs', () => {
    const r = assertDelegation(
      trace,
      {
        expect_delegations: [
          { from: 'orchestrator', to: 'writer' },
          { from: 'orchestrator', to: 'calc-helper', max: 1 },
        ],
        forbid_delegations: [{ to: 'validator' }],
      },
      'orchestrator',
    );
    expect(r.passed).toBe(false);
    expect(r.message).toContain('expected orchestrator → writer at least 1×, got 0');
    expect(r.message).toContain('expected orchestrator → calc-helper at most 1×, got 2');
    expect(r.message).toContain('forbidden * → validator occurred 1×');
    expect(r.message).toContain('actual delegations: orchestrator → calc-helper ×2, calc-helper → validator');
  });

  it('accepts @-prefixed names and an omitted from as a wildcard', () => {
    const r = assertDelegation(trace, { expect_delegations: [{ to: '@calc-helper' }] }, 'orchestrator');
    expect(r.passed).toBe(true);
    expect(r.expected).toBe('* → calc-helper');
  });

  it('fails on an empty trace when a delegation is expected', () => {
    const r = assertDelegation([], { expect_delegations: [{ from: 'o', to: 'x' }] }, 'o');
    expect(r.passed).toBe(false);
    expect(r.message).toContain('actual delegations: none');
  });
});
