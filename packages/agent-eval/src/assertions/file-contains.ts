import { existsSync, readFileSync } from 'node:fs';
import type { AssertionResult } from '../types.js';
import { resolveWorkspacePath, workspaceEscapeResult } from './workspace-path.js';

/**
 * Assert that a file exists and contains specific content.
 * Supports both substring matching (value) and regex patterns (pattern).
 * 
 * Pattern supports PCRE-style inline flags: (?s) for dotall, (?i) for case-insensitive, etc.
 * Example: "(?s)Feature:.*Scenario" enables dotall mode for multiline matching.
 * 
 * @param file - File path (relative paths resolved against cwd)
 * @param value - Substring to search for (if provided)
 * @param pattern - Regex pattern to match (if provided, takes precedence over value)
 * @param cwd - Base directory for resolving relative paths (default: process.cwd())
 * @returns Assertion result indicating pass/fail
 */
export function assertFileContains(
  file: string,
  value?: string,
  pattern?: string,
  cwd?: string,
): AssertionResult {
  const basePath = cwd ?? process.cwd();
  let filePath: string;
  try {
    filePath = resolveWorkspacePath(file, basePath);
  } catch (err) {
    return workspaceEscapeResult('file_contains', file, err);
  }

  // First check if file exists
  if (!existsSync(filePath)) {
    return {
      type: 'file_contains',
      expected: pattern ?? value ?? '(no pattern/value provided)',
      actual: undefined,
      passed: false,
      message: `File does not exist: ${filePath}`,
    };
  }

  // Read file content
  let content: string;
  try {
    content = readFileSync(filePath, 'utf-8');
  } catch (err) {
    return {
      type: 'file_contains',
      expected: pattern ?? value ?? '(no pattern/value provided)',
      actual: undefined,
      passed: false,
      message: `Error reading file: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // Check pattern or value
  let passed = false;
  let errorMsg: string | undefined;
  const expectedStr = pattern ?? value;

  if (!expectedStr) {
    return {
      type: 'file_contains',
      expected: '(no pattern/value provided)',
      actual: undefined,
      passed: false,
      message: 'Neither pattern nor value provided for file_contains assertion',
    };
  }

  if (pattern) {
    // Regex matching - extract PCRE-style flags like (?s), (?i), (?m)
    try {
      let regexPattern = pattern;
      let flags = '';
      
      // Convert (?flags) prefix to JavaScript regex flags
      const flagMatch = pattern.match(/^\(\?([smix]+)\)/);
      if (flagMatch && flagMatch[1]) {
        flags = flagMatch[1];
        regexPattern = pattern.slice(flagMatch[0].length);
      }
      
      const regex = new RegExp(regexPattern, flags);
      passed = regex.test(content);
      if (!passed) {
        errorMsg = `File content does not match pattern: ${pattern}`;
      }
    } catch (err) {
      errorMsg = `Invalid regex pattern: ${err instanceof Error ? err.message : String(err)}`;
    }
  } else if (value) {
    // Substring matching
    passed = content.includes(value);
    if (!passed) {
      errorMsg = `File does not contain: "${value}"`;
    }
  }

  return {
    type: 'file_contains',
    expected: expectedStr,
    actual: passed ? expectedStr : undefined,
    passed,
    message: passed ? undefined : errorMsg,
  };
}
