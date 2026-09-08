import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { getProjectsFile } from './agent-eval-paths';

interface StoredProject {
  path?: string;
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
