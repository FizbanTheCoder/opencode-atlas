import type { TestCaseResult, TokenUsage } from '../types.js';

/** Aggregated metrics from a set of test case results. */
export interface AggregatedMetrics {
  totalTokens: TokenUsage;
  totalCost: number;
  totalDuration: number;
}

/**
 * Sum token usage, cost, and duration across an array of test case results.
 *
 * Returns zeros for every field when `testCases` is empty.
 */
export function aggregateMetrics(testCases: TestCaseResult[]): AggregatedMetrics {
  let input = 0;
  let output = 0;
  let totalCost = 0;
  let totalDuration = 0;

  for (const tc of testCases) {
    input += tc.tokens.input;
    output += tc.tokens.output;
    totalCost += tc.cost;
    totalDuration += tc.duration;
  }

  return {
    totalTokens: { input, output },
    totalCost,
    totalDuration,
  };
}
