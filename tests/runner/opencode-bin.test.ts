import { describe, it, expect } from 'vitest';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { resolveOpenCodeExecutable } from '../../src/runner/opencode-bin.js';

describe('resolveOpenCodeExecutable', () => {
  it('prefers an explicit configured path', () => {
    expect(resolveOpenCodeExecutable('C:\\tools\\opencode.exe', 'win32', {})).toBe(
      'C:\\tools\\opencode.exe',
    );
  });

  it('prefers AGENT_EVAL_OPENCODE_BIN over the platform default', () => {
    expect(
      resolveOpenCodeExecutable(undefined, 'win32', { AGENT_EVAL_OPENCODE_BIN: '/stub/opencode' }),
    ).toBe('/stub/opencode');
  });

  it('defaults to opencode.exe on Windows when no npm prefix is known', () => {
    expect(resolveOpenCodeExecutable(undefined, 'win32', {})).toBe('opencode.exe');
  });

  it('prefers opencode.exe over the npm .cmd shim', () => {
    const appdata = join(tmpdir(), `npm-exe-${Date.now()}`);
    const bin = join(appdata, 'npm', 'node_modules', 'opencode-ai', 'bin');
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(appdata, 'npm'), { recursive: true });
    const exe = join(bin, 'opencode.exe');
    const shim = join(appdata, 'npm', 'opencode.cmd');
    writeFileSync(exe, '');
    writeFileSync(shim, '@echo off\n');
    try {
      expect(resolveOpenCodeExecutable(undefined, 'win32', { APPDATA: appdata })).toBe(exe);
    } finally {
      rmSync(appdata, { recursive: true, force: true });
    }
  });

  it('resolves the npm global shim when APPDATA is set', () => {
    const appdata = join(tmpdir(), `npm-shim-${Date.now()}`);
    mkdirSync(join(appdata, 'npm'), { recursive: true });
    const shim = join(appdata, 'npm', 'opencode.cmd');
    writeFileSync(shim, '@echo off\n');
    try {
      expect(resolveOpenCodeExecutable(undefined, 'win32', { APPDATA: appdata })).toBe(shim);
    } finally {
      rmSync(appdata, { recursive: true, force: true });
    }
  });

  it('uses the bare name on POSIX', () => {
    expect(resolveOpenCodeExecutable(undefined, 'linux', {})).toBe('opencode');
  });
});
