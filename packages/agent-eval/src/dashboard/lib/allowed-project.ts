import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { getProjectsFile } from './agent-eval-paths';

interface StoredProject {
  path?: string;
  /** Dashboard may read/scan/run evals, but must never write files into the project (eval stubs, configs). */
  readOnly?: boolean;
}

/**
 * Paths (or path prefixes) that must never be written to by the dashboard, regardless of the projects file:
 * `AGENT_EVAL_READONLY_PATHS="C:/clients;D:/other"` (separator `;` or `:` on POSIX). Case-insensitive on Windows.
 */
export function readOnlyPathPrefixes(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env['AGENT_EVAL_READONLY_PATHS']?.trim();
  if (!raw) return [];
  const sep = process.platform === 'win32' ? ';' : /[;:]/;
  return raw.split(sep).map((s) => s.trim()).filter(Boolean).map((s) => resolve(s));
}

function underPrefix(path: string, prefix: string): boolean {
  const a = process.platform === 'win32' ? path.toLowerCase() : path;
  const b = process.platform === 'win32' ? prefix.toLowerCase() : prefix;
  return a === b || a.startsWith(b.endsWith('\\') || b.endsWith('/') ? b : b + (process.platform === 'win32' ? '\\' : '/'));
}

/** True when the project is marked `readOnly` in the projects file or lies under `AGENT_EVAL_READONLY_PATHS`. */
export function isReadOnlyProject(rawProject: string): boolean {
  const requested = resolve(rawProject);
  if (readOnlyPathPrefixes().some((p) => underPrefix(requested, p))) return true;
  const file = getProjectsFile();
  if (!existsSync(file)) return false;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8')) as unknown;
    if (!Array.isArray(parsed)) return false;
    return (parsed as StoredProject[]).some((p) => p?.path && resolve(p.path) === requested && p.readOnly === true);
  } catch {
    return false;
  }
}

/** Allowlisted, existing project that the dashboard is allowed to write into (not read-only). */
export function existingWritableProject(rawProject: string): { path: string } | { error: string; status: number } {
  const allowed = existingAllowedProject(rawProject);
  if (!allowed) return { error: 'Not an allowlisted project directory', status: 400 };
  if (isReadOnlyProject(allowed)) return { error: 'Project is read-only for the dashboard (readOnly in agent-eval.projects.json or AGENT_EVAL_READONLY_PATHS)', status: 403 };
  return { path: allowed };
}

/**
 * Resolve `rawProject` only when it matches a path stored in
 * `agent-eval.projects.json`. Prevents dashboard APIs from reading or
 * spawning evals against an arbitrary filesystem path.
 */
export function resolveAllowedProject(rawProject: string): string | null {
  const requested = resolve(rawProject);
  const file = getProjectsFile();
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8')) as unknown;
    if (!Array.isArray(parsed)) return null;
    for (const p of parsed as StoredProject[]) {
      if (!p?.path) continue;
      if (resolve(p.path) === requested) return requested;
    }
  } catch {
    return null;
  }
  return null;
}

/** Allowlisted project that still exists as a directory. */
export function existingAllowedProject(rawProject: string): string | null {
  const allowed = resolveAllowedProject(rawProject);
  if (!allowed || !existsSync(allowed) || !statSync(allowed).isDirectory()) {
    return null;
  }
  return allowed;
}
