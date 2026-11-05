import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * #57 — a spec file that does not parse must not disable the whole project.
 *
 * The CLI used to load every `*.eval.yaml` in the evals directory before any filter
 * (`--spec`, `--agent`, `--tag`) and to throw on the first broken file, so one
 * unparsable file killed every run of that project — even a run of a healthy,
 * explicitly named spec.
 */

const GOOD_SPEC = `agent: probe
description: "probe agent"
level: e2e
mode: standalone

test_cases:
  - id: tc001
    prompt: say hi
    assert:
      - type: contains
        value: "hi"
`;

/** Unterminated quote — the YAML parser cannot read it. */
const BROKEN_SPEC = `agent: probe
test_cases:
  - id: tc001
    prompt: "unterminated
     assert: [oops
`;

const AGENT_FILE = '---\ndescription: probe agent\n---\n\nSay hi\n';

/**
 * The `cli` runner spawns `opencode.cmd` through `execFile`, and Windows rejects that with EINVAL
 * — a .cmd shim needs a shell. The repo knows this (see `src/runner/opencode-bin.ts`) and the other
 * runners go through `spawnArgv`, which handles it; the CLI runner does not. That is a separate,
 * pre-existing gap, so on Windows the case itself errors out. The load behaviour — the subject of
 * #57 — is therefore checked on every platform, and only "the healthy spec really runs" is
 * POSIX-only.
 */
const IS_WIN = process.platform === 'win32';

let root: string;
let stubDir: string;
let dbPath: string;
let pathBefore: string | undefined;
let dbBefore: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'run-invalid-spec-'));
  stubDir = join(root, 'stub');
  mkdirSync(stubDir, { recursive: true });
  // The `cli` runner spawns `opencode` (POSIX) / `opencode.cmd` (Windows) from PATH.
  const posix = join(stubDir, 'opencode');
  writeFileSync(posix, '#!/bin/sh\necho "hi there"\n');
  chmodSync(posix, 0o755);
  writeFileSync(join(stubDir, 'opencode.cmd'), '@echo hi there\r\n');

  mkdirSync(join(root, '.opencode', 'agents'), { recursive: true });
  writeFileSync(join(root, '.opencode', 'agents', 'probe.md'), AGENT_FILE);
  mkdirSync(join(root, 'evals'), { recursive: true });
  dbPath = join(root, 'runs.db');

  // A git repository, so the run can attribute itself to a branch/commit.
  execFileSync('git', ['-C', root, 'init', '-q']);
  execFileSync('git', ['-C', root, 'config', 'user.email', 'a@b.c']);
  execFileSync('git', ['-C', root, 'config', 'user.name', 'Test']);

  pathBefore = process.env['PATH'];
  dbBefore = process.env['AGENT_EVAL_DB'];
  process.env['PATH'] = `${stubDir}${process.platform === 'win32' ? ';' : ':'}${pathBefore ?? ''}`;
  process.env['AGENT_EVAL_DB'] = dbPath;
});

afterEach(() => {
  vi.restoreAllMocks();
  if (pathBefore === undefined) delete process.env['PATH'];
  else process.env['PATH'] = pathBefore;
  if (dbBefore === undefined) delete process.env['AGENT_EVAL_DB'];
  else process.env['AGENT_EVAL_DB'] = dbBefore;
  rmSync(root, { recursive: true, force: true });
});

/** Run the real `run` command in-process and capture what it printed. */
async function runCli(args: string[]): Promise<{ code: number; out: string; err: string; raw: string }> {
  vi.resetModules();
  const { runCommand } = await import('../../src/cli/run.js');
  const out: string[] = [];
  const err: string[] = [];
  const raw: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => {
    out.push(a.map(String).join(' '));
  });
  const warn = vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => {
    err.push(a.map(String).join(' '));
  });
  const error = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
    err.push(a.map(String).join(' '));
  });
  // The progress events are written straight to stderr (`emitProgress`), not through console.
  const write = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
    raw.push(String(chunk));
    return true;
  }) as never);
  const exitBefore = process.exitCode;
  process.exitCode = 0;
  try {
    await runCommand.parseAsync(args, { from: 'user' });
  } finally {
    log.mockRestore();
    warn.mockRestore();
    error.mockRestore();
    write.mockRestore();
  }
  const code = process.exitCode ?? 0;
  process.exitCode = exitBefore;
  return { code, out: out.join('\n'), err: err.join('\n'), raw: raw.join('') };
}

const baseArgs = (): string[] => [
  '--project-dir',
  root,
  '--evals-dir',
  join(root, 'evals'),
  '--runner',
  'cli',
];

describe('run with a broken eval file', () => {
  it('reports the broken file and still schedules the healthy one', async () => {
    writeFileSync(join(root, 'evals', 'good.eval.yaml'), GOOD_SPEC);
    writeFileSync(join(root, 'evals', 'broken.eval.yaml'), BROKEN_SPEC);

    const { err, raw } = await runCli(baseArgs());

    expect(err).toContain('invalid spec skipped');
    expect(err).toContain('broken.eval.yaml');
    // The plan is printed before the cases run: the healthy spec survived the broken sibling.
    expect(raw).toContain('"name":"good"');
  });

  it.skipIf(IS_WIN)('runs the healthy spec to the end and exits 0', async () => {
    writeFileSync(join(root, 'evals', 'good.eval.yaml'), GOOD_SPEC);
    writeFileSync(join(root, 'evals', 'broken.eval.yaml'), BROKEN_SPEC);

    const { code, out } = await runCli(baseArgs());

    expect(code).toBe(0);
    expect(out).toContain('1/1 passed');
  });

  it('keeps a spec that was asked for by name while a sibling file is broken', async () => {
    writeFileSync(join(root, 'evals', 'good.eval.yaml'), GOOD_SPEC);
    writeFileSync(join(root, 'evals', 'broken.eval.yaml'), BROKEN_SPEC);

    const { err, raw } = await runCli([...baseArgs(), '--spec', 'good']);

    expect(err).toContain('invalid spec skipped');
    expect(raw).toContain('"name":"good"');
  });

  it('fails loudly when every spec file is broken', async () => {
    writeFileSync(join(root, 'evals', 'broken.eval.yaml'), BROKEN_SPEC);

    const { code, err } = await runCli(baseArgs());

    expect(code).toBe(1);
    expect(err).toContain('no valid eval specs');
    expect(err).toContain('broken.eval.yaml');
  });
});
