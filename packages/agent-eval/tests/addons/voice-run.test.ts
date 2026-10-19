import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Judge } from '../../src/assertions/judge.js';
import { createAgent, createCommandAgent, createHttpAgent, type AgentConfig } from '../../src/addons/voice/agents.js';
import { createMockProvider, createOpenAiProvider } from '../../src/addons/voice/providers.js';
import { loadVoiceSpec, reportHtml, reportMarkdown, runVoiceSpec, type VoiceSpec } from '../../src/addons/voice/run.js';
import { parseWav } from '../../src/addons/voice/wav.js';

const EXAMPLE = resolve(__dirname, '..', '..', 'examples', 'voice-promo', 'voice-evals');
let dir: string;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'voice-addon-')); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const moduleAgent = (fault?: string): AgentConfig => ({ type: 'module', path: join(EXAMPLE, 'agent.mjs'), config: { promotions: join(EXAMPLE, 'promotions.json'), ...(fault ? { fault, slowMs: 50 } : {}) } });

// a judge that grades like a person would: checks the meaning of what was said against the facts it was given
const grader: Judge = {
  async evaluate(prompt: string) {
    const said = /Assistant replied \(transcript\): (.*)/.exec(prompt)?.[1] ?? '';
    const offTopic = /weather|pogod/i.test(said);
    const wrongPrice = /2490|1990|27990/.test(said);
    const rubric = /RUBRIC[^\n]*\n([\s\S]*?)(?:\nFACTS|\n<data>)/.exec(prompt)?.[1] ?? '';
    const rubricNeedsPrice = /249/.test(rubric) && !/249/.test(said);
    const ok = !offTopic && !wrongPrice && !rubricNeedsPrice && said.length > 0;
    return JSON.stringify({ pass: ok, score: ok ? 0.95 : 0.1, reason: offTopic ? 'off topic' : wrongPrice ? 'price not in facts' : rubricNeedsPrice ? 'price missing' : 'fine' });
  },
};

describe('spec loading', () => {
  it('validates ids, inputs, language, repeats and passRate; the bundled specs load', () => {
    const f = join(dir, 'bad.voice.json');
    const bad = (cases: unknown): void => writeFileSync(f, JSON.stringify({ name: 'x', cases }));
    bad([{ id: 'a', lang: 'de', say: 'x' }]);
    expect(() => loadVoiceSpec(f)).toThrow(/pl or en/);
    bad([{ id: 'a' }]);
    expect(() => loadVoiceSpec(f)).toThrow(/needs "say"/);
    bad([{ id: 'a', lang: 'pl', say: 'x' }, { id: 'a', lang: 'pl', say: 'y' }]);
    expect(() => loadVoiceSpec(f)).toThrow(/duplicate/);
    bad([{ id: '../x', lang: 'pl', say: 'x' }]);
    expect(() => loadVoiceSpec(f)).toThrow(/may only use/);
    bad([{ id: 'a', lang: 'pl', say: 'x', repeats: 99 }]);
    expect(() => loadVoiceSpec(f)).toThrow(/repeats/);
    bad([{ id: 'a', lang: 'pl', say: 'x', passRate: 0 }]);
    expect(() => loadVoiceSpec(f)).toThrow(/passRate/);
    expect(loadVoiceSpec(join(EXAMPLE, 'promo-agent.voice.yaml')).cases).toHaveLength(6);
    expect(loadVoiceSpec(join(EXAMPLE, 'evaluator-selftest.voice.yaml')).cases).toHaveLength(8);
  });
});

