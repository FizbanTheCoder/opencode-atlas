import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findProject, projectsFilePath, readProjectEntries, setAddon, voiceAddon, voiceSpecsDir } from '../../src/addons/registry.js';
import { createMockProvider, createOpenAiProvider } from '../../src/addons/voice/providers.js';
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

describe('spec editor (service level)', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'voice-editor-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('the template is a valid spec; validation names the first problem and lints what would misbehave', async () => {
    const { VOICE_SPEC_TEMPLATE, validateVoiceSpecText } = await import('../../src/addons/voice/service.js');
    const ok = validateVoiceSpecText('t.voice.yaml', VOICE_SPEC_TEMPLATE);
    expect(ok).toMatchObject({ ok: true, name: 'my-voice-agent', cases: 2 });
    expect(validateVoiceSpecText('bad name.yaml', VOICE_SPEC_TEMPLATE).error).toMatch(/file name/);
    expect(validateVoiceSpecText('t.voice.yaml', 'cases: [').error).toMatch(/does not parse/);
    expect(validateVoiceSpecText('t.voice.yaml', 'name: x\ncases: []').error).toMatch(/no cases/);
    expect(validateVoiceSpecText('t.voice.yaml', 'cases:\n  - { id: a, lang: de, say: x }').error).toMatch(/pl or en/);
    const warn = validateVoiceSpecText('t.voice.yaml', 'cases:\n  - { id: a, lang: pl, say: "x", assert: [ { type: llm_judge }, { type: sounds_good }, { type: transcript_contains } ] }\n  - { id: b, lang: en, say: "y" }\n');
    expect(warn.ok).toBe(true);
    expect(warn.warnings.join('\n')).toMatch(/llm_judge needs a rubric/);
    expect(warn.warnings.join('\n')).toMatch(/unknown assertion type "sounds_good"/);
    expect(warn.warnings.join('\n')).toMatch(/transcript_contains needs value/);
    expect(warn.warnings.join('\n')).toMatch(/case b: no assertions/);
    expect(warn.warnings.join('\n')).toMatch(/no `agent:`/);
  });

  it('save creates the directory, refuses unparseable text and silent overwrites, reads back, deletes; names cannot escape the directory', async () => {
    const { VOICE_SPEC_TEMPLATE, deleteVoiceSpecFile, listVoiceSpecs, readVoiceSpecText, saveVoiceSpecText } = await import('../../src/addons/voice/service.js');
    const specs = join(dir, 'new', 'voice-evals');
    expect(saveVoiceSpecText(specs, 'a.voice.yaml', VOICE_SPEC_TEMPLATE).ok).toBe(true);
    expect(listVoiceSpecs(specs)).toEqual(['a.voice.yaml']);
    expect(readVoiceSpecText(specs, 'a.voice.yaml')).toBe(VOICE_SPEC_TEMPLATE);
    expect(saveVoiceSpecText(specs, 'a.voice.yaml', VOICE_SPEC_TEMPLATE).error).toMatch(/already exists/);
    expect(saveVoiceSpecText(specs, 'a.voice.yaml', VOICE_SPEC_TEMPLATE, { overwrite: true }).ok).toBe(true);
    expect(saveVoiceSpecText(specs, 'b.voice.yaml', 'cases: [').ok).toBe(false);
    expect(listVoiceSpecs(specs)).toEqual(['a.voice.yaml']); // nothing was written for the broken one
    for (const evil of ['../x.voice.yaml', 'a/b.voice.yaml', 'x.yaml', '..\\x.voice.yaml']) {
      expect(saveVoiceSpecText(specs, evil, VOICE_SPEC_TEMPLATE).ok, evil).toBe(false);
      expect(() => readVoiceSpecText(specs, evil), evil).toThrow();
    }
    expect(deleteVoiceSpecFile(specs, 'a.voice.yaml')).toBe(true);
    expect(deleteVoiceSpecFile(specs, 'a.voice.yaml')).toBe(false);
  });
});

