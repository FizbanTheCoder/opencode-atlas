import { describe, it, expect } from 'vitest';
import { aggregateMetrics } from '../../src/instrument/metrics.js';
import type { TestCaseResult } from '../../src/types.js';

function makeResult(overrides: Partial<TestCaseResult> = {}): TestCaseResult {
  return {
    id: 'r1',
    caseId: 'c1',
    status: 'pass',
    output: '',
    duration: 0,
    tokens: { input: 0, output: 0 },
    cost: 0,
    assertions: [],
    trace: [],
    ...overrides,
  };
}

describe('aggregateMetrics', () => {
  it('returns zeros for an empty array', () => {
    const result = aggregateMetrics([]);

    expect(result.totalTokens).toEqual({ input: 0, output: 0 });
    expect(result.totalCost).toBe(0);
    expect(result.totalDuration).toBe(0);
  });

  it('sums tokens, cost, and duration across test cases', () => {
    const cases: TestCaseResult[] = [
      makeResult({ tokens: { input: 100, output: 50 }, cost: 0.01, duration: 1000 }),
      makeResult({ tokens: { input: 200, output: 75 }, cost: 0.02, duration: 2000 }),
      makeResult({ tokens: { input: 50, output: 25 }, cost: 0.005, duration: 500 }),
    ];

    const result = aggregateMetrics(cases);

    expect(result.totalTokens).toEqual({ input: 350, output: 150 });
    expect(result.totalCost).toBeCloseTo(0.035);
    expect(result.totalDuration).toBe(3500);
  });

  it('handles a single test case', () => {
    const cases = [makeResult({ tokens: { input: 42, output: 13 }, cost: 0.1, duration: 999 })];
    const result = aggregateMetrics(cases);

    expect(result.totalTokens).toEqual({ input: 42, output: 13 });
    expect(result.totalCost).toBeCloseTo(0.1);
    expect(result.totalDuration).toBe(999);
  });
});
