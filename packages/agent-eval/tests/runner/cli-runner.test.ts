import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CliRunner } from '../../src/runner/cli-runner.js';

/**
 * The `cli` runner used `execFile`, which cannot run a `.cmd`/`.bat` shim on Windows
 * (EINVAL) and cannot run a `.js` file that is not marked executable. The repo already solved
 * this for the other runners: `spawnArgv` runs `.js`/`.mjs`/`.cjs` through node and sends
 * `.cmd`/`.bat` on Windows through `cmd /d /s /c`.
 */

let dir: string;
const savedBin = process.env['AGENT_EVAL_CLI_BIN'];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cli-runner-'));
});

afterEach(() => {
  if (savedBin === undefined) delete process.env['AGENT_EVAL_CLI_BIN'];
  else process.env['AGENT_EVAL_CLI_BIN'] = savedBin;
  rmSync(dir, { recursive: true, force: true });
});

describe('CliRunner', () => {
  it('runs a .js stub through node instead of trying to execute it', async () => {
    // No exec bit and no shebang: only a runner that goes through node can start it.
    const stub = join(dir, 'opencode-stub.js');
    writeFileSync(stub, 'console.log("hi from the stub");\n');
    process.env['AGENT_EVAL_CLI_BIN'] = stub;

    const out = await new CliRunner().invoke('say hi', { timeout: 30 });

    expect(out.output).toContain('hi from the stub');
  });

  it('runs an executable stub found on PATH', async () => {
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    // The runner looks for `opencode.cmd` on Windows and `opencode` elsewhere.
    const isWin = process.platform === 'win32';
    const stub = join(bin, isWin ? 'opencode.cmd' : 'opencode');
    if (isWin) {
      writeFileSync(stub, '@echo hi from the path\r\n');
    } else {
      writeFileSync(stub, '#!/bin/sh\necho "hi from the path"\n');
      chmodSync(stub, 0o755);
    }
    const pathBefore = process.env['PATH'];
    process.env['PATH'] = `${bin}${isWin ? ';' : ':'}${pathBefore ?? ''}`;
    delete process.env['AGENT_EVAL_CLI_BIN'];
    try {
      const out = await new CliRunner().invoke('say hi', { timeout: 30 });
      expect(out.output).toContain('hi from the path');
    } finally {
      process.env['PATH'] = pathBefore;
    }
  });

  it('reports a missing binary instead of hanging', async () => {
    process.env['AGENT_EVAL_CLI_BIN'] = join(dir, 'does-not-exist');

    await expect(new CliRunner().invoke('say hi', { timeout: 30 })).rejects.toThrow(
      /CLI runner failed/,
    );
  });
});
