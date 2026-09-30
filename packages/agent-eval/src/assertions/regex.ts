import type { AssertionResult } from '../types.js';

/**
 * Assert that the output matches a regular expression pattern.
 * @param output - The agent output text.
 * @param pattern - The regex pattern string.
 * @returns Assertion result indicating pass/fail.
 */
export function assertRegex(output: string, pattern: string): AssertionResult {
  // Support (?i) prefix for case-insensitive matching (JS uses flag instead)
  let flags = '';
  let cleanPattern = pattern;
  if (cleanPattern.startsWith('(?i)')) {
    flags = 'i';
    cleanPattern = cleanPattern.slice(4);
  }

  try {
    const re = new RegExp(cleanPattern, flags);
    const match = re.exec(output);
    return {
      type: 'regex',
      expected: pattern,
      actual: match?.[0],
      passed: match !== null,
      message: match ? undefined : `Output does not match pattern /${cleanPattern}/${flags}`,
    };
  } catch (err) {
    return {
      type: 'regex',
      expected: pattern,
      actual: undefined,
      passed: false,
      message: `Invalid regex: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
