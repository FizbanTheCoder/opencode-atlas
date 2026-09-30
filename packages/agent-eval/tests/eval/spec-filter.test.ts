import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { filterSpecsForProject } from '../../src/eval/spec-filter.js';
import type { EvalSpec } from '../../src/types.js';

function spec(partial: Partial<EvalSpec> & Pick<EvalSpec, 'test_cases'>): EvalSpec {
  return {
    description: 't',
    ...partial,
  };
}

const hello = {
  id: 'tc1',
  prompt: 'hi',
  assert: [{ type: 'contains' as const, value: 'x' }],
};

describe('filterSpecsForProject', () => {
  let dir: string;

  beforeEach(() => {
    dir = join(tmpdir(), `spec-filter-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
    mkdirSync(join(dir, '.opencode', 'agents'), { recursive: true });
    mkdirSync(join(dir, '.opencode', 'skills', 'gauge-code-guard'), { recursive: true });
    mkdirSync(join(dir, '.opencode', 'commands'), { recursive: true });
    writeFileSync(join(dir, '.opencode', 'agents', 'test-wizard.md'), '# wizard\n');
    writeFileSync(join(dir, '.opencode', 'agents', 'test-wizard-qualify.md'), '# qualify\n');
    writeFileSync(join(dir, '.opencode', 'agents', 'greeter.md'), '# greeter\n');
    writeFileSync(join(dir, '.opencode', 'skills', 'gauge-code-guard', 'SKILL.md'), '# skill\n');
    writeFileSync(
      join(dir, '.opencode', 'commands', 'greet.md'),
      '---\ndescription: hi\nagent: greeter\n---\nHello $ARGUMENTS\n',
    );
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps every spec when no project dir is given', () => {
    const specs = [
      spec({ agent: 'example-agent', test_cases: [hello] }),
      spec({ agent: 'test-wizard', test_cases: [hello] }),
    ];
    const r = filterSpecsForProject(specs);
    expect(r.specs).toHaveLength(2);
    expect(r.skipped).toHaveLength(0);
  });

  it('skips example-agent when it is not in the project', () => {
    const specs = [
      spec({ agent: 'example-agent', test_cases: [hello] }),
      spec({ agent: 'test-wizard', test_cases: [hello] }),
    ];
    const r = filterSpecsForProject(specs, dir);
    expect(r.specs.map((s) => s.agent)).toEqual(['test-wizard']);
    expect(r.skipped).toEqual([
      expect.objectContaining({ name: 'example-agent', reason: expect.stringContaining('not found') }),
    ]);
  });

  it('skips parent-delegated specs when the parent agent is missing', () => {
    const specs = [
      spec({
        agent: 'test-wizard-qualify',
        parent: 'no-such-parent',
        mode: 'subagent',
        test_cases: [hello],
      }),
    ];
    const r = filterSpecsForProject(specs, dir);
    expect(r.specs).toHaveLength(0);
    expect(r.skipped[0]?.reason).toContain('parent agent');
  });

  it('keeps parent-delegated specs when both agents exist', () => {
    const specs = [
      spec({
        agent: 'test-wizard-qualify',
        parent: 'test-wizard',
        mode: 'subagent',
        test_cases: [hello],
      }),
    ];
    const r = filterSpecsForProject(specs, dir);
    expect(r.skipped).toHaveLength(0);
    expect(r.specs).toHaveLength(1);
  });

  it('keeps subagent specs when the agent markdown exists', () => {
    const specs = [
      spec({ agent: 'test-wizard-qualify', mode: 'subagent', test_cases: [hello] }),
    ];
    const r = filterSpecsForProject(specs, dir);
    expect(r.skipped).toHaveLength(0);
    expect(r.specs).toHaveLength(1);
  });

  it('keeps skill specs when SKILL.md exists and drops missing skills', () => {
    const specs = [
      spec({ skill: 'gauge-code-guard', mode: 'skill', test_cases: [hello] }),
      spec({ skill: 'no-such-skill', mode: 'skill', test_cases: [hello] }),
    ];
    const r = filterSpecsForProject(specs, dir);
    expect(r.specs.map((s) => s.skill)).toEqual(['gauge-code-guard']);
    expect(r.skipped[0]?.name).toBe('no-such-skill');
  });

  it('keeps command specs when the command file and its agent exist', () => {
    const specs = [
      spec({ command: 'greet', mode: 'command', test_cases: [hello] }),
      spec({ command: 'no-such-command', mode: 'command', test_cases: [hello] }),
    ];
    const r = filterSpecsForProject(specs, dir);
    expect(r.specs.map((s) => s.command)).toEqual(['greet']);
    expect(r.skipped[0]?.name).toBe('no-such-command');
  });
});
