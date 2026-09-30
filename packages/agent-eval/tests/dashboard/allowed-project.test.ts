import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { existingAllowedProject, resolveAllowedProject } from '../../src/dashboard/lib/allowed-project.js';

describe('resolveAllowedProject', () => {
  let dir: string;
  const prevProjects = process.env['AGENT_EVAL_PROJECTS'];

  beforeEach(() => {
    dir = join(tmpdir(), `allow-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'agent-eval.projects.json');
    writeFileSync(
      file,
      JSON.stringify([{ id: '1', name: 'demo', path: join(dir, 'proj') }]),
    );
    mkdirSync(join(dir, 'proj'));
    process.env['AGENT_EVAL_PROJECTS'] = file;
  });

  afterEach(() => {
    if (prevProjects === undefined) delete process.env['AGENT_EVAL_PROJECTS'];
    else process.env['AGENT_EVAL_PROJECTS'] = prevProjects;
    rmSync(dir, { recursive: true, force: true });
  });

  it('returns the resolved path only when it is in the projects file', () => {
    expect(resolveAllowedProject(join(dir, 'proj'))).toBe(join(dir, 'proj'));
    expect(resolveAllowedProject(join(dir, 'other'))).toBeNull();
    expect(existingAllowedProject(join(dir, 'proj'))).toBe(join(dir, 'proj'));
  });
});
