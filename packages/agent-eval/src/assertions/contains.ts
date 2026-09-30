import type { AssertionResult } from '../types.js';

/**
 * Assert that the output contains a given substring.
 * @param output - The agent output text.
 * @param value - The substring to search for.
 * @returns Assertion result indicating pass/fail.
 */
export function assertContains(output: string, value: string): AssertionResult {
  const passed = output.includes(value);
  return {
    type: 'contains',
    expected: value,
    actual: passed ? value : undefined,
    passed,
    message: passed ? undefined : `Output does not contain "${value}"`,
  };
}

/**
 * Assert that the output does NOT contain a given substring.
 * @param output - The agent output text.
 * @param value - The substring that should be absent.
 * @returns Assertion result indicating pass/fail.
 */
export function assertNotContains(output: string, value: string): AssertionResult {
  const found = output.includes(value);
  return {
    type: 'not_contains',
    expected: value,
    actual: found ? value : undefined,
    passed: !found,
    message: found ? `Output should not contain "${value}"` : undefined,
  };
}
