import type { AssertionResult } from '../types.js';
import { resolveWorkspacePath, workspaceEscapeResult } from './workspace-path.js';

/**
 * Run a custom assertion by dynamically importing a user-provided module.
 *
 * The module at `filePath` must default-export a function with signature:
 * `(output: string) => AssertionResult | Promise<AssertionResult>`
 *
 * Paths are resolved against `cwd` (default: process.cwd()) and must stay
 * inside that workspace.
 *
 * @param output - The agent output text.
 * @param filePath - Path to the custom assertion module.
 * @param cwd - Workspace root used to resolve and sandbox `filePath`.
 * @returns The assertion result from the custom module.
 */
export async function assertCustom(
  output: string,
  filePath: string,
  cwd?: string,
): Promise<AssertionResult> {
  let absPath: string;
  try {
    absPath = resolveWorkspacePath(filePath, cwd ?? process.cwd());
  } catch (err) {
    return workspaceEscapeResult('custom', filePath, err);
  }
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
