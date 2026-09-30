import type { AssertionResult } from '../types.js';

/**
 * Assert that the output is valid JSON matching a simple field-type schema.
 *
 * The schema is an object mapping field names to expected types
 * (`'string'`, `'number'`, `'boolean'`). Every declared field must
 * exist in the parsed JSON and have the correct `typeof`.
 *
 * @param output - The agent output text (should be valid JSON).
 * @param schema - A map of field names to expected primitive types.
 * @returns Assertion result indicating pass/fail.
 */
export function assertSchema(
  output: string,
  schema: Record<string, unknown>,
): AssertionResult {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(output) as Record<string, unknown>;
  } catch {
    return {
      type: 'schema',
      expected: JSON.stringify(schema),
      actual: undefined,
      passed: false,
      message: 'Output is not valid JSON',
    };
  }

  const errors: string[] = [];

  for (const [key, expectedType] of Object.entries(schema)) {
    if (!(key in parsed)) {
      errors.push(`missing field "${key}"`);
      continue;
    }
    const actualType = typeof parsed[key];
    if (actualType !== expectedType) {
      errors.push(`field "${key}": expected ${String(expectedType)}, got ${actualType}`);
    }
  }

  const passed = errors.length === 0;
  return {
    type: 'schema',
    expected: JSON.stringify(schema),
    actual: passed ? JSON.stringify(schema) : errors.join('; '),
    passed,
    message: passed ? undefined : errors.join('; '),
  };
}
