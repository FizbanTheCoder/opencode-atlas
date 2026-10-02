import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { existingAllowedProject, isInsideProject, projectAtlasConfig, projectEvalsDir, resolveAllowedProject, writableEvalsDir } from '../../src/dashboard/lib/allowed-project.js';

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

describe('projectEvalsDir / writableEvalsDir (S17: evals outside a read-only client repo)', () => {
  let dir: string;
  const prevProjects = process.env['AGENT_EVAL_PROJECTS'];
  const prevRo = process.env['AGENT_EVAL_READONLY_PATHS'];

  beforeEach(() => {
    dir = join(tmpdir(), `evalsdir-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
    mkdirSync(join(dir, 'client'), { recursive: true });
    mkdirSync(join(dir, 'plain'), { recursive: true });
    mkdirSync(join(dir, 'ro-inside'), { recursive: true });
    mkdirSync(join(dir, 'external-evals'), { recursive: true });
    writeFileSync(
      join(dir, 'agent-eval.projects.json'),
      JSON.stringify([
        { id: '1', name: 'client', path: join(dir, 'client'), readOnly: true, evalsDir: join(dir, 'external-evals') },
        { id: '2', name: 'plain', path: join(dir, 'plain') },
        { id: '3', name: 'ro-inside', path: join(dir, 'ro-inside'), readOnly: true },
        { id: '4', name: 'relative', path: join(dir, 'plain'), evalsDir: 'specs/evals' },
        { id: '5', name: 'cfg-abs', path: join(dir, 'cfg-proj'), atlasConfig: join(dir, 'external-evals', 'atlas.config.mjs') },
      ]),
    );
    process.env['AGENT_EVAL_PROJECTS'] = join(dir, 'agent-eval.projects.json');
    delete process.env['AGENT_EVAL_READONLY_PATHS'];
  });

  afterEach(() => {
    if (prevProjects === undefined) delete process.env['AGENT_EVAL_PROJECTS'];
    else process.env['AGENT_EVAL_PROJECTS'] = prevProjects;
    if (prevRo === undefined) delete process.env['AGENT_EVAL_READONLY_PATHS'];
    else process.env['AGENT_EVAL_READONLY_PATHS'] = prevRo;
    rmSync(dir, { recursive: true, force: true });
  });

  it('uses evalsDir from the projects file (absolute or relative to the project), else <project>/evals', () => {
    expect(projectEvalsDir(join(dir, 'client'))).toBe(join(dir, 'external-evals'));
    // first matching entry wins: "plain" has no evalsDir
    expect(projectEvalsDir(join(dir, 'plain'))).toBe(join(dir, 'plain', 'evals'));
    expect(projectEvalsDir(join(dir, 'unknown'))).toBe(join(dir, 'unknown', 'evals'));
    expect(isInsideProject(join(dir, 'plain', 'evals'), join(dir, 'plain'))).toBe(true);
    expect(isInsideProject(join(dir, 'external-evals'), join(dir, 'client'))).toBe(false);
  });

  it('atlasConfig (S18): absolute or relative to the project, undefined when the project has none', () => {
    expect(projectAtlasConfig(join(dir, 'cfg-proj'))).toBe(join(dir, 'external-evals', 'atlas.config.mjs'));
    expect(projectAtlasConfig(join(dir, 'client'))).toBeUndefined();
    expect(projectAtlasConfig(join(dir, 'unknown'))).toBeUndefined();
    writeFileSync(join(dir, 'agent-eval.projects.json'), JSON.stringify([{ id: '1', name: 'rel', path: join(dir, 'plain'), atlasConfig: '../cfg/atlas.config.json' }]));
    expect(projectAtlasConfig(join(dir, 'plain'))).toBe(join(dir, 'cfg', 'atlas.config.json'));
  });

  it('read-only project with an external evalsDir stays writable there; read-only with evals inside is 403; env prefix wins', () => {
    expect(writableEvalsDir(join(dir, 'client'))).toEqual({ dir: join(dir, 'external-evals') });
    expect(writableEvalsDir(join(dir, 'plain'))).toEqual({ dir: join(dir, 'plain', 'evals') });
    const ro = writableEvalsDir(join(dir, 'ro-inside'));
    expect(ro).toMatchObject({ status: 403 });
    expect((ro as { error: string }).error).toMatch(/evalsDir/);
    expect(writableEvalsDir(join(dir, 'nope'))).toMatchObject({ status: 400 });
    process.env['AGENT_EVAL_READONLY_PATHS'] = join(dir, 'external-evals');
    expect(writableEvalsDir(join(dir, 'client'))).toMatchObject({ status: 403 });
  });
});

