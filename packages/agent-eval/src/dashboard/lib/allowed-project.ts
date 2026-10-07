import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getProjectsFile } from './agent-eval-paths';

interface StoredProject {
  path?: string;
  /** Dashboard may read/scan/run evals, but must never write files into the project (eval stubs, configs). */
  readOnly?: boolean;
  /**
   * Where this project's `*.eval.yaml` live when they are kept outside the repo (S17: client repos are read-only, the
   * evals belong to the architect). Absolute, or relative to `path`. Default: `<path>/evals`.
   */
  evalsDir?: string;
  /**
   * Atlas config (`atlas.config.{mjs,js,ts,json}`) kept outside the repo — absolute, or relative to `path` (S18): explicit
   * `groups`, lint severities … for a client repo the tooling must not write into. Default: the config found in the project.
   */
  atlasConfig?: string;
  /** Overrides of the session-analysis rule thresholds (S25a), e.g. { "largeToolOutputChars": 50000 }. */
  sessionThresholds?: Record<string, unknown>;
  /** Expected behaviour for the session analyser (S25d): { stages, agents: { name: { requireSkills, requireDelegations, requireTools, forbidTools } }, mineInstructions }. */
  sessionExpect?: Record<string, unknown>;
  sessionPrices?: Record<string, unknown>;
  /** Optional add-ons switched on for this project (S27): { voice: { enabled, provider, specsDir } }. */
  addons?: Record<string, unknown>;
}

function storedProjects(): StoredProject[] {
  const file = getProjectsFile();
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8')) as unknown;
    return Array.isArray(parsed) ? (parsed as StoredProject[]) : [];
  } catch {
    return [];
  }
}

/**
 * Evals directory of an allowlisted project: `evalsDir` from `agent-eval.projects.json` (absolute or relative to the
 * project), else `<project>/evals`. The map, the spec editor, stub generation and dashboard-started runs all use it, so
 * evals kept outside a read-only client repo are visible and runnable from the dashboard.
 */
export function projectEvalsDir(rawProject: string): string {
  const project = resolve(rawProject);
  const stored = storedProjects().find((p) => p?.path && resolve(p.path) === project);
  const dir = stored?.evalsDir?.trim();
  return dir ? resolve(project, dir) : join(project, 'evals');
}

/** Atlas config file of an allowlisted project (`atlasConfig` in agent-eval.projects.json), or undefined = the project's own. */
export function projectAtlasConfig(rawProject: string): string | undefined {
  const project = resolve(rawProject);
  const stored = storedProjects().find((p) => p?.path && resolve(p.path) === project);
  const file = stored?.atlasConfig?.trim();
  return file ? resolve(project, file) : undefined;
}

/** Session-analysis threshold overrides of an allowlisted project (validated later by the analyser), or undefined. */
export function projectSessionThresholds(rawProject: string): Record<string, unknown> | undefined {
  const project = resolve(rawProject);
  const stored = storedProjects().find((p) => p?.path && resolve(p.path) === project);
  const t = stored?.sessionThresholds;
  return t && typeof t === 'object' && !Array.isArray(t) ? t : undefined;
}

/** Expected-behaviour config of an allowlisted project (validated later by the analyser), or undefined. */
export function projectSessionExpect(rawProject: string): Record<string, unknown> | undefined {
  const project = resolve(rawProject);
  const stored = storedProjects().find((p) => p?.path && resolve(p.path) === project);
  const t = stored?.sessionExpect;
  return t && typeof t === 'object' && !Array.isArray(t) ? t : undefined;
}

/** Price table of an allowlisted project (`sessionPrices`: model -> { input, output, cacheRead? } in USD per million tokens), or undefined. */
export function projectSessionPrices(rawProject: string): Record<string, unknown> | undefined {
  const project = resolve(rawProject);
  const stored = storedProjects().find((p) => p?.path && resolve(p.path) === project);
  const t = stored?.sessionPrices;
  return t && typeof t === 'object' && !Array.isArray(t) ? t : undefined;
}

/** True when `dir` is the project directory itself or lies under it. */
export function isInsideProject(dir: string, rawProject: string): boolean {
  return underPrefix(resolve(dir), resolve(rawProject));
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
  return storedProjects().some((p) => p?.path && resolve(p.path) === requested && p.readOnly === true);
}

/**
 * Where the dashboard may write an eval stub for this project: the project's evals directory, unless it lies inside a
 * read-only project (or under `AGENT_EVAL_READONLY_PATHS`). An external `evalsDir` of a read-only client repo is the
 * intended place for stubs, so it stays writable.
 */
export function writableEvalsDir(rawProject: string): { dir: string } | { error: string; status: number } {
  const allowed = existingAllowedProject(rawProject);
  if (!allowed) return { error: 'Not an allowlisted project directory', status: 400 };
  const dir = projectEvalsDir(allowed);
  const protectedByEnv = readOnlyPathPrefixes().some((p) => underPrefix(dir, p));
  if (protectedByEnv || (isInsideProject(dir, allowed) && isReadOnlyProject(allowed))) {
    return { error: `Project is read-only for the dashboard (readOnly in agent-eval.projects.json or AGENT_EVAL_READONLY_PATHS); set "evalsDir" outside the repo in agent-eval.projects.json to generate stubs there`, status: 403 };
  }
  return { dir };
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
