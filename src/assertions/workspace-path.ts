import { isAbsolute, relative, resolve, sep } from 'node:path';

/**
 * Resolve `file` against `cwd` and reject paths that leave the workspace.
 * Absolute paths are allowed only when they still resolve inside `cwd`.
 */
export function resolveWorkspacePath(file: string, cwd: string): string {
  if (!file) {
    throw new Error('Path escapes workspace: (empty path)');
  }
  const base = resolve(cwd);
  const resolved = resolve(base, file);
  const rel = relative(base, resolved);
  if (rel === '') return resolved;
  const escaped =
    isAbsolute(rel) ||
    rel === '..' ||
    rel.startsWith(`..${sep}`) ||
    rel.startsWith('../');
  if (escaped) {
    throw new Error(`Path escapes workspace: ${file}`);
  }
  return resolved;
}

/** Assertion-shaped failure used by file/custom/guideline checks. */
export function workspaceEscapeResult(
  type: string,
  file: string,
  err: unknown,
): { type: string; expected: string; actual: undefined; passed: false; message: string } {
  const message = err instanceof Error ? err.message : String(err);
  return {
    type,
    expected: file,
    actual: undefined,
    passed: false,
    message: message.includes('escapes workspace')
      ? message
      : `Path escapes workspace: ${file}`,
  };
}
