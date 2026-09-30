import { simpleGit } from 'simple-git';
import type { GitInfo } from '../types.js';

/**
 * Retrieve git metadata for the repository at `cwd`.
 *
 * Returns the current branch name, full 40-character commit SHA, and whether
 * the working tree has uncommitted changes.  Returns `null` when `cwd` is not
 * inside a git repository or when any git operation fails.
 */
export async function getGitInfo(cwd?: string): Promise<GitInfo | null> {
  try {
    const git = simpleGit({ baseDir: cwd });

    // Verify we're inside a git repo (throws otherwise).
    const isRepo = await git.checkIsRepo();
    if (!isRepo) return null;

    const [branch, log, status] = await Promise.all([
      git.revparse(['--abbrev-ref', 'HEAD']),
      git.log({ maxCount: 1, format: { hash: '%H' } }),
      git.status(),
    ]);

    const commit = log.latest?.hash ?? '';
    if (!commit) return null;

    return {
      branch: branch.trim(),
      commit,
      dirty: !status.isClean(),
    };
  } catch {
    return null;
  }
}
