import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { getCliPath, getRepoRoot } from '../../src/dashboard/lib/agent-eval-paths';

// The dashboard spawns the CLI for Run Evals, voice runs and train, and all three go through
// `getCliPath`. It derived `<repoRoot>/bin/agent-eval.js`, but this is a monorepo: the entrypoint
// is `packages/agent-eval/bin/agent-eval.js` and no `bin/` exists at the repo root. Every spawn
// failed with `Cannot find module .../opencode-atlas/bin/agent-eval.js`, and the UI showed nothing
// but "error Waiting for plan… exit 1".
//
// The root is `process.cwd()` at launch (see src/cli/dashboard.ts), which is why this only shows up
// when the dashboard is started from the repository root.
describe('getCliPath', () => {
  const saved = { root: process.env['AGENT_EVAL_ROOT'], db: process.env['AGENT_EVAL_DB'] };

  afterEach(() => {
    for (const [k, v] of [
      ['AGENT_EVAL_ROOT', saved.root],
      ['AGENT_EVAL_DB', saved.db],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('points at a CLI entrypoint that exists on disk', () => {
    const cli = getCliPath();
    expect(existsSync(cli), `CLI entrypoint missing at ${cli}`).toBe(true);
  });

  it('resolves the entrypoint when the root is the monorepo root', () => {
    // tests/dashboard -> tests -> agent-eval -> packages -> opencode-atlas is four levels up, and
    // that root has no bin/ — the entrypoint is under packages/agent-eval/.
    process.env['AGENT_EVAL_ROOT'] = join(import.meta.dirname, '..', '..', '..', '..');
    const cli = getCliPath();
    expect(existsSync(cli), `CLI entrypoint missing at ${cli}`).toBe(true);
  });

  it('still honours a published layout that puts bin/ at the root', () => {
    const flat = join(import.meta.dirname, '..', '..');
    process.env['AGENT_EVAL_ROOT'] = flat;
    const cli = getCliPath();
    expect(existsSync(cli), `CLI entrypoint missing at ${cli}`).toBe(true);
  });

  it('stays inside the repo root', () => {
    expect(getCliPath().startsWith(getRepoRoot())).toBe(true);
  });
});