import { describe, it, expect } from 'vitest';
import { aggregateModelUsage } from '../../src/dashboard/lib/model-usage.js';

describe('dashboard aggregateModelUsage', () => {
  it('matches the CLI aggregator for orchestrator + subagent rows', () => {
    const rows = aggregateModelUsage([
      {
        type: 'model_call',
        name: 'opencode/gpt-5.5',
        model: 'opencode/gpt-5.5',
        agent: 'test-wizard',
        tokens: { input: 1000, output: 80 },
        cost: 0.12,
      },
      {
        type: 'model_call',
        name: 'opencode/haiku',
        model: 'opencode/haiku',
        agent: 'explorer',
        tokens: { input: 200, output: 20 },
        cost: 0.03,
      },
    ]);
    expect(rows.map((r) => `${r.agent}:${r.model}`)).toEqual([
      'test-wizard:opencode/gpt-5.5',
      'explorer:opencode/haiku',
    ]);
    expect(rows[0]!.calls).toBe(1);
    expect(rows[0]!.cost).toBeCloseTo(0.12);
    expect(rows[0]!.share).toBeCloseTo(0.12 / 0.15);
  });
});
