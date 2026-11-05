import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, existsSync, mkdirSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareWorkspace, isGitRepo } from '../../src/runner/isolation.js';

function initGitRepo(dir: string): void {
  execFileSync('git', ['-C', dir, 'init', '-q']);
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'a@b.c']);
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test']);
  writeFileSync(join(dir, 'tracked.txt'), 'hello');
  execFileSync('git', ['-C', dir, 'add', '-A']);
  execFileSync('git', ['-C', dir, 'commit', '-q', '-m', 'init']);
}

/** Commit `content` as `file` on a new branch, then return to the original branch. */
function commitOnBranch(dir: string, branch: string, file: string, content: string): string {
  const original = execFileSync('git', ['-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD']).toString().trim();
  execFileSync('git', ['-C', dir, 'checkout', '-q', '-b', branch]);
  writeFileSync(join(dir, file), content);
  execFileSync('git', ['-C', dir, 'add', '-A']);
  execFileSync('git', ['-C', dir, 'commit', '-q', '-m', `on ${branch}`]);
  const sha = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD']).toString().trim();
  execFileSync('git', ['-C', dir, 'checkout', '-q', original]);
  return sha;
}

/** Parsed `git worktree list` entries, for leak assertions. */
function worktreeList(dir: string): string[] {
  return execFileSync('git', ['-C', dir, 'worktree', 'list', '--porcelain'])
    .toString()
    .split('\n')
    .filter((l) => l.startsWith('worktree '))
    .map((l) => l.slice('worktree '.length).trim());
}

/** HEAD's sha as git reports it inside `dir` (the worktree root), via realpath so the
 *  comparison survives `/var` → `/private/var` (issue #47).
 *
 *  `realpathSync.native`, not `realpathSync`: the JS version keeps the name it was given, so on
 *  Windows a path addressed by its 8.3 short name (`C:\Users\RUNNER~1\…`) stays short while git
 *  reports the same directory by its long name — the two never match. The native call
 *  canonicalises through the OS, so both sides are the same path. */
function headSha(dir: string): string {
  return execFileSync('git', ['-C', realpathSync.native(dir), 'rev-parse', 'HEAD']).toString().trim();
}

