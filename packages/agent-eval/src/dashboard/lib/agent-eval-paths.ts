import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/**
 * Shared server-side path resolution for the dashboard API routes.
 *
 * The dashboard is launched by `agent-eval dashboard`, which sets
 * `AGENT_EVAL_DB` to `<repoRoot>/agent-eval.db` (see src/cli/dashboard.ts).
 * We derive everything else (repo root, CLI entrypoint, projects file) from
 * that single absolute anchor so the dashboard and the spawned CLI always
 * agree on the same DB and working tree.
 */
export function getDbPath(): string {
  return resolve(process.env['AGENT_EVAL_DB'] ?? 'agent-eval.db');
}

/** Repo root = the directory that holds the DB the dashboard reads. */
export function getRepoRoot(): string {
  return process.env['AGENT_EVAL_ROOT']
    ? resolve(process.env['AGENT_EVAL_ROOT'])
    : dirname(getDbPath());
}

/** Path to the persisted list of testable project locations. */
export function getProjectsFile(): string {
  return process.env['AGENT_EVAL_PROJECTS']
    ? resolve(process.env['AGENT_EVAL_PROJECTS'])
    : join(getRepoRoot(), 'agent-eval.projects.json');
}

/**
 * Path to the compiled agent-eval CLI entrypoint.
 *
 * Two layouts are in play. A published package puts the entrypoint at `<root>/bin/agent-eval.js`;
 * this monorepo keeps it at `<root>/packages/agent-eval/bin/agent-eval.js` and has no `bin/` at the
 * root. `AGENT_EVAL_ROOT` is `process.cwd()` at launch, so a dashboard started from the repo root
 * used to resolve a path that does not exist and every spawn died with MODULE_NOT_FOUND — which the
 * UI only showed as "error Waiting for plan… exit 1".
 *
 * The workspace path is checked first because a checkout also contains the source tree; either
 * entrypoint loads the same `dist/cli/index.js`.
 */
export function getCliPath(): string {
  const root = getRepoRoot();
  const candidates = [
    join(root, 'packages', 'agent-eval', 'bin', 'agent-eval.js'),
    join(root, 'bin', 'agent-eval.js'),
  ];
  return candidates.find((p) => existsSync(p)) ?? candidates[0]!;
}
