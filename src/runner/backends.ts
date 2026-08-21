/** Agent execution backends that can run eval specs. */
export type EvalBackend = 'opencode' | 'copilot';

const BACKENDS: EvalBackend[] = ['opencode', 'copilot'];

/**
 * Resolve CLI/config runner selection into concrete backends.
 * `cli` is a special non-backend path (deterministic stub / override).
 */
export function resolveBackends(selection: string): EvalBackend[] | 'cli' {
  const s = selection.trim().toLowerCase();
  if (s === 'cli') return 'cli';
  if (s === 'all') return [...BACKENDS];
  if (s === 'copilot') return ['copilot'];
  if (s === 'opencode') return ['opencode'];
  throw new Error(
    `Invalid runner "${selection}" (expected opencode|copilot|all|cli)`,
  );
}
