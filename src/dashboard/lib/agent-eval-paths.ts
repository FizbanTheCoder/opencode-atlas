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

/** Path to the compiled agent-eval CLI entrypoint. */
export function getCliPath(): string {
  return join(getRepoRoot(), 'bin', 'agent-eval.js');
}