describe('LLM source of the judge and speech provider sanity', () => {
  it('the add-on keeps its own judge provider / model, sanitised; overrides lay over the judge role, flags win', async () => {
    const { sanitizeVoiceConfig } = await import('../../src/addons/registry.js');
    const { judgeOverrides } = await import('../../src/addons/voice/service.js');
    expect(sanitizeVoiceConfig({ enabled: true, judge: { provider: 'claude-code', model: ' deepseek-chat ' } })).toEqual({ enabled: true, judge: { provider: 'claude-code', model: 'deepseek-chat' } });
    expect(sanitizeVoiceConfig({ enabled: true, judge: { provider: 'bad provider!', model: '' } })).toEqual({ enabled: true });
    expect(judgeOverrides(undefined)).toBeUndefined();
    expect(judgeOverrides({ enabled: true })).toBeUndefined();
    expect(judgeOverrides({ enabled: true, judge: { provider: 'claude-code', model: 'sonnet' } })).toEqual({ roles: { judge: { provider: 'claude-code', model: 'sonnet' } } });
    expect(judgeOverrides({ enabled: true, judge: { provider: 'claude-code' } }, { provider: 'opencode', model: 'x/y' })).toEqual({ roles: { judge: { provider: 'opencode', model: 'x/y' } } });
    expect(judgeOverrides({ enabled: true, judge: { model: 'm' } })).toEqual({ roles: { judge: { model: 'm' } } });
  });

  it('the project setting survives a settings round trip and can be switched off by clearing it', () => {
    const root = mkdtempSync(join(tmpdir(), 'voice-judge-'));
    try {
      const file = join(root, 'p.json');
      writeFileSync(file, JSON.stringify([{ path: join(root, 'proj') }]));
      setAddon(file, join(root, 'proj'), 'voice', { enabled: true, provider: 'local', judge: { provider: 'claude-code', model: 'sonnet' } });
      expect(voiceAddon(file, join(root, 'proj'))?.judge).toEqual({ provider: 'claude-code', model: 'sonnet' });
      setAddon(file, join(root, 'proj'), 'voice', { enabled: true, provider: 'local' });
      expect(voiceAddon(file, join(root, 'proj'))?.judge).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('an OpenRouter key is not accepted as an OpenAI key: a clear message, nothing is sent', async () => {
    let called = 0;
    const p = createOpenAiProvider({ env: {}, apiKey: 'sk-or-v1-abcdef', fetchImpl: (async () => { called++; return new Response('x'); }) as unknown as typeof fetch });
    await expect(p.tts({ text: 'x', lang: 'pl', out: join(tmpdir(), 'x.wav') })).rejects.toThrow(/OpenRouter key/);
    await expect(p.stt({ audio: join(tmpdir(), 'x.wav') })).rejects.toThrow(/OpenRouter key/);
    expect(called).toBe(0);
    // a custom base URL (an OpenAI-compatible speech server) is the user's explicit choice
    const custom = createOpenAiProvider({ env: {}, apiKey: 'sk-or-v1-abcdef', baseUrl: 'http://localhost:9000/v1', fetchImpl: (async () => new Response(JSON.stringify({ text: 'ok' }), { status: 200 })) as unknown as typeof fetch });
    writeFileSync(join(tmpdir(), 'x2.wav'), Buffer.alloc(44));
    expect((await custom.stt({ audio: join(tmpdir(), 'x2.wav') })).text).toBe('ok');
  });
});

describe('recordings of spoken questions', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'voice-rec-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('a PCM16 WAV is stored beside the specs, listed, played back by path, deleted; anything else is refused', async () => {
    const svc = await import('../../src/addons/voice/service.js');
    const { writeWav } = await import('../../src/addons/voice/wav.js');
    const tone = (ms: number) => Float32Array.from({ length: (ms * 16) }, (_, n) => 0.3 * Math.sin((2 * Math.PI * 220 * n) / 16000));
    const specs = join(dir, 'voice-evals');
    expect(svc.listRecordings(specs)).toEqual([]);
    const info = svc.saveRecording(specs, 'question-1.wav', writeWav(tone(1500), 16000));
    expect(info).toMatchObject({ name: 'question-1.wav', durationMs: 1500 });
    expect(svc.listRecordings(specs).map((r) => r.name)).toEqual(['question-1.wav']);
    expect(svc.recordingPath(specs, 'question-1.wav')).toBe(join(specs, 'recordings', 'question-1.wav'));
    expect(() => svc.saveRecording(specs, 'question-1.wav', writeWav(tone(1000), 16000))).toThrow(/already exists/);
    expect(svc.saveRecording(specs, 'question-1.wav', writeWav(tone(1000), 16000), { overwrite: true }).durationMs).toBe(1000);
    expect(() => svc.saveRecording(specs, 'x.wav', Buffer.from('not audio at all, just some text bytes....................'))).toThrow(/RIFF/);
    expect(() => svc.saveRecording(specs, 'short.wav', writeWav(tone(50), 16000))).toThrow(/shorter/);
    expect(() => svc.saveRecording(specs, 'long.wav', writeWav(tone(130_000), 16000))).toThrow(/too long/);
    for (const evil of ['../x.wav', 'a/b.wav', 'x.mp3', '.wav', 'a b.wav']) {
      expect(() => svc.saveRecording(specs, evil, writeWav(tone(1000), 16000)), evil).toThrow(/recording name/);
      expect(svc.recordingPath(specs, evil), evil).toBeUndefined();
    }
    expect(svc.deleteRecording(specs, 'question-1.wav')).toBe(true);
    expect(svc.deleteRecording(specs, 'question-1.wav')).toBe(false);
  });

  it('the editor warns about an audio: case whose recording is not there, and stays quiet once it is', async () => {
    const svc = await import('../../src/addons/voice/service.js');
    const { writeWav } = await import('../../src/addons/voice/wav.js');
    const text = 'name: t\nagent: { type: command, command: x }\ncases:\n  - { id: a, lang: pl, audio: recordings/q.wav, assert: [ { type: audible } ] }\n';
    const specs = join(dir, 'v');
    expect(svc.validateVoiceSpecText('t.voice.yaml', text, specs).warnings.join('\n')).toMatch(/recording recordings\/q.wav does not exist/);
    svc.saveRecording(specs, 'q.wav', writeWav(Float32Array.from({ length: 16000 }, (_, n) => 0.3 * Math.sin(n / 10)), 16000));
    expect(svc.validateVoiceSpecText('t.voice.yaml', text, specs).warnings.join('\n')).not.toMatch(/does not exist/);
  });
});