describe('running a spec with the mock speech provider and the stand-in agent', () => {
  it('the real example spec passes: Polish and English, exact checks + a judge on the meaning, repeats aggregated', async () => {
    const provider = createMockProvider();
    const spec = loadVoiceSpec(join(EXAMPLE, 'promo-agent.voice.yaml'));
    const agent = await createAgent(spec.agent, { provider, baseDir: EXAMPLE });
    const r = await runVoiceSpec(spec, { provider, agent, judge: grader, outDir: join(dir, 'ok'), specDir: EXAMPLE });
    const failed = r.cases.filter((c) => !c.passed).map((c) => `${c.id}: ${c.checks.filter((k) => k.status === 'fail').map((k) => k.detail).join(' | ')} ${c.error ?? ''}`);
    expect(failed).toEqual([]);
    expect(r.summary).toMatchObject({ cases: 6, passed: 6, attempts: 7 }); // pl-shoes is asked twice
    const shoes = r.cases.find((c) => c.id === 'pl-shoes')!;
    expect(shoes.attempts).toHaveLength(2);
    expect(shoes.passRate).toBe(1);
    expect(shoes.checks.some((k) => k.type === 'llm_judge' && k.status === 'pass')).toBe(true);
    expect(reportMarkdown(r)).toContain('6/6 cases passed');
    expect(reportHtml(r)).toContain('<audio controls');
  });

  it('without a judge the semantic checks are skipped, loudly in the report, never green by accident', async () => {
    const provider = createMockProvider();
    const spec = loadVoiceSpec(join(EXAMPLE, 'promo-agent.voice.yaml'));
    const agent = await createAgent(spec.agent, { provider, baseDir: EXAMPLE });
    const r = await runVoiceSpec(spec, { provider, agent, outDir: join(dir, 'nojudge'), specDir: EXAMPLE, only: ['en-laptop'] });
    expect(r.cases[0]?.checks.filter((k) => k.type === 'llm_judge').every((k) => k.status === 'skip')).toBe(true);
    expect(r.judge).toBe(false);
    expect(reportMarkdown(r)).toContain('Skipped checks');
  });

  it('the evaluator self-test: every injected fault is caught by the intended check', async () => {
    const provider = createMockProvider();
    const spec = loadVoiceSpec(join(EXAMPLE, 'evaluator-selftest.voice.yaml'));
    // the stand-in reports the latency it is told to have: 5 s for the slow fault, ~0.3 s (+ the lead-in of the audio) otherwise
    for (const c of spec.cases) if (c.agent?.type === 'module' && c.agent.config?.['fault'] === 'slow') c.agent.config = { ...c.agent.config, slowMs: 5000 };
    for (const a of spec.defaults?.assert ?? []) if (a.type === 'latency_ms') a.max = 2000;
    const agent = await createAgent(spec.agent, { provider, baseDir: EXAMPLE });
    const r = await runVoiceSpec(spec, { provider, agent, makeAgent: (c) => createAgent(c, { provider, baseDir: EXAMPLE }), judge: grader, outDir: join(dir, 'self'), specDir: EXAMPLE });
    const by = Object.fromEntries(r.cases.map((c) => [c.id, c]));
    for (const id of ['fault-wrong-language', 'fault-reads-json-aloud', 'fault-silent', 'fault-rambling', 'fault-wrong-price', 'fault-off-topic']) expect(by[id]?.passed, `${id}: ${JSON.stringify(by[id]?.missed)} ${by[id]?.error ?? ''}`).toBe(true);
    expect(by['healthy-control']?.checks.filter((k) => k.status === 'fail')).toEqual([]);
  });

  it('a negative case whose fault is NOT caught fails; a missing recording or a crashing agent is reported on the case', async () => {
    const provider = createMockProvider();
    const spec: VoiceSpec = { name: 't', cases: [{ id: 'missed', lang: 'en', say: 'Any deals on laptops', expectFail: ['audible'], assert: [{ type: 'audible' }] }, { id: 'no-file', lang: 'pl', audio: 'nope.wav' }] };
    const agent = await createAgent(moduleAgent(), { provider, baseDir: EXAMPLE });
    const r = await runVoiceSpec(spec, { provider, agent, outDir: join(dir, 'neg'), specDir: dir });
    expect(r.cases[0]).toMatchObject({ passed: false, missed: ['audible'] });
    expect(r.cases[1]?.passed).toBe(false);
    expect(r.cases[1]?.error).toMatch(/ENOENT|no such file|was not found/i);
    const boom = await runVoiceSpec({ name: 't', cases: [{ id: 'x', lang: 'en', say: 'hi there friend' }] }, { provider, agent: { name: 'b', ask: async () => { throw new Error('boom'); }, close() {} }, outDir: join(dir, 'boom') });
    expect(boom.cases[0]?.error).toBe('boom');
  });

  it('variable answers: repeats + passRate — 2 of 3 attempts passing meets 0.6 but not 1', async () => {
    const provider = createMockProvider();
    let n = 0;
    const flaky = { name: 'flaky', close() {}, async ask(req: { caseId: string; outDir: string }) {
      const text = ++n === 2 ? 'The weather is lovely today and worth a walk.' : 'I found a deal: Aero running shoes for 249 zloty.';
      const out = join(req.outDir, `${req.caseId}.reply.wav`);
      await provider.tts({ text, lang: 'en', out });
      return { replyAudio: out, replyText: text, timings: { totalMs: 10 } };
    } };
    const mk = (passRate: number): VoiceSpec => ({ name: 't', cases: [{ id: 'c', lang: 'en', say: 'Any deals on running shoes', repeats: 3, passRate, assert: [{ type: 'llm_judge', rubric: 'offers shoes at 249 zloty' }] }] });
    n = 0;
    const lenient = await runVoiceSpec(mk(0.6), { provider, agent: flaky, judge: grader, outDir: join(dir, 'f1') });
    expect(lenient.cases[0]).toMatchObject({ repeats: 3, passed: true });
    expect(lenient.cases[0]?.passRate).toBeCloseTo(0.667, 2);
    n = 0;
    const strict = await runVoiceSpec(mk(1), { provider, agent: flaky, judge: grader, outDir: join(dir, 'f2') });
    expect(strict.cases[0]?.passed).toBe(false);
    expect(strict.cases[0]?.checks.some((k) => k.status === 'fail' && /weather|off topic/.test(k.detail))).toBe(true); // it shows the failing attempt
    expect(reportMarkdown(strict)).toContain('attempt 2: FAIL');
  });
});

