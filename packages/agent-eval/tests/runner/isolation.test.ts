import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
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
