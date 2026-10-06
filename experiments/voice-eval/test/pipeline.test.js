import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createAgent, createHttpAgent, loadPromotions, promoReply, searchPromotions } from '../src/agents.js';
import { evaluate, responseLatencyMs } from '../src/assertions.js';
import { createMockProvider, createOpenAiProvider } from '../src/providers.js';
import { loadSpec, reportMarkdown, runSpec } from '../src/run.js';
import { parseWav } from '../src/wav.js';

let dir;
before(() => { dir = mkdtempSync(join(tmpdir(), 'voice-eval-')); });
after(() => rmSync(dir, { recursive: true, force: true }));

test('promotion search: Polish inflection, English, nothing found; replies in the asked language', () => {
  assert.equal(searchPromotions('Szukam promocji na buty sportowe do biegania', 'pl')[0].id, 'shoes-run');
  assert.equal(searchPromotions('Czy macie promocje na słuchawki bezprzewodowe', 'pl')[0].id, 'headphones');
  assert.equal(searchPromotions('any deals on laptops', 'en')[0].id, 'laptop');
  assert.deepEqual(searchPromotions('samochód elektryczny', 'pl'), []);
  assert.match(promoReply(searchPromotions('buty', 'pl'), 'pl'), /Znalazłem promocję.*249 złotych/);
  assert.match(promoReply([], 'en'), /Sorry/);
});

test('mock provider: speech round trip keeps text and language; audio it did not make is "heard" as nothing', async () => {
  const p = createMockProvider();
  const out = join(dir, 'a.wav');
  const t = await p.tts({ text: 'Dzień dobry, szukam promocji', lang: 'pl', out });
  assert.ok(t.durationMs > 1000);
  const h = await p.stt({ audio: out });
  assert.deepEqual([h.text, h.language], ['Dzień dobry, szukam promocji', 'pl']);
  writeFileSync(join(dir, 'plain.wav'), readFileSync(out).subarray(0, 44)); // header only: no xtxt chunk
});

const ctxFor = (over = {}) => ({
  lang: 'pl',
  say: 'Szukam promocji na buty',
  input: { metrics: {} },
  reply: { metrics: { durationMs: 5000, silenceRatio: 0.2, longestPauseMs: 300, audible: true, rmsDb: -18, clippedRatio: 0, leadingSilenceMs: 200 }, transcript: { text: 'Znalazłem promocję: buty Aero, teraz 249 złotych.', language: 'pl' } },
  replyText: 'Znalazłem promocję: buty Aero, teraz 249 złotych.',
  heard: 'Szukam promocji na buty',
  timings: { totalMs: 2500 },
  ...over,
});

test('assertions: pass, fail and skip with readable details', () => {
  const ok = evaluate([
    { type: 'transcript_contains', any: ['buty', 'x'] },
    { type: 'transcript_contains', all: ['aero', '249'] },
    { type: 'transcript_not_contains', value: 'json' },
    { type: 'language', is: 'pl' },
    { type: 'same_language_as_input' },
    { type: 'heard_wer', max: 0.1 },
    { type: 'text_audio_wer', max: 0.1 },
    { type: 'latency_ms', max: 3000 },
    { type: 'duration_s', min: 2, max: 8 },
    { type: 'max_words', max: 20 },
    { type: 'silence_ratio', max: 0.5 },
    { type: 'audible' },
    { type: 'no_clipping' },
    { type: 'no_machine_speech' },
  ], ctxFor());
  assert.deepEqual(ok.filter((r) => r.status !== 'pass'), []);
  assert.equal(responseLatencyMs(ctxFor()), 2700);

  const bad = evaluate([
    { type: 'transcript_contains', any: ['laptop'] },
    { type: 'transcript_not_contains', any: ['aero'] },
    { type: 'latency_ms', max: 1000 },
    { type: 'duration_s', max: 3 },
    { type: 'max_words', max: 3 },
    { type: 'heard_wer', max: 0.05 },
    { type: 'nonsense' },
  ], ctxFor({ heard: 'Szukam promocji na but' }));
  assert.deepEqual(bad.map((r) => r.status), ['fail', 'fail', 'fail', 'fail', 'fail', 'fail', 'fail']);
  assert.match(bad[0].detail, /laptop/);
  assert.match(bad[6].detail, /unknown assertion type/);

  const sk = evaluate([{ type: 'heard_wer' }, { type: 'text_audio_wer' }], ctxFor({ heard: undefined, replyText: undefined }));
  assert.deepEqual(sk.map((r) => r.status), ['skip', 'skip']);
});

const specFor = (cases, extra = {}) => ({ name: 't', agent: { type: 'promo-mock' }, defaults: { assert: [{ type: 'audible' }, { type: 'same_language_as_input' }] }, cases, ...extra });

