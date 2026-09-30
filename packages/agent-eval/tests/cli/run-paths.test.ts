import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, isAbsolute } from 'node:path';
import {
  toAbsoluteDir,
  assertDirExists,
  resolveEvalsDir,
  resolveProjectDir,
  resolveProjectName,
} from '../../src/cli/run-paths.js';

describe('run-paths', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'run-paths-'));
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  describe('toAbsoluteDir', () => {
    it('returns absolute paths unchanged', () => {
      expect(toAbsoluteDir('/a/b/c')).toBe(resolve('/a/b/c'));
    });

    it('resolves relative paths against the base', () => {
      expect(toAbsoluteDir('evals', '/root')).toBe(resolve('/root/evals'));
    });

    it('always returns an absolute path', () => {
      expect(isAbsolute(toAbsoluteDir('some/rel/dir', '/base'))).toBe(true);
    });
  });

  describe('assertDirExists', () => {
    it('does not throw for an existing directory', () => {
      expect(() => assertDirExists(tmp, 'test dir')).not.toThrow();
    });

    it('throws for a missing directory', () => {
      expect(() => assertDirExists(join(tmp, 'nope'), 'evals directory')).toThrow(
        /evals directory does not exist/,
      );
    });

    it('throws when the path is a file, not a directory', () => {
      const file = join(tmp, 'a-file.txt');
      writeFileSync(file, 'hi');
      expect(() => assertDirExists(file, 'project directory')).toThrow(
        /project directory is not a directory/,
      );
    });
  });

  describe('resolveEvalsDir', () => {
    it('prefers the explicit flag over config', () => {
      const result = resolveEvalsDir('./config-evals', 'flag-evals', '/base');
      expect(result).toBe(resolve('/base/flag-evals'));
    });

    it('falls back to config when no flag is given', () => {
      const result = resolveEvalsDir('./config-evals', undefined, '/base');
      expect(result).toBe(resolve('/base/config-evals'));
    });

    it('keeps absolute inputs absolute', () => {
      expect(resolveEvalsDir('/abs/config', undefined, '/base')).toBe(resolve('/abs/config'));
      expect(resolveEvalsDir('/ignored', '/abs/flag', '/base')).toBe(resolve('/abs/flag'));
    });
  });

  describe('resolveProjectDir', () => {
    it('prefers the flag over the spec cwd', () => {
      expect(resolveProjectDir('flag-proj', 'spec-proj', '/base')).toBe(resolve('/base/flag-proj'));
    });

    it('falls back to the spec cwd', () => {
      expect(resolveProjectDir(undefined, 'spec-proj', '/base')).toBe(resolve('/base/spec-proj'));
    });

    it('returns undefined when neither is provided', () => {
      expect(resolveProjectDir(undefined, undefined, '/base')).toBeUndefined();
    });

    it('resolves to an absolute path', () => {
      const dir = resolve('/base', 'proj');
      expect(resolveProjectDir('proj', undefined, '/base')).toBe(dir);
    });
  });

  describe('resolveProjectName', () => {
    it('prefers the explicit name flag', () => {
      expect(resolveProjectName('My Project', '/abs/other')).toBe('My Project');
    });

    it('derives the name from the project path basename', () => {
      expect(resolveProjectName(undefined, '/home/user/greeter-project')).toBe('greeter-project');
      expect(resolveProjectName(undefined, '/home/user/greeter-project/')).toBe('greeter-project');
      expect(resolveProjectName('  ', 'C:\\work\\calc-project')).toBe('calc-project');
    });

    it('returns undefined when there is no project', () => {
      expect(resolveProjectName(undefined, undefined)).toBeUndefined();
      expect(resolveProjectName('', undefined)).toBeUndefined();
    });
  });

  it('integrates: real temp dirs pass assertion', () => {
    const evals = join(tmp, 'evals');
    mkdirSync(evals);
    const resolved = resolveEvalsDir('./evals', undefined, tmp);
    expect(resolved).toBe(join(tmp, 'evals'));
    expect(() => assertDirExists(resolved, 'evals directory')).not.toThrow();
  });
});
