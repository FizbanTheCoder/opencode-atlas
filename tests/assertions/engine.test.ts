import { describe, it, expect } from 'vitest';
import { runAssertions } from '../../src/assertions/engine.js';
import type { AssertionDef, TraceEntry } from '../../src/types.js';

function entry(name: string): TraceEntry {
  return {
    timestamp: Date.now(),
    type: 'tool_call',
    name,
    duration: 100,
  };
}

describe('runAssertions', () => {
  it('dispatches contains assertion', async () => {
    const defs: AssertionDef[] = [{ type: 'contains', value: 'hello' }];
    const results = await runAssertions('hello world', [], defs);
    expect(results).toHaveLength(1);
    expect(results[0]!.passed).toBe(true);
    expect(results[0]!.type).toBe('contains');
  });

  it('dispatches not_contains assertion', async () => {
    const defs: AssertionDef[] = [{ type: 'not_contains', value: 'secret' }];
    const results = await runAssertions('hello world', [], defs);
    expect(results).toHaveLength(1);
    expect(results[0]!.passed).toBe(true);
  });

  it('dispatches regex assertion', async () => {
    const defs: AssertionDef[] = [{ type: 'regex', pattern: '\\d+' }];
    const results = await runAssertions('order 42', [], defs);
    expect(results).toHaveLength(1);
    expect(results[0]!.passed).toBe(true);
  });

  it('dispatches schema assertion', async () => {
    const defs: AssertionDef[] = [{ type: 'schema', schema: { name: 'string' } }];
    const results = await runAssertions('{"name":"Alice"}', [], defs);
    expect(results).toHaveLength(1);
    expect(results[0]!.passed).toBe(true);
  });

  it('dispatches trajectory assertion', async () => {
    const trace = [entry('read'), entry('edit')];
    const defs: AssertionDef[] = [{ type: 'trajectory', expect_tools: ['read', 'edit'] }];
    const results = await runAssertions('', trace, defs);
    expect(results).toHaveLength(1);
    expect(results[0]!.passed).toBe(true);
  });

  it('dispatches llm-judge assertion (stub auto-pass)', async () => {
    const defs: AssertionDef[] = [{ type: 'llm-judge', rubric: 'Is it good?' }];
    const results = await runAssertions('some output', [], defs);
    expect(results).toHaveLength(1);
    expect(results[0]!.passed).toBe(true);
    expect(results[0]!.message).toContain('auto-pass');
  });

  it('handles unsupported assertion type', async () => {
    const defs: AssertionDef[] = [{ type: 'guideline-check' }];
    const results = await runAssertions('output', [], defs);
    expect(results).toHaveLength(1);
    expect(results[0]!.passed).toBe(false);
    expect(results[0]!.message).toContain('Unsupported');
  });

  it('runs multiple assertions', async () => {
    const defs: AssertionDef[] = [
      { type: 'contains', value: 'hello' },
      { type: 'not_contains', value: 'secret' },
      { type: 'regex', pattern: 'he..o' },
    ];
    const results = await runAssertions('hello world', [], defs);
    expect(results).toHaveLength(3);
    expect(results.every((r) => r.passed)).toBe(true);
  });

  it('returns empty array for empty defs', async () => {
    const results = await runAssertions('output', [], []);
    expect(results).toHaveLength(0);
  });
});
