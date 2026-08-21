import { describe, it, expect } from 'vitest';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { resolveCopilotExecutable } from '../../src/runner/copilot-bin.js';

describe('resolveCopilotExecutable', () => {
  it('prefers an explicit configured path', () => {
    expect(resolveCopilotExecutable('C:\\tools\\copilot.cmd', 'win32', {})).toBe(
      'C:\\tools\\copilot.cmd',
    );
  });

  it('prefers AGENT_EVAL_COPILOT_BIN over the platform default', () => {
    expect(
      resolveCopilotExecutable(undefined, 'win32', { AGENT_EVAL_COPILOT_BIN: '/stub/copilot' }),
    ).toBe('/stub/copilot');
  });

  it('defaults to copilot.cmd on Windows when no npm prefix is known', () => {
    expect(resolveCopilotExecutable(undefined, 'win32', {})).toBe('copilot.cmd');
  });

  it('resolves the npm global shim when APPDATA is set', () => {
    const appdata = join(tmpdir(), `copilot-shim-${Date.now()}`);
    mkdirSync(join(appdata, 'npm'), { recursive: true });
    const shim = join(appdata, 'npm', 'copilot.cmd');
    writeFileSync(shim, '@echo off\n');
    try {
      expect(resolveCopilotExecutable(undefined, 'win32', { APPDATA: appdata })).toBe(shim);
    } finally {
      rmSync(appdata, { recursive: true, force: true });
    }
  });

  it('uses the bare name on POSIX', () => {
    expect(resolveCopilotExecutable(undefined, 'linux', {})).toBe('copilot');
  });
});
