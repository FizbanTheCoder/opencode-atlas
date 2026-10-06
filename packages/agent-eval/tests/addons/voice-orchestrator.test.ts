import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Judge } from '../../src/assertions/judge.js';
import { createAgent } from '../../src/addons/voice/agents.js';
import { createMockProvider } from '../../src/addons/voice/providers.js';
import { loadVoiceSpec, runVoiceSpec } from '../../src/addons/voice/run.js';

const DIR = resolve(__dirname, '..', '..', 'examples', 'orchestrator-project', 'voice-evals');
let out: string;
beforeAll(() => { out = mkdtempSync(join(tmpdir(), 'voice-orch-')); });
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe('orchestrator-project voice pretest', () => {
  it('the stub wrapper understands spoken arithmetic in Polish and English', async () => {
    const mod = (await import(join(DIR, 'agent.mjs'))) as { solveSpoken(q: string): number | undefined };
    expect(mod.solveSpoken('Ile to jest siedemnaście plus dwadzieścia pięć?')).toBe(42);
    expect(mod.solveSpoken('Policz proszę dwanaście razy siedem.')).toBe(84);
    expect(mod.solveSpoken('What is seventeen plus twenty five?')).toBe(42);
    expect(mod.solveSpoken('Please calculate ninety minus thirty seven.')).toBe(53);
    expect(mod.solveSpoken('Ile to 17 + 25?')).toBe(42);
    expect(mod.solveSpoken('hello there')).toBeUndefined();
  });

  it('both specs load; the stub spec passes end to end with fake speech and says the result without the DONE marker', async () => {
    expect(loadVoiceSpec(join(DIR, 'orchestrator-voice.voice.yaml')).cases).toHaveLength(4);
    const spec = loadVoiceSpec(join(DIR, 'orchestrator-voice-stub.voice.yaml'));
    const provider = createMockProvider();
    const agent = await createAgent(spec.agent, { provider, baseDir: DIR });
    const judge: Judge = { evaluate: async (p) => JSON.stringify({ pass: /42|84|53/.test(p.split('Assistant replied')[1] ?? ''), score: 1, reason: 'ok' }) };
    const r = await runVoiceSpec(spec, { provider, agent, judge, outDir: out, specDir: DIR });
    const failed = r.cases.filter((c) => !c.passed).map((c) => `${c.id}: ${c.checks.filter((k) => k.status === 'fail').map((k) => k.detail).join(' | ')}`);
    expect(failed).toEqual([]);
    expect(r.cases.find((c) => c.id === 'pl-add')?.reply?.transcript).toBe('Wynik to 42.');
    expect(r.cases.find((c) => c.id === 'en-sub')?.reply?.transcript).toBe('The result is 53.');
  });
});
