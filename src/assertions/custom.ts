import { resolve } from 'node:path';
import type { AssertionResult } from '../types.js';

/**
 * Run a custom assertion by dynamically importing a user-provided module.
 *
 * The module at `filePath` must default-export a function with signature:
 * `(output: string) => AssertionResult | Promise<AssertionResult>`
 *
 * @param output - The agent output text.
 * @param filePath - Path to the custom assertion module.
 * @returns The assertion result from the custom module.
 */
export async function assertCustom(
  output: string,
  filePath: string,
): Promise<AssertionResult> {
  const absPath = resolve(filePath);
  try {
    const mod = (await import(absPath)) as { default?: (output: string) => AssertionResult | Promise<AssertionResult> };
    if (typeof mod.default !== 'function') {
      return {
        type: 'custom',
        expected: filePath,
        actual: undefined,
        passed: false,
        message: `Custom module "${filePath}" has no default export function`,
      };
    }
    return await mod.default(output);
  } catch (err) {
    return {
      type: 'custom',
      expected: filePath,
      actual: undefined,
      passed: false,
      message: `Custom assertion error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
