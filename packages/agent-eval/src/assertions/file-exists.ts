import { existsSync, statSync } from 'node:fs';
import type { AssertionResult } from '../types.js';
import { resolveWorkspacePath, workspaceEscapeResult } from './workspace-path.js';

/**
 * Assert that a file exists on the filesystem.
 * 
 * @param file - File path (relative paths resolved against cwd)
 * @param cwd - Base directory for resolving relative paths (default: process.cwd())
 * @returns Assertion result indicating pass/fail
 */
export function assertFileExists(
  file: string,
  cwd?: string,
): AssertionResult {
  const basePath = cwd ?? process.cwd();
  let filePath: string;
  try {
    filePath = resolveWorkspacePath(file, basePath);
  } catch (err) {
    return workspaceEscapeResult('file_exists', file, err);
  }

  let exists = false;
  let isFile = false;
  let errorMsg: string | undefined;

  try {
    exists = existsSync(filePath);
    if (exists) {
      const stats = statSync(filePath);
      isFile = stats.isFile();
      if (!isFile) {
        errorMsg = `Path exists but is not a file (is directory)`;
      }
    } else {
      errorMsg = `File does not exist: ${filePath}`;
    }
  } catch (err) {
    errorMsg = `Error checking file: ${err instanceof Error ? err.message : String(err)}`;
  }

  const passed = exists && isFile;

  return {
    type: 'file_exists',
    expected: file,
    actual: passed ? file : undefined,
    passed,
    message: passed ? undefined : errorMsg,
  };
}
