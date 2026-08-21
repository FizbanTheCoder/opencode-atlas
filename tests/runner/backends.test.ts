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
  it('maps opencode / copilot / all / cli', () => {
    expect(resolveBackends('opencode')).toEqual(['opencode']);
    expect(resolveBackends('copilot')).toEqual(['copilot']);
    expect(resolveBackends('all')).toEqual(['opencode', 'copilot']);
    expect(resolveBackends('cli')).toBe('cli');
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

  it('filters marked specs to the selected backend', () => {
    const all = [opencodeOnly, copilotOnly, both, unmarked];
    expect(filterByBackend(all, 'opencode').map((s) => s.agent)).toEqual(['a', 'c', 'd']);
    expect(filterByBackend(all, 'copilot').map((s) => s.agent)).toEqual(['b', 'c', 'd']);
  });
});
