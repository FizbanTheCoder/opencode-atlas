import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sanitizeTrainConfig, setAddon, trainAddon, trainDatasetsDir, voiceAddon } from '../../src/addons/registry.js';

let dir: string;
let file: string;
let project: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'train-addon-'));
  project = join(dir, 'proj');
  file = join(dir, 'agent-eval.projects.json');
  writeFileSync(file, JSON.stringify([{ name: 'proj', path: project }]));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('train add-on registry', () => {
  it('is off until a project switches it on, and only for that project', () => {
    expect(trainAddon(file, project)).toBeUndefined();
    setAddon(file, project, 'train', { enabled: true });
    expect(trainAddon(file, project)).toEqual({ enabled: true });
    setAddon(file, project, 'train', null);
    expect(trainAddon(file, project)).toBeUndefined();
    expect(JSON.parse(readFileSync(file, 'utf-8'))[0]).not.toHaveProperty('addons');
  });

  it('does not disturb another add-on of the same project', () => {
    setAddon(file, project, 'voice', { enabled: true, provider: 'mock' });
    setAddon(file, project, 'train', { enabled: true, datasetsDir: 'my/datasets' });
    expect(voiceAddon(file, project)).toMatchObject({ enabled: true, provider: 'mock' });
    expect(trainAddon(file, project)).toEqual({ enabled: true, datasetsDir: 'my/datasets' });
    setAddon(file, project, 'train', null);
    expect(voiceAddon(file, project)).toMatchObject({ enabled: true });
  });

  it('refuses a project that is not registered and unknown add-ons', () => {
    expect(() => setAddon(file, join(dir, 'other'), 'train', { enabled: true })).toThrow(/not in/);
    expect(() => setAddon(file, project, 'nope' as never, { enabled: true })).toThrow(/unknown add-on/);
  });

  it('resolves the datasets directory against the project', () => {
    expect(trainDatasetsDir(project, { enabled: true })).toBe(resolve(project, 'evals', 'train'));
    expect(trainDatasetsDir(project, { enabled: true, datasetsDir: 'x/y' })).toBe(resolve(project, 'x', 'y'));
  });

  it('keeps only a sane config', () => {
    expect(sanitizeTrainConfig({ enabled: true, datasetsDir: '  ' })).toEqual({ enabled: true });
    expect(sanitizeTrainConfig({ enabled: 'yes' as never })).toEqual({ enabled: false });
  });
});
