import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { generateOpencodeEvalStubs } from '../../src/cli/init.js';

describe('generateOpencodeEvalStubs', () => {
  let dir: string;

  beforeEach(() => {
    dir = join(tmpdir(), `init-stubs-${Date.now()}`);
    mkdirSync(join(dir, '.opencode', 'agents'), { recursive: true });
    mkdirSync(join(dir, '.opencode', 'skills', 'demo-skill'), { recursive: true });
    mkdirSync(join(dir, 'evals'), { recursive: true });
    writeFileSync(join(dir, '.opencode', 'agents', 'greeter.md'), '---\ndescription: hi\n---\n# greeter\n');
    writeFileSync(join(dir, '.opencode', 'skills', 'demo-skill', 'SKILL.md'), '---\nname: demo-skill\n---\n# skill\n');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes one stub per discovered agent and skill instead of a hardcoded opencode-default', async () => {
    const created = await generateOpencodeEvalStubs(dir, join(dir, 'evals'));
    expect(created.sort()).toEqual(['demo-skill.eval.yaml', 'greeter.eval.yaml']);
    const greeter = readFileSync(join(dir, 'evals', 'greeter.eval.yaml'), 'utf-8');
    expect(greeter).toContain('agent: greeter');
    expect(existsSync(join(dir, 'evals', 'opencode-agent.eval.yaml'))).toBe(false);
    const skill = readFileSync(join(dir, 'evals', 'demo-skill.eval.yaml'), 'utf-8');
    expect(skill).toContain('skill: demo-skill');
    expect(skill).toContain('mode: skill');
  });
});