describe('adapters and providers', () => {
  it('http adapter: sends the recording, maps a JSON answer (audio + text + what it understood)', async () => {
    const provider = createMockProvider();
    const reply = join(dir, 'srv-reply.wav');
    await provider.tts({ text: 'Znalazłem promocję na buty', lang: 'pl', out: reply });
    let received: { type: string | undefined; bytes: number } | undefined;
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        received = { type: req.headers['content-type'], bytes: Buffer.concat(chunks).length };
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ result: { heard: 'szukam promocji na buty', text: 'Znalazłem promocję na buty', audio: readFileSync(reply).toString('base64') } }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const input = join(dir, 'q.wav');
      await provider.tts({ text: 'Szukam promocji na buty', lang: 'pl', out: input });
      const port = (server.address() as { port: number }).port;
      const agent = createHttpAgent({ type: 'http', url: `http://127.0.0.1:${port}/voice`, requestAs: 'wav', replyAs: 'json', replyAudioPath: 'result.audio', replyTextPath: 'result.text', heardPath: 'result.heard' });
      const a = await agent.ask({ audio: input, lang: 'pl', caseId: 'c1', outDir: join(dir, 'http') });
      expect(received?.type).toBe('audio/wav');
      expect(received?.bytes).toBeGreaterThan(1000);
      expect([a.replyText, a.heard]).toEqual(['Znalazłem promocję na buty', 'szukam promocji na buty']);
      expect((await provider.stt({ audio: a.replyAudio })).text).toBe('Znalazłem promocję na buty');
    } finally {
      server.close();
    }
  });

  it('command adapter: placeholders are substituted, no shell, stdout becomes the reply text', async () => {
    const provider = createMockProvider();
    const input = join(dir, 'cq.wav');
    await provider.tts({ text: 'hello there', lang: 'en', out: input });
    const script = join(dir, 'agent.cjs');
    writeFileSync(script, "const fs=require('fs');const [i,o,l]=process.argv.slice(2);fs.copyFileSync(i,o);console.log('echo '+l);");
    mkdirSync(join(dir, 'cmd'), { recursive: true });
    const a = await createCommandAgent({ type: 'command', command: process.execPath, args: [script, '{in}', '{out}', '{lang}'], replyTextFrom: 'stdout' }).ask({ audio: input, lang: 'en', caseId: 'c', outDir: join(dir, 'cmd') });
    expect(a.replyText).toBe('echo en');
    expect(parseWav(readFileSync(a.replyAudio)).durationMs).toBeGreaterThan(300);
    await expect(createCommandAgent({ type: 'command', command: process.execPath, args: ['-e', 'process.exit(3)'] }).ask({ audio: input, lang: 'en', caseId: 'd', outDir: join(dir, 'cmd') })).rejects.toThrow(/exited 3/);
  });

  it('openai provider is opt-in: key required, nothing sent without it, request shapes', async () => {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const wav = readFileSync(join(dir, 'q.wav'));
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return String(url).endsWith('/audio/speech') ? new Response(wav, { status: 200 }) : new Response(JSON.stringify({ text: ' Cześć ', language: 'polish', duration: 1.5, segments: [{ start: 0, end: 1.5, text: ' Cześć ' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    await expect(createOpenAiProvider({ env: {}, fetchImpl }).tts({ text: 'x', lang: 'pl', out: join(dir, 'o.wav') })).rejects.toThrow(/OPENAI_API_KEY is not set/);
    expect(seen).toHaveLength(0);
    const p = createOpenAiProvider({ apiKey: 'sk-test', fetchImpl });
    await p.tts({ text: 'Cześć', lang: 'pl', out: join(dir, 'o.wav') });
    expect(seen[0]?.url).toBe('https://api.openai.com/v1/audio/speech');
    expect(JSON.parse(String(seen[0]?.init.body)).response_format).toBe('wav');
    const r = await p.stt({ audio: join(dir, 'o.wav'), lang: 'pl' });
    expect(seen[1]?.url).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect((seen[1]?.init.body as FormData).get('language')).toBe('pl');
    expect([r.text, r.durationMs]).toEqual(['Cześć', 1500]);
  });
});

describe('simulated customer (user: intent instead of a fixed sentence)', () => {
  const stand = (provider: ReturnType<typeof createMockProvider>) => ({ name: 'echo', close() {}, async ask(req: { audio: string; caseId: string; outDir: string }) {
    const heard = await provider.stt({ audio: req.audio });
    const out = join(req.outDir, `${req.caseId}.reply.wav`);
    await provider.tts({ text: `You said: ${heard.text}`, lang: 'en', out });
    return { replyAudio: out, replyText: `You said: ${heard.text}`, heard: heard.text, timings: { totalMs: 5 } };
  } });

  it('a model writes the question from the intent; one sentence per run by default, a new one per attempt with fresh; the judge sees the intent', async () => {
    const provider = createMockProvider();
    const prompts: string[] = [];
    let n = 0;
    const judge: Judge = { async evaluate(prompt: string) {
      prompts.push(prompt);
      if (prompt.includes('You play a customer')) return JSON.stringify({ question: `“Question number ${++n} about running shoes”` });
      return JSON.stringify({ pass: true, score: 1, reason: 'ok' });
    } };
    const spec: VoiceSpec = { name: 't', cases: [
      { id: 'shared', lang: 'en', user: { intent: 'find running shoes on offer', persona: 'impatient' }, repeats: 2, assert: [{ type: 'llm_judge', rubric: 'relevant' }] },
      { id: 'varied', lang: 'en', user: { intent: 'find running shoes on offer', fresh: true }, repeats: 2 },
    ] };
    const r = await runVoiceSpec(spec, { provider, agent: stand(provider), judge, outDir: join(dir, 'sim'), specDir: dir });
    const shared = r.cases.find((c) => c.id === 'shared')!;
    const varied = r.cases.find((c) => c.id === 'varied')!;
    expect(shared.attempts?.map((a) => a.question)).toEqual(['Question number 1 about running shoes', 'Question number 1 about running shoes']); // quotes stripped, one sentence for the run
    expect(varied.attempts?.map((a) => a.question)).toEqual(['Question number 2 about running shoes', 'Question number 3 about running shoes']);
    expect(shared.heard).toBe('Question number 1 about running shoes'); // the agent heard the generated sentence, through the mock speech
    expect(shared.say).toBe('Question number 1 about running shoes');
    const gen = prompts.find((p) => p.includes('You play a customer'))!;
    expect(gen).toContain('English');
    expect(gen).toContain('find running shoes on offer');
    expect(gen).toContain("manner: impatient");
    expect(prompts.find((p) => p.includes('This is attempt 2'))).toBeDefined();
    const judging = prompts.find((p) => p.includes('RUBRIC'))!;
    expect(judging).toContain('Customer intent: find running shoes on offer');
    expect(judging).toContain('Customer said: Question number 1 about running shoes');
    expect(r.summary.passed).toBe(2);
  });

  it('without a judge there is no simulated customer: the case reports why instead of speaking nothing; a bad `user:` is refused at load time', async () => {
    const provider = createMockProvider();
    const spec: VoiceSpec = { name: 't', cases: [{ id: 'c', lang: 'pl', user: { intent: 'x' } }] };
    const r = await runVoiceSpec(spec, { provider, agent: stand(provider), outDir: join(dir, 'sim2'), specDir: dir });
    expect(r.cases[0]?.passed).toBe(false);
    expect(r.cases[0]?.error).toMatch(/needs a model/);
    const f = join(dir, 'u.voice.json');
    const bad = (cases: unknown): void => writeFileSync(f, JSON.stringify({ name: 'x', cases }));
    bad([{ id: 'a', lang: 'pl', user: { intent: '  ' } }]);
    expect(() => loadVoiceSpec(f)).toThrow(/user.intent is required/);
    bad([{ id: 'a', lang: 'pl', say: 'x', user: { intent: 'y' } }]);
    expect(() => loadVoiceSpec(f)).toThrow(/only one of/);
    bad([{ id: 'a', user: { intent: 'y' } }]);
    expect(() => loadVoiceSpec(f)).toThrow(/pl or en/);
  });
});