describe('prepareWorkspace', () => {
  let tmp: string;
  beforeEach(() => { tmp = mkdtempSync(join(tmpdir(), 'iso-test-')); });
  afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

  describe('none', () => {
    it('returns the project dir with a no-op cleanup', () => {
      const ws = prepareWorkspace(tmp, 'none');
      expect(ws.dir).toBe(tmp);
      writeFileSync(join(tmp, 'x.txt'), '1');
      ws.cleanup();
      expect(existsSync(tmp)).toBe(true); // none must NOT delete the project
    });
  });

  describe('worktree', () => {
    it('A1: isolates writes at HEAD and discards them on cleanup, leaving the repo clean', { timeout: 20_000 }, () => {
      const proj = join(tmp, 'proj');
      mkdirSync(proj);
      initGitRepo(proj);
      expect(isGitRepo(proj)).toBe(true);

      const ws = prepareWorkspace(proj, 'worktree');
      expect(ws.dir).not.toBe(proj);
      // Worktree is checked out at HEAD → has the committed file.
      expect(existsSync(join(ws.dir, 'tracked.txt'))).toBe(true);

      // A file written in the workspace does not leak into the project.
      writeFileSync(join(ws.dir, 'leaked.txt'), 'side effect');
      expect(existsSync(join(proj, 'leaked.txt'))).toBe(false);

      ws.cleanup();
      expect(existsSync(ws.dir)).toBe(false);
      // Project working tree is clean and unchanged.
      const status = execFileSync('git', ['-C', proj, 'status', '--porcelain']).toString();
      expect(status.trim()).toBe('');
      expect(existsSync(join(proj, 'leaked.txt'))).toBe(false);
    });

    it('throws for a non-git project', () => {
      expect(() => prepareWorkspace(tmp, 'worktree')).toThrow(/requires a git repository/);
    });

    it('gives each repeat its own worktree so writes cannot be seen by another execution', { timeout: 20_000 }, () => {
      const proj = join(tmp, 'proj');
      mkdirSync(proj);
      initGitRepo(proj);

      const a = prepareWorkspace(proj, 'worktree');
      const b = prepareWorkspace(proj, 'worktree');
      expect(a.dir).not.toBe(b.dir);
      expect(a.dir).not.toBe(proj);

      writeFileSync(join(a.dir, 'from-a.spec'), 'created by repeat A');
      expect(existsSync(join(b.dir, 'from-a.spec'))).toBe(false);
      expect(existsSync(join(proj, 'from-a.spec'))).toBe(false);

      a.cleanup();
      b.cleanup();
      expect(existsSync(join(proj, 'from-a.spec'))).toBe(false);
      const status = execFileSync('git', ['-C', proj, 'status', '--porcelain']).toString();
      expect(status.trim()).toBe('');
    });
  });

  describe('worktree with a ref', () => {
    it('R1: with no ref still checks out HEAD (unchanged behaviour for existing callers)', { timeout: 20_000 }, () => {
      const proj = join(tmp, 'proj');
      mkdirSync(proj);
      initGitRepo(proj);
      commitOnBranch(proj, 'feature/x', 'only-on-feature.txt', 'x');

      const ws = prepareWorkspace(proj, 'worktree');
      try {
        expect(headSha(ws.dir)).toBe(headSha(proj));
        expect(existsSync(join(ws.dir, 'only-on-feature.txt'))).toBe(false);
      } finally {
        ws.cleanup();
      }
    });

    it('R2: checks out the given branch at ITS commit, not at HEAD', { timeout: 20_000 }, () => {
      const proj = join(tmp, 'proj');
      mkdirSync(proj);
      initGitRepo(proj);
      const branchSha = commitOnBranch(proj, 'feature/y', 'only-on-feature.txt', 'y');
      // The current branch moved on, so HEAD != the ref.
      expect(headSha(proj)).not.toBe(branchSha);

      const ws = prepareWorkspace(proj, 'worktree', 'feature/y');
      try {
        expect(realpathSync(ws.dir)).not.toBe(realpathSync(proj));
        expect(headSha(ws.dir)).toBe(branchSha);
        // The file that only exists on the ref's commit is present here, absent at HEAD.
        expect(existsSync(join(ws.dir, 'only-on-feature.txt'))).toBe(true);
      } finally {
        ws.cleanup();
      }
    });

    it('R3: accepts a sha and a tag, not just branch names', { timeout: 20_000 }, () => {
      const proj = join(tmp, 'proj');
      mkdirSync(proj);
      initGitRepo(proj);
      const sha = commitOnBranch(proj, 'feature/z', 'only-on-feature.txt', 'z');
      // The tag goes on the feature commit itself, so it must resolve to the same sha.
      execFileSync('git', ['-C', proj, 'tag', 'v1', sha]);

      for (const ref of [sha, 'v1']) {
        const ws = prepareWorkspace(proj, 'worktree', ref);
        try {
          expect(headSha(ws.dir)).toBe(sha);
        } finally {
          ws.cleanup();
        }
      }
    });

    it('R4: throws a clear error naming a nonexistent ref instead of silently using HEAD', { timeout: 20_000 }, () => {
      const proj = join(tmp, 'proj');
      mkdirSync(proj);
      initGitRepo(proj);
      const before = worktreeList(proj);

      expect(() => prepareWorkspace(proj, 'worktree', 'no-such-branch')).toThrow(/no-such-branch/);
      // The failure must not leave a half-made workspace behind, nor silently fall back to HEAD.
      expect(worktreeList(proj)).toEqual(before);
    });

    it('R5: cleanup leaves the source repo, its checkout and worktree list untouched', { timeout: 20_000 }, () => {
      const proj = join(tmp, 'proj');
      mkdirSync(proj);
      initGitRepo(proj);
      commitOnBranch(proj, 'feature/w', 'only-on-feature.txt', 'w');
      const projHead = headSha(proj);
      const branchBefore = execFileSync('git', ['-C', proj, 'rev-parse', '--abbrev-ref', 'HEAD']).toString().trim();
      const before = worktreeList(proj);

      const ws = prepareWorkspace(proj, 'worktree', 'feature/w');
      writeFileSync(join(ws.dir, 'leaked.txt'), 'side effect');
      ws.cleanup();

      // Idempotent: a second cleanup must not throw or change anything.
      ws.cleanup();

      expect(existsSync(ws.dir)).toBe(false);
      // The project is still on its own branch at its own commit, with a clean tree.
      expect(execFileSync('git', ['-C', proj, 'rev-parse', '--abbrev-ref', 'HEAD']).toString().trim()).toBe(branchBefore);
      expect(headSha(proj)).toBe(projHead);
      expect(execFileSync('git', ['-C', proj, 'status', '--porcelain']).toString().trim()).toBe('');
      expect(existsSync(join(proj, 'leaked.txt'))).toBe(false);
      expect(existsSync(join(proj, 'only-on-feature.txt'))).toBe(false);
      // No leaked worktree registration.
      expect(worktreeList(proj)).toEqual(before);
    });

    it('R6: rejects a ref that names a non-commit (a tree/blob) rather than checking it out', { timeout: 20_000 }, () => {
      const proj = join(tmp, 'proj');
      mkdirSync(proj);
      initGitRepo(proj);
      const blob = execFileSync('git', ['-C', proj, 'rev-parse', 'HEAD:tracked.txt']).toString().trim();
      expect(() => prepareWorkspace(proj, 'worktree', blob)).toThrow(blob);
    });

    it('R7: a ref with isolation none/copy is ignored there (the ref is a worktree-only concept)', () => {
      const proj = join(tmp, 'proj');
      mkdirSync(proj);
      initGitRepo(proj);

      // none → the project dir itself, exactly as before; no git worktree is created.
      const wsNone = prepareWorkspace(proj, 'none', 'feature/whatever');
      expect(wsNone.dir).toBe(proj);
      wsNone.cleanup();
      expect(existsSync(proj)).toBe(true);
    });

    it('R8: worktree list comparison holds under macOS /var → /private/var realpath behaviour', { timeout: 20_000 }, () => {
      // Skipped where the temp dir is not behind a symlink; the assertion below would be vacuous there.
      const proj = join(tmp, 'proj');
      mkdirSync(proj);
      initGitRepo(proj);
      commitOnBranch(proj, 'feature/real', 'only-on-feature.txt', 'r');

      // git reports realpaths; compare through realpathSync like the production code does.
      const listed = worktreeList(proj).map((p) => realpathSync.native(p));
      expect(
        listed,
        `listed=${JSON.stringify(listed)} proj=${JSON.stringify(realpathSync.native(proj))}`,
      ).toContain(realpathSync.native(proj));

      const ws = prepareWorkspace(proj, 'worktree', 'feature/real');
      try {
        expect(listed).not.toContain(realpathSync.native(ws.dir));
        expect(headSha(ws.dir)).toBe(execFileSync('git', ['-C', proj, 'rev-parse', 'feature/real']).toString().trim());
      } finally {
        ws.cleanup();
      }
      expect(worktreeList(proj).map((p) => realpathSync.native(p))).toEqual(listed);
    });
  });

  describe('copy', () => {
    it('A2: copies project files excluding .git/node_modules and cleans up', () => {
      const proj = join(tmp, 'proj');
      mkdirSync(proj);
      writeFileSync(join(proj, 'file.txt'), 'data');
      mkdirSync(join(proj, '.git'));
      writeFileSync(join(proj, '.git', 'HEAD'), 'ref');
      mkdirSync(join(proj, 'node_modules'));
      writeFileSync(join(proj, 'node_modules', 'dep.js'), 'x');

      const ws = prepareWorkspace(proj, 'copy');
      expect(ws.dir).not.toBe(proj);
      expect(existsSync(join(ws.dir, 'file.txt'))).toBe(true);
      expect(existsSync(join(ws.dir, '.git'))).toBe(false);
      expect(existsSync(join(ws.dir, 'node_modules'))).toBe(false);

      // Writes in the copy do not touch the original.
      writeFileSync(join(ws.dir, 'new.txt'), 'y');
      expect(existsSync(join(proj, 'new.txt'))).toBe(false);

      ws.cleanup();
      expect(existsSync(ws.dir)).toBe(false);
      expect(existsSync(join(proj, 'file.txt'))).toBe(true);
    });
  });

  it('throws for a missing project directory', () => {
    expect(() => prepareWorkspace(join(tmp, 'nope'), 'copy')).toThrow(/not found/);
  });
});
