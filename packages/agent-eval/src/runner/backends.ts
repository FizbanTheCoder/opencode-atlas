/** Agent execution backends that can run eval specs. */
export type EvalBackend = 'opencode' | 'copilot' | 'claude';

/** Backends `all` always includes; `claude` joins only when the binary is installed. */
const ALWAYS_BACKENDS: EvalBackend[] = ['opencode', 'copilot'];

export interface ResolveBackendsOptions {
  /** Whether `claude` is on PATH (see `isClaudeAvailable`); `all` adds it only then. */
  claudeAvailable?: boolean;
}

/**
 * Resolve CLI/config runner selection into concrete backends.
 * `cli` is a special non-backend path (deterministic stub / override).
 * `claude` selected explicitly is always returned (the runner reports a
 * missing binary); `all` includes it only when `opts.claudeAvailable`.
 */
export function resolveBackends(selection: string, opts: ResolveBackendsOptions = {}): EvalBackend[] | 'cli' {
  const s = selection.trim().toLowerCase();
  if (s === 'cli') return 'cli';
  if (s === 'all') return opts.claudeAvailable ? [...ALWAYS_BACKENDS, 'claude'] : [...ALWAYS_BACKENDS];
  if (s === 'copilot') return ['copilot'];
  if (s === 'opencode') return ['opencode'];
  if (s === 'claude') return ['claude'];
  throw new Error(
    `Invalid runner "${selection}" (expected opencode|copilot|claude|all|cli)`,
  );
}
