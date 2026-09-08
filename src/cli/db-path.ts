import { resolve } from 'node:path';

/**
 * Single DB path used by `run`, `history`, `compare`, and `dashboard`.
 * Precedence: `AGENT_EVAL_DB` env > config `storage` > `./agent-eval.db`.
 */
export function resolveDbPath(opts?: {
  env?: NodeJS.ProcessEnv;
  configStorage?: string;
  cwd?: string;
}): string {
  const env = opts?.env ?? process.env;
  const fromEnv = env['AGENT_EVAL_DB']?.trim();
  if (fromEnv) return resolve(fromEnv);
  const storage = opts?.configStorage?.trim() || './agent-eval.db';
  return resolve(opts?.cwd ?? process.cwd(), storage);
}

/** `--ci` without `--threshold` uses `config.ci.threshold` (percent 0–100). */
export function resolveCliThresholdPct(
  opts: { threshold?: string; ci?: boolean },
  configThreshold: number,
): string | undefined {
  if (opts.threshold !== undefined && opts.threshold !== '') return opts.threshold;
  if (opts.ci) return String(configThreshold);
  return undefined;
}

/** Spec timeout wins, then config `runner.timeout`. */
export function resolveRunTimeout(
  specTimeout?: number,
  configTimeout?: number,
): number | undefined {
  return specTimeout ?? configTimeout;
}
