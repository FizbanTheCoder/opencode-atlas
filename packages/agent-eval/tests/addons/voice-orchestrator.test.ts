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
    // plays both roles of the model: the customer (writes the question for `user:` cases) and the grader (checks the arithmetic it is shown)
    const judge: Judge = { evaluate: async (p) => {
      if (p.includes('You play a customer')) return JSON.stringify({ question: p.includes('Polish') ? 'Ile to jest 23 plus 19?' : 'What is 34 plus 28?' });
      const said = /Customer said: (.*)/.exec(p)?.[1] ?? '';
      const nums = said.match(/\d+/g)?.map(Number) ?? [];
      const sum = nums.length === 2 ? nums[0]! + nums[1]! : undefined;
      const reply = p.split('Assistant replied')[1] ?? '';
      const ok = sum !== undefined ? reply.includes(String(sum)) : /42|84|53/.test(reply);
      return JSON.stringify({ pass: ok, score: 1, reason: 'ok' });
    } };
    const r = await runVoiceSpec(spec, { provider, agent, judge, outDir: out, specDir: DIR });
    const failed = r.cases.filter((c) => !c.passed).map((c) => `${c.id}: ${c.checks.filter((k) => k.status === 'fail').map((k) => k.detail).join(' | ')}`);
    expect(failed).toEqual([]);
    expect(r.cases.find((c) => c.id === 'pl-add')?.reply?.transcript).toBe('Wynik to 42.');
    expect(r.cases.find((c) => c.id === 'en-sub')?.reply?.transcript).toBe('The result is 53.');
    expect(r.cases.find((c) => c.id === 'sim-pl-add')?.reply?.transcript).toBe('Wynik to 42.'); // 23 + 19, said by the simulated customer
    expect(r.cases.find((c) => c.id === 'sim-en-add')?.reply?.transcript).toBe('The result is 62.');
  });
});
