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
 * Resolve the repository's current HEAD to a commit sha. Kept separate from `resolveRefCommit` so
 * the no-ref path keeps its original failure mode (`git worktree add ... HEAD`) instead of turning a
 * missing-HEAD repo into a "ref" error naming `HEAD` as if the user had typed it.
 */
function headCommit(abs: string): string {
  try {
    return execFileSync('git', ['-C', abs, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'HEAD'; // let `git worktree add` produce its own error for an empty repo
  }
}

/**
 * Resolve `ref` to a commit sha, or throw an error that names it.
 *
 * `git rev-parse --verify <ref>^{commit}` is the cheap explicit check: it accepts anything git can
 * turn into a commit (branch, tag, sha, `HEAD~2`, `origin/main`) and rejects a typo, a deleted
 * branch, or an object that is not a commit (a tree/blob sha). Falling back to HEAD on failure
 * would be the one failure mode that makes this feature lie to the user, so we never do it.
 */
function resolveRefCommit(abs: string, ref: string): string {
  try {
    return execFileSync('git', ['-C', abs, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    throw new Error(
      `Unknown git ref "${ref}" in ${abs}: it does not resolve to a commit. ` +
        `Check the branch/tag name (e.g. \`git -C ${abs} branch --all\`); the run is not started.`,
    );
  }
}

/**
 * Prepare an isolated workspace for a single eval run so that files an agent
 * creates or edits never leak into the project, the agent-eval repo, or another
 * run.
 *
 * - `none`    → run in `projectDir` directly (no isolation).
 * - `worktree`→ a detached `git worktree` at HEAD, or at `ref` when given (fast; requires a git repo).
 * - `copy`    → a filtered filesystem copy (excludes `.git`, `node_modules`).
 *
 * `ref` (branch / tag / sha) selects the commit the worktree is checked out at, so a run can
 * evaluate another branch without touching the project's own checkout (#35). It is only meaningful
 * for `worktree`; the other modes ignore it, which is why the CLI refuses a ref without worktree
 * isolation. Omitted → HEAD, exactly as before.
 *
 * The returned `cleanup()` is idempotent and safe to call in a `finally`.
 */
export function prepareWorkspace(projectDir: string, mode: IsolationMode, ref?: string): Workspace {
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
    // Validate before creating anything, so a bad ref fails without leaving a temp dir behind.
    const wanted = ref?.trim() ? ref.trim() : 'HEAD';
    const commit = wanted === 'HEAD' ? headCommit(abs) : resolveRefCommit(abs, wanted);
    const base = mkdtempSync(join(tmpdir(), 'agent-eval-ws-'));
    const wt = join(base, 'work'); // must not pre-exist for `git worktree add`
    // The resolved sha, not the ref: the ref must not move between the check and the checkout.
    try {
      execFileSync('git', ['-C', abs, 'worktree', 'add', '--detach', wt, commit], { stdio: 'ignore' });
    } catch (err) {
      rmSync(base, { recursive: true, force: true });
      throw new Error(
        `Could not create a worktree for "${wanted}" (${commit}) in ${abs}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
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
