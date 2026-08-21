import type { AssertionResult } from '../types.js';

export interface Budgets {
  /** Max total tokens (input + output) allowed for a test-case run. */
  tokens?: number;
  /** Max wall-clock seconds allowed for a test-case run. */
  timeSec?: number;
}

/**
 * Resolve the effective token budget with precedence:
 * CLI `--budget-tokens` > spec `metrics.token_budget` > `ci.budget_tokens`.
 */
export function resolveTokenBudget(
  cli?: string,
  specMetric?: number,
  ciCap?: number,
): number | undefined {
  if (cli) {
    const n = parseInt(cli, 10);
    if (Number.isFinite(n) && n > 0) return n;
  }
  if (specMetric != null) return specMetric;
  if (ciCap != null) return ciCap;
  return undefined;
}

/**
 * Return failing budget checks as assertion results. A run that exceeds its
 * token or time budget yields a failed `budget` assertion; the array is empty
 * when the run is within budget or no budgets are configured.
 */
export function checkBudgets(
  totalTokens: number,
  durationMs: number,
  budgets: Budgets,
): AssertionResult[] {
  const results: AssertionResult[] = [];

  if (budgets.tokens != null && totalTokens > budgets.tokens) {
    results.push({
      type: 'budget',
      expected: `<= ${budgets.tokens} tokens`,
      actual: `${totalTokens} tokens`,
      passed: false,
      message: `Token budget exceeded: ${totalTokens} > ${budgets.tokens}`,
    });
  }

  if (budgets.timeSec != null) {
    const sec = durationMs / 1000;
    if (sec > budgets.timeSec) {
      results.push({
        type: 'budget',
        expected: `<= ${budgets.timeSec}s`,
        actual: `${sec.toFixed(1)}s`,
        passed: false,
        message: `Time budget exceeded: ${sec.toFixed(1)}s > ${budgets.timeSec}s`,
      });
    }
  }

  return results;
}
