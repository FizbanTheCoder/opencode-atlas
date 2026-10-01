import { describe, it, expect } from 'vitest';
import { resolveBackends } from '../../src/runner/backends.js';
import { filterByBackend } from '../../src/eval/spec-loader.js';
import type { EvalSpec } from '../../src/types.js';

function spec(partial: Partial<EvalSpec> & { agent: string }): EvalSpec {
  return {
    test_cases: [
      {
        id: 'tc1',
        prompt: 'hi',
        assert: [{ type: 'contains', value: 'x' }],
      },
    ],
    ...partial,
  };
}

describe('resolveBackends', () => {
  it('maps opencode / copilot / claude / all / cli', () => {
    expect(resolveBackends('opencode')).toEqual(['opencode']);
    expect(resolveBackends('copilot')).toEqual(['copilot']);
    expect(resolveBackends('claude')).toEqual(['claude']);
    expect(resolveBackends('all')).toEqual(['opencode', 'copilot']);
    expect(resolveBackends('cli')).toBe('cli');
  });

  it('adds claude to "all" only when the binary is available', () => {
    expect(resolveBackends('all', { claudeAvailable: true })).toEqual(['opencode', 'copilot', 'claude']);
    expect(resolveBackends('all', { claudeAvailable: false })).toEqual(['opencode', 'copilot']);
    // explicit selection never depends on availability (the runner reports the missing binary)
    expect(resolveBackends('claude', { claudeAvailable: false })).toEqual(['claude']);
  });

  it('rejects unknown selections', () => {
    expect(() => resolveBackends('gemini')).toThrow(/Invalid runner/);
  });
});

describe('filterByBackend', () => {
  const opencodeOnly = spec({ agent: 'a', runners: ['opencode'] });
  const copilotOnly = spec({ agent: 'b', runners: ['copilot'] });
  const both = spec({ agent: 'c', runners: ['opencode', 'copilot'] });
  const unmarked = spec({ agent: 'd' });

  it('keeps unmarked specs for every backend', () => {
    expect(filterByBackend([unmarked], 'opencode')).toEqual([unmarked]);
    expect(filterByBackend([unmarked], 'copilot')).toEqual([unmarked]);
  });

  it('skips unmarked parent/subagent specs on Copilot unless they opt in', () => {
    const parent = spec({ agent: 'helper', parent: 'orchestrator', mode: 'subagent' });
    const opted = spec({
      agent: 'helper2',
      parent: 'orchestrator',
      mode: 'subagent',
      runners: ['copilot'],
    });
    expect(filterByBackend([parent, opted], 'copilot').map((s) => s.agent)).toEqual(['helper2']);
    expect(filterByBackend([parent], 'opencode')).toEqual([parent]);
  });
});
