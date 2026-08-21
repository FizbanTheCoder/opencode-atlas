import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  buildOpenCodeCliArgs,
  prepareOpenCodePrompt,
  formatOpenCodeFailure,
} from '../../src/runner/opencode-cli-runner.js';

describe('buildOpenCodeCliArgs', () => {
  it('passes --agent for standalone primary agents', () => {
    const args = buildOpenCodeCliArgs('hello', {
      cwd: '/proj',
      agent: 'test-wizard',
      mode: 'standalone',
    });
    expect(args).toContain('--agent');
    expect(args).toContain('test-wizard');
    expect(args[args.length - 1]).toBe('hello');
  });

  it('does not pass --agent for subagent mode', () => {
    const args = buildOpenCodeCliArgs('hello', {
      cwd: '/proj',
      agent: 'test-wizard-qualify',
      mode: 'subagent',
    });
    expect(args).not.toContain('--agent');
    expect(args).not.toContain('test-wizard-qualify');
  });

  it('does not pass --agent for skill mode', () => {
    const args = buildOpenCodeCliArgs('hello', {
      agent: 'unused',
      mode: 'skill',
      skillPath: '/missing/SKILL.md',
    });
    expect(args).not.toContain('--agent');
  });
});

describe('prepareOpenCodePrompt', () => {
  let dir: string;

  beforeEach(() => {
    dir = join(tmpdir(), `oc-prompt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
    mkdirSync(join(dir, '.opencode', 'agents'), { recursive: true });
    writeFileSync(
      join(dir, '.opencode', 'agents', 'test-wizard-qualify.md'),
      '---\nmode: subagent\n---\nYou are qualify.\n',
    );
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('inlines the subagent definition instead of selecting it with --agent', () => {
    const prompt = prepareOpenCodePrompt('check dupes', {
      cwd: dir,
      agent: 'test-wizard-qualify',
      mode: 'subagent',
    });
    expect(prompt).toContain('You are the agent "test-wizard-qualify"');
    expect(prompt).toContain('You are qualify.');
    expect(prompt).toContain('check dupes');
  });
});

describe('formatOpenCodeFailure', () => {
  it('strips ANSI and extracts OpenCode JSON error messages', () => {
    const stderr =
      '\u001B[93m\u001B[1m! \u001B[0m agent "x" is a subagent, not a primary agent\n';
    expect(formatOpenCodeFailure(1, stderr, '')).toContain('is a subagent');
    expect(formatOpenCodeFailure(1, stderr, '')).not.toMatch(/\u001B/);

    const json =
      '{"type":"error","error":{"name":"UnknownError","data":{"message":"Unexpected server error. Check server logs for details.","ref":"err_abc"}}}';
    expect(formatOpenCodeFailure(1, '', json)).toBe(
      'opencode run exited 1: UnknownError: Unexpected server error. Check server logs for details. (err_abc)',
    );
  });
});
