import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findProject, projectsFilePath, readProjectEntries, setAddon, voiceAddon, voiceSpecsDir } from '../../src/addons/registry.js';
import { createMockProvider } from '../../src/addons/voice/providers.js';
import { AddonDisabledError, listVoiceSpecs, requireVoice, runVoiceForProject, type VoiceEnv } from '../../src/addons/voice/service.js';
import { audioFile, deleteRun, listRuns, newRunId, readRun, resolveVoiceDir, runDir } from '../../src/addons/voice/store.js';

const EXAMPLE = resolve(__dirname, '..', '..', 'examples', 'voice-promo');

describe('the voice add-on is optional and per project', () => {
  let root: string;
  let project: string;
  let env: VoiceEnv;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'voice-gate-'));
    project = join(root, 'proj');
    cpSync(EXAMPLE, project, { recursive: true });
    env = { projectsFile: join(root, 'agent-eval.projects.json'), voiceDir: join(root, 'agent-eval.voice') };
    writeFileSync(env.projectsFile, JSON.stringify([{ id: '1', name: 'p', path: project, readOnly: true, evalsDir: 'x' }, { id: '2', name: 'other', path: join(root, 'other') }]));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('off by default: nothing is enabled, the guard refuses with a hint how to enable it', () => {
    expect(voiceAddon(env.projectsFile, project)).toBeUndefined();
    expect(() => requireVoice(env, project)).toThrow(AddonDisabledError);
    expect(() => requireVoice(env, project)).toThrow(/agent-eval voice enable/);
    expect(() => requireVoice(env, join(root, 'not-registered'))).toThrow(AddonDisabledError);
  });

  it('enable / disable touch only that project and keep its other settings; an unregistered project cannot be enabled', () => {
    setAddon(env.projectsFile, project, 'voice', { enabled: true, provider: 'mock', specsDir: 'voice-evals' });
    expect(voiceAddon(env.projectsFile, project)).toEqual({ enabled: true, provider: 'mock', specsDir: 'voice-evals' });
    expect(findProject(env.projectsFile, project)).toMatchObject({ readOnly: true, evalsDir: 'x' });
    expect(readProjectEntries(env.projectsFile)[1]?.['addons']).toBeUndefined();
    expect(requireVoice(env, project).specsDir).toBe(voiceSpecsDir(project, { enabled: true }));
    setAddon(env.projectsFile, project, 'voice', null);
    expect(voiceAddon(env.projectsFile, project)).toBeUndefined();
    expect(readProjectEntries(env.projectsFile)[0]?.['addons']).toBeUndefined();
    expect(() => setAddon(env.projectsFile, join(root, 'nope'), 'voice', { enabled: true })).toThrow(/not in/);
    // enabled: false and garbage values never switch it on
    setAddon(env.projectsFile, project, 'voice', { enabled: false, provider: 'bogus' as 'local' });
    expect(voiceAddon(env.projectsFile, project)).toBeUndefined();
  });

  it('paths: the projects file follows AGENT_EVAL_PROJECTS, else the DB / root', () => {
    expect(projectsFilePath(join(root, 'db', 'agent-eval.db'), {})).toBe(join(root, 'db', 'agent-eval.projects.json'));
    expect(projectsFilePath(join(root, 'db', 'agent-eval.db'), { AGENT_EVAL_ROOT: root })).toBe(join(root, 'agent-eval.projects.json'));
    expect(projectsFilePath('x.db', { AGENT_EVAL_PROJECTS: join(root, 'p.json') })).toBe(join(root, 'p.json'));
    expect(resolveVoiceDir({ dbPath: join(root, 'db', 'a.db'), env: {} })).toBe(join(root, 'db', 'agent-eval.voice'));
    expect(resolveVoiceDir({ dbPath: 'x', env: { AGENT_EVAL_VOICE: join(root, 'v') } })).toBe(join(root, 'v'));
  });

  it('end to end: run a spec of an enabled project, list / read the run, serve its audio safely, delete it', async () => {
    await expect(runVoiceForProject({ env, project, spec: 'promo-agent.voice.yaml', speech: createMockProvider() })).rejects.toThrow(AddonDisabledError);
    setAddon(env.projectsFile, project, 'voice', { enabled: true, provider: 'mock' });
    expect(listVoiceSpecs(requireVoice(env, project).specsDir)).toEqual(['evaluator-selftest.voice.yaml', 'promo-agent.voice.yaml']);
    const judge = { evaluate: async () => '{"pass": true, "score": 0.9, "reason": "ok"}' };
    const { runId, result, files } = await runVoiceForProject({ env, project, spec: 'promo-agent.voice.yaml', speech: createMockProvider(), judge, only: ['en-laptop', 'pl-nothing'] });
    expect(result.summary).toMatchObject({ cases: 2, passed: 2 });
    expect(readFileSync(files.html, 'utf-8')).toContain('en-laptop');
    expect(runDir(env.voiceDir, project, runId)).toContain(runId);

    const runs = listRuns(env.voiceDir, project);
    expect(runs.map((r) => r.id)).toEqual([runId]);
    expect(runs[0]).toMatchObject({ name: 'promo-agent', judge: true, summary: { passed: 2 } });
    const run = readRun(env.voiceDir, project, runId)!;
    const input = run.cases[0]?.input?.path ?? '';
    const rel = input.slice(run.outDir.length + 1).replace(/\\/g, '/');
    expect(audioFile(env.voiceDir, project, runId, rel)).toBeDefined();
    // path safety
    expect(audioFile(env.voiceDir, project, runId, '../../../etc/passwd')).toBeUndefined();
    expect(audioFile(env.voiceDir, project, runId, 'report.json')).toBeUndefined();
    expect(audioFile(env.voiceDir, project, runId, `../${runId}/${rel}`)).toBeDefined(); // normalises back inside the run
    expect(audioFile(env.voiceDir, project, runId, 'inputs/missing.wav')).toBeUndefined();
    expect(() => audioFile(env.voiceDir, project, '../evil', rel)).toThrow(/invalid run id/);
    expect(deleteRun(env.voiceDir, project, runId)).toBe(true);
    expect(listRuns(env.voiceDir, project)).toEqual([]);
    expect(newRunId('Promo Agent!', new Date('2026-10-06T10:00:00Z'))).toBe('promo-agent-2026-10-06T10-00-00');
  });

  it('a spec outside the specs directory is refused', async () => {
    setAddon(env.projectsFile, project, 'voice', { enabled: true, provider: 'mock' });
    mkdirSync(join(root, 'elsewhere'), { recursive: true });
    cpSync(join(EXAMPLE, 'voice-evals', 'promo-agent.voice.yaml'), join(root, 'elsewhere', 'x.voice.yaml'));
    await expect(runVoiceForProject({ env, project, spec: join(root, 'elsewhere', 'x.voice.yaml'), speech: createMockProvider() })).rejects.toThrow(/inside the specs directory|not found/);
  });
});
