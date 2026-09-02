import { describe, it, expect } from 'vitest';
import type { TraceEntry } from '../../src/types.js';
import {
  aggregateModelUsage,
  ensureFallbackModelCall,
} from '../../src/instrument/model-usage.js';

function call(overrides: Partial<TraceEntry> & { name: string }): TraceEntry {
  return {
    timestamp: 0,
    type: 'model_call',
    duration: 10,
    tokens: { input: 100, output: 10 },
    ...overrides,
  };
}

describe('aggregateModelUsage', () => {
  it('groups model_call entries by agent + model and sums tokens/cost', () => {
    const rows = aggregateModelUsage([
      call({
        name: 'opencode/gpt-5.5',
        model: 'opencode/gpt-5.5',
        agent: 'test-wizard',
        tokens: { input: 1000, output: 80 },
        cost: 0.12,
      }),
      call({
        name: 'opencode/gpt-5.5',
        model: 'opencode/gpt-5.5',
        agent: 'test-wizard',
        tokens: { input: 400, output: 20 },
        cost: 0.04,
      }),
      call({
        name: 'opencode/haiku',
        model: 'opencode/haiku',
        agent: 'explorer',
        tokens: { input: 300, output: 50 },
        cost: 0.01,
      }),
    ]);

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      agent: 'test-wizard',
      model: 'opencode/gpt-5.5',
      calls: 2,
      inputTokens: 1400,
      outputTokens: 100,
      cost: 0.16,
    });
    expect(rows[1]).toMatchObject({
      agent: 'explorer',
      model: 'opencode/haiku',
      calls: 1,
      inputTokens: 300,
      outputTokens: 50,
      cost: 0.01,
    });
    expect(rows[0]!.share).toBeCloseTo(0.16 / 0.17);
    expect(rows[1]!.share).toBeCloseTo(0.01 / 0.17);
  });

  it('ignores non-model_call entries and falls back to name when model is missing', () => {
    const rows = aggregateModelUsage([
      { timestamp: 0, type: 'tool_call', name: 'bash', duration: 5 },
      call({ name: 'claude', tokens: { input: 10, output: 2 }, cost: 0.002 }),
    ]);
    expect(rows).toEqual([
      expect.objectContaining({
        agent: '—',
        model: 'claude',
        calls: 1,
        inputTokens: 10,
        outputTokens: 2,
        cost: 0.002,
        share: 1,
      }),
    ]);
  });

  it('uses case totals when the trace has no per-step model_call (legacy runs)', () => {
    const rows = aggregateModelUsage(
      [{ timestamp: 0, type: 'tool_call', name: 'bash', duration: 1 }],
      {
        agent: 'greeter',
        model: 'opencode',
        tokens: { input: 50, output: 8 },
        cost: 0.003,
      },
    );
    expect(rows).toEqual([
      expect.objectContaining({
        agent: 'greeter',
        model: 'opencode',
        calls: 1,
        inputTokens: 50,
        outputTokens: 8,
        cost: 0.003,
        share: 1,
      }),
    ]);
  });

  it('flattens traces from every test case in a run', () => {
    const rows = aggregateModelUsage([
      [call({ name: 'a', agent: 'orch', tokens: { input: 10, output: 1 }, cost: 0.1 })],
      [call({ name: 'b', agent: 'child', tokens: { input: 20, output: 2 }, cost: 0.2 })],
    ]);
    expect(rows.map((r) => r.model)).toEqual(['b', 'a']);
    expect(rows[0]!.share).toBeCloseTo(2 / 3);
  });

  it('shares by tokens when every call has zero cost', () => {
    const rows = aggregateModelUsage([
      call({ name: 'm1', tokens: { input: 80, output: 10 }, cost: 0 }),
      call({ name: 'm2', tokens: { input: 5, output: 5 }, cost: 0 }),
    ]);
    expect(rows[0]!.share).toBeCloseTo(0.9);
    expect(rows[1]!.share).toBeCloseTo(0.1);
  });
});

describe('ensureFallbackModelCall', () => {
  it('appends a lumped model_call only when the trace has none', () => {
    const tools: TraceEntry[] = [{ timestamp: 0, type: 'tool_call', name: 'bash', duration: 1 }];
    const withFallback = ensureFallbackModelCall(tools, {
      name: 'copilot',
      duration: 12,
      tokens: { input: 3, output: 1 },
      cost: 0.01,
      agent: 'bot',
    });
    expect(withFallback).toHaveLength(2);
    expect(withFallback[1]).toMatchObject({
      type: 'model_call',
      name: 'copilot',
      cost: 0.01,
      agent: 'bot',
      tokens: { input: 3, output: 1 },
    });
  });

  it('does not duplicate when per-step model_call entries already exist', () => {
    const trace: TraceEntry[] = [call({ name: 'opencode/gpt-5.5', cost: 0.02 })];
    expect(
      ensureFallbackModelCall(trace, {
        name: 'opencode',
        duration: 1,
        tokens: { input: 1, output: 1 },
      }),
    ).toBe(trace);
  });
});
