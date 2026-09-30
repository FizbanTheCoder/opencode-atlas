import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Resolve a directory input to an absolute path.
 * Relative inputs are resolved against `base` (defaults to the process cwd).
 */
export function toAbsoluteDir(input: string, base: string = process.cwd()): string {
  return resolve(base, input);
}

/** Throw a clear error if `dir` is not an existing directory. */
export function assertDirExists(dir: string, label: string): void {
  if (!existsSync(dir)) {
    throw new Error(`${label} does not exist: ${dir}`);
  }
  if (!statSync(dir).isDirectory()) {
    throw new Error(`${label} is not a directory: ${dir}`);
  }
}

/**
 * Resolve the evals directory for a run.
 * Precedence: explicit `--evals-dir` flag > config `evals_dir`.
 * The result is always an absolute path.
 */
export function resolveEvalsDir(
  configEvalsDir: string,
  evalsDirOpt?: string,
  base: string = process.cwd(),
): string {
  return toAbsoluteDir(evalsDirOpt ?? configEvalsDir, base);
}

/**
 * Resolve the project directory (the root that contains `.opencode/`) used as
 * the runner cwd. Precedence: explicit `--project-dir`/`--cwd` flag > spec
 * `runner.cwd`. Returns an absolute path, or `undefined` when neither is set.
 */
export function resolveProjectDir(
  projectDirOpt?: string,
  specCwd?: string,
  base: string = process.cwd(),
): string | undefined {
  const chosen = projectDirOpt ?? specCwd;
  return chosen ? toAbsoluteDir(chosen, base) : undefined;
}

/**
 * Derive a human-readable project name.
 * Precedence: explicit `--project-name` flag > basename of the project path.
 * Returns `undefined` when there is no project (run is "unassigned").
 */
export function resolveProjectName(
  projectNameOpt?: string,
  projectPath?: string,
): string | undefined {
  if (projectNameOpt?.trim()) return projectNameOpt.trim();
  if (!projectPath) return undefined;
  const parts = projectPath.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : undefined;
}