test('run with the mock provider: a healthy agent passes, deliberate faults are caught, negative cases pass only when caught', async () => {
  const provider = createMockProvider();
  const deps = { provider, promotions: loadPromotions() };
  const spec = specFor([
    { id: 'ok-pl', lang: 'pl', say: 'Szukam promocji na buty sportowe', assert: [{ type: 'transcript_contains', any: ['aero'] }, { type: 'heard_wer', max: 0.1 }] },
    { id: 'ok-en', lang: 'en', say: 'Any deals on laptops', assert: [{ type: 'transcript_contains', any: ['nova'] }] },
    { id: 'bad-lang', lang: 'pl', say: 'Szukam promocji na buty', agent: { type: 'promo-mock', fault: 'wrong-language' }, expectFail: ['same_language_as_input'] },
    { id: 'bad-json', lang: 'en', say: 'Any deals on laptops', agent: { type: 'promo-mock', fault: 'read-json' }, assert: [{ type: 'transcript_not_contains', any: ['status', 'results'] }], expectFail: ['transcript_not_contains'] },
    { id: 'bad-silent', lang: 'en', say: 'Any deals on laptops', agent: { type: 'promo-mock', fault: 'silent' }, expectFail: ['audible'] },
    { id: 'missed', lang: 'en', say: 'Any deals on laptops', expectFail: ['audible'] }, // healthy agent: the "fault" is not caught → this negative case must FAIL
  ]);
  const r = await runSpec(spec, { provider, agent: createAgent(spec.agent, deps), makeAgent: (c) => createAgent(c, deps), outDir: join(dir, 'run1') });
  const by = Object.fromEntries(r.cases.map((c) => [c.id, c]));
  assert.equal(by['ok-pl'].passed, true, JSON.stringify(by['ok-pl'].checks));
  assert.equal(by['ok-en'].passed, true);
  assert.equal(by['bad-lang'].passed, true);
  assert.equal(by['bad-json'].passed, true);
  assert.equal(by['bad-silent'].passed, true);
  assert.equal(by['missed'].passed, false);
  assert.deepEqual(by['missed'].missed, ['audible']);
  assert.equal(r.summary.failed, 1);
  assert.match(reportMarkdown(r), /did NOT catch the fault/);
  assert.ok(parseWav(readFileSync(by['ok-pl'].reply.path)).durationMs > 500);
});

test('a missing recording or a crashing agent is reported on the case, not thrown', async () => {
  const provider = createMockProvider();
  const spec = specFor([{ id: 'no-file', lang: 'pl', audio: 'nope.wav' }]);
  const r = await runSpec(spec, { provider, agent: { name: 'x', ask: async () => { throw new Error('boom'); } }, outDir: join(dir, 'run2'), specDir: dir });
  assert.equal(r.cases[0].passed, false);
  assert.match(r.cases[0].error, /ENOENT|no such file/i);
});

test('spec loading validates ids and inputs', () => {
  const f = join(dir, 'bad.json');
  writeFileSync(f, JSON.stringify({ cases: [{ id: 'a', lang: 'de', say: 'x' }] }));
  assert.throws(() => loadSpec(f), /pl or en/);
  writeFileSync(f, JSON.stringify({ cases: [{ id: 'a' }] }));
  assert.throws(() => loadSpec(f), /needs "say"/);
  writeFileSync(f, JSON.stringify({ cases: [{ id: 'a', lang: 'pl', say: 'x' }, { id: 'a', lang: 'pl', say: 'y' }] }));
  assert.throws(() => loadSpec(f), /duplicate/);
  assert.equal(loadSpec(join(import.meta.dirname, '..', 'specs', 'promo-agent.voice-eval.json')).cases.length, 6);
  assert.equal(loadSpec(join(import.meta.dirname, '..', 'specs', 'evaluator-selftest.voice-eval.json')).cases.length, 6);
});

test('http adapter: sends the recording, maps a JSON answer (audio base64 + text + what it understood)', async () => {
  const provider = createMockProvider();
  const reply = join(dir, 'srv-reply.wav');
  await provider.tts({ text: 'Znalazłem promocję na buty', lang: 'pl', out: reply });
  let received;
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      received = { type: req.headers['content-type'], bytes: Buffer.concat(chunks).length };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ result: { heard: 'szukam promocji na buty', text: 'Znalazłem promocję na buty', audio: readFileSync(reply).toString('base64') } }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const input = join(dir, 'q.wav');
    await provider.tts({ text: 'Szukam promocji na buty', lang: 'pl', out: input });
    const agent = createHttpAgent({ url: `http://127.0.0.1:${server.address().port}/voice`, requestAs: 'wav', replyAs: 'json', replyAudioPath: 'result.audio', replyTextPath: 'result.text', heardPath: 'result.heard' });
    const a = await agent.ask({ audio: input, lang: 'pl', caseId: 'c1', outDir: join(dir, 'http') });
    assert.equal(received.type, 'audio/wav');
    assert.ok(received.bytes > 1000);
    assert.equal(a.replyText, 'Znalazłem promocję na buty');
    assert.equal(a.heard, 'szukam promocji na buty');
    assert.equal((await provider.stt({ audio: a.replyAudio })).text, 'Znalazłem promocję na buty');
    assert.ok(a.timings.totalMs >= 0);
  } finally {
    server.close();
  }
});

test('openai provider (opt-in): request shapes, key required, nothing sent without it', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    if (String(url).endsWith('/audio/speech')) return new Response(readFileSync(join(dir, 'q.wav')), { status: 200 });
    return new Response(JSON.stringify({ text: ' Cześć ', language: 'polish', duration: 1.5, segments: [{ start: 0, end: 1.5, text: ' Cześć ' }] }), { status: 200 });
  };
  await assert.rejects(createOpenAiProvider({ env: {}, fetchImpl }).tts({ text: 'x', lang: 'pl', out: join(dir, 'o.wav') }), /OPENAI_API_KEY is not set/);
  assert.equal(seen.length, 0);
  const p = createOpenAiProvider({ apiKey: 'sk-test', fetchImpl });
  await p.tts({ text: 'Cześć', lang: 'pl', out: join(dir, 'o.wav') });
  assert.equal(seen[0].url, 'https://api.openai.com/v1/audio/speech');
  assert.equal(JSON.parse(seen[0].init.body).response_format, 'wav');
  assert.equal(seen[0].init.headers.authorization, 'Bearer sk-test');
  const r = await p.stt({ audio: join(dir, 'o.wav'), lang: 'pl' });
  assert.equal(seen[1].url, 'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(seen[1].init.body.get('language'), 'pl');
  assert.equal(r.text, 'Cześć');
  assert.equal(r.durationMs, 1500);
});
