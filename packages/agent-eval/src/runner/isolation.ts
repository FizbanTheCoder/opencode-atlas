import { mkdtempSync, rmSync, existsSync, statSync, cpSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve, basename } from 'node:path';

/** How each eval run is isolated from other runs and from the project on disk. */
export type IsolationMode = 'none' | 'worktree' | 'copy';

export interface Workspace {
  /** Directory the agent should run in for this execution. */
  dir: string;
  /** Tear down the workspace (idempotent, never throws). */
  cleanup: () => void;
}

const noop = () => {};

/** True when `dir` is inside a git working tree. */
export function isGitRepo(dir: string): boolean {
  try {
    execFileSync('git', ['-C', dir, 'rev-parse', '--is-inside-work-tree'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Prepare an isolated workspace for a single eval run so that files an agent
 * creates or edits never leak into the project, the agent-eval repo, or another
 * run.
 *
 * - `none`    → run in `projectDir` directly (no isolation).
 * - `worktree`→ a detached `git worktree` at HEAD (fast; requires a git repo).
 * - `copy`    → a filtered filesystem copy (excludes `.git`, `node_modules`).
 *
 * The returned `cleanup()` is idempotent and safe to call in a `finally`.
 */
export function prepareWorkspace(projectDir: string, mode: IsolationMode): Workspace {
  const abs = resolve(projectDir);
  if (!existsSync(abs) || !statSync(abs).isDirectory()) {
    throw new Error(`Project directory not found: ${abs}`);
  }

  if (mode === 'none') {
    return { dir: abs, cleanup: noop };
  }

  if (mode === 'worktree') {
    if (!isGitRepo(abs)) {
      throw new Error(
        `--isolation worktree requires a git repository at ${abs}; use --isolation copy for non-git projects.`,
      );
    }
    const base = mkdtempSync(join(tmpdir(), 'agent-eval-ws-'));
    const wt = join(base, 'work'); // must not pre-exist for `git worktree add`
    execFileSync('git', ['-C', abs, 'worktree', 'add', '--detach', wt, 'HEAD'], { stdio: 'ignore' });
    return {
      dir: wt,
      cleanup: () => {
        try {
          execFileSync('git', ['-C', abs, 'worktree', 'remove', '--force', wt], { stdio: 'ignore' });
        } catch {
          /* ignore */
        }
        try {
          rmSync(base, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      },
    };
  }

  // copy
  const dest = mkdtempSync(join(tmpdir(), 'agent-eval-ws-'));
  cpSync(abs, dest, {
    recursive: true,
    filter: (src) => {
      const b = basename(src);
      return b !== '.git' && b !== 'node_modules';
    },
  });
  return {
    dir: dest,
    cleanup: () => {
      try {
        rmSync(dest, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    },
  };
}
