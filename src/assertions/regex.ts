import type { AssertionResult } from '../types.js';

/**
 * Assert that the output matches a regular expression pattern.
 * @param output - The agent output text.
 * @param pattern - The regex pattern string.
 * @returns Assertion result indicating pass/fail.
 */
export function assertRegex(output: string, pattern: string): AssertionResult {
  const re = new RegExp(pattern);
  const match = re.exec(output);
  return {
    type: 'regex',
    expected: pattern,
    actual: match?.[0],
    passed: match !== null,
    message: match ? undefined : `Output does not match pattern /${pattern}/`,
  };
}
