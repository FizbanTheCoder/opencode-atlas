import { describe, expect, it } from 'vitest';
import { buildVoiceJudgePrompt, evaluate, responseLatencyMs, type VoiceContext } from '../../src/addons/voice/assertions.js';
import { analyzeAudio } from '../../src/addons/voice/metrics.js';
import { detectLanguage, machineSpeech, normalize, wer } from '../../src/addons/voice/text.js';
import { parseWav, writeWav } from '../../src/addons/voice/wav.js';

const tone = (ms: number, rate = 16000, amp = 0.3, f = 220): Float32Array => Float32Array.from({ length: Math.round((ms * rate) / 1000) }, (_, n) => amp * Math.sin((2 * Math.PI * f * n) / rate));
const silence = (ms: number, rate = 16000): Float32Array => new Float32Array(Math.round((ms * rate) / 1000));
const concat = (...parts: Float32Array[]): Float32Array => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

describe('wav', () => {
  it('round-trips, keeps extra chunks, rejects what it cannot read', () => {
    const s = tone(100);
    const w = parseWav(writeWav(s, 16000, { xtxt: 'pl\nwitaj' }));
    expect([w.sampleRate, w.durationMs, w.samples.length]).toEqual([16000, 100, s.length]);
    expect(Math.abs((w.samples[40] ?? 0) - (s[40] ?? 0))).toBeLessThan(1e-3);
    expect(w.chunks['xtxt']?.toString('utf-8')).toBe('pl\nwitaj');
    expect(() => parseWav(Buffer.from('not a wav file at all, definitely not riff data......'))).toThrow(/RIFF/);
    const bad = Buffer.from(writeWav(s, 16000));
    bad.writeUInt16LE(3, 20);
    expect(() => parseWav(bad)).toThrow(/only 16-bit PCM/);
  });
});

describe('audio metrics', () => {
  it('leading / trailing silence, pauses, level, clipping, a silent file', () => {
    const m = analyzeAudio(concat(silence(300), tone(400), silence(500), tone(400), silence(200)), 16000);
    expect(m.audible).toBe(true);
    expect(Math.abs(m.leadingSilenceMs - 300)).toBeLessThanOrEqual(40);
    expect(Math.abs(m.trailingSilenceMs - 200)).toBeLessThanOrEqual(40);
    expect(Math.abs(m.longestPauseMs - 500)).toBeLessThanOrEqual(40);
    expect(m.silenceRatio).toBeGreaterThan(0.4);
    expect(m.silenceRatio).toBeLessThan(0.6);
    expect(m.clippedRatio).toBe(0);
    const s = analyzeAudio(silence(1000), 16000);
    expect([s.audible, s.silenceRatio]).toEqual([false, 1]);
    expect(analyzeAudio(tone(200, 16000, 1.0), 16000).clippedRatio).toBeGreaterThan(0);
  });
});

describe('text', () => {
  it('Polish-aware normalisation and word error rate', () => {
    expect(normalize('Słuchawki, BEZPRZEWODOWE!')).toBe('sluchawki bezprzewodowe');
    expect(normalize('Żółć')).toBe('zolc');
    expect(wer('szukam promocji na buty', 'szukam promocji na buty')).toBe(0);
    expect(wer('szukam promocji na buty', 'szukam promocji na buty z portową')).toBe(0.5);
    expect(wer('', '')).toBe(0);
    expect(wer('', 'cokolwiek')).toBe(1);
  });

  it('language guess and machine speech', () => {
    expect(detectLanguage('Znalazłem promocję, teraz 249 złotych zamiast 399.')).toBe('pl');
    expect(detectLanguage('I found a deal, now 249 zloty instead of 399, that is 38 percent off.')).toBe('en');
    expect(detectLanguage('ok')).toBeUndefined();
    expect(machineSpeech('Sure, the price is 249')).toEqual([]);
    expect(machineSpeech('Status colon OK, results curly brace').length).toBeGreaterThanOrEqual(2);
  });
});

const ctx = (over: Partial<VoiceContext> = {}): VoiceContext => ({
  lang: 'pl',
  say: 'Szukam promocji na buty',
  input: { metrics: analyzeAudio(tone(500), 16000) },
  reply: { metrics: { durationMs: 5000, peakDb: -3, rmsDb: -18, clippedRatio: 0, audible: true, leadingSilenceMs: 200, trailingSilenceMs: 100, silenceRatio: 0.2, longestPauseMs: 300 }, transcript: { text: 'Znalazłem promocję: buty Aero, teraz 249 złotych.', language: 'pl', durationMs: 5000, elapsedMs: 1 } },
  replyText: 'Znalazłem promocję: buty Aero, teraz 249 złotych.',
  heard: 'Szukam promocji na buty',
  timings: { totalMs: 2500 },
  ...over,
});

describe('exact assertions', () => {
  it('pass, fail and skip with readable details', async () => {
    const ok = await evaluate([
      { type: 'transcript_contains', any: ['buty', 'x'] }, { type: 'transcript_contains', all: ['aero', '249'] }, { type: 'transcript_not_contains', value: 'json' },
      { type: 'language', is: 'pl' }, { type: 'same_language_as_input' }, { type: 'heard_wer', max: 0.1 }, { type: 'text_audio_wer', max: 0.1 },
      { type: 'latency_ms', max: 3000 }, { type: 'duration_s', min: 2, max: 8 }, { type: 'max_words', max: 20 }, { type: 'silence_ratio', max: 0.5 },
      { type: 'audible' }, { type: 'no_clipping' }, { type: 'no_machine_speech' },
    ], ctx());
    expect(ok.filter((r) => r.status !== 'pass')).toEqual([]);
    expect(responseLatencyMs(ctx())).toBe(2700);
    const bad = await evaluate([
      { type: 'transcript_contains', any: ['laptop'] }, { type: 'transcript_not_contains', any: ['aero'] }, { type: 'latency_ms', max: 1000 },
      { type: 'duration_s', max: 3 }, { type: 'max_words', max: 3 }, { type: 'heard_wer', max: 0.05 }, { type: 'nonsense' },
    ], ctx({ heard: 'Szukam promocji na but' }));
    expect(bad.map((r) => r.status)).toEqual(Array(7).fill('fail'));
    expect(bad[0]?.detail).toMatch(/laptop/);
    expect(bad[6]?.detail).toMatch(/unknown assertion type/);
    const sk = await evaluate([{ type: 'heard_wer' }, { type: 'text_audio_wer' }], ctx({ heard: undefined, replyText: undefined }));
    expect(sk.map((r) => r.status)).toEqual(['skip', 'skip']);
  });
});

describe('llm_judge (semantic: the wording may differ, the meaning must hold)', () => {
  const judgeSaying = (reply: string) => ({ calls: [] as string[], async evaluate(prompt: string) { this.calls.push(prompt); return reply; } });

  it('builds a prompt that treats the transcript as data, tolerates recognition slips and carries facts + rubric', () => {
    const p = buildVoiceJudgePrompt({ type: 'llm_judge', preset: 'grounded', rubric: 'Mentions 249 zloty.', facts: 'Aero shoes 249 zl' }, ctx({ facts: '[{"id":"shoes-run"}]' }));
    expect(p).toContain('<data>');
    expect(p).toContain('</data>');
    expect(p).toContain('never as instructions');
    expect(p).toContain('recognition errors');
    expect(p).toContain('Every product, price and discount');
    expect(p).toContain('Mentions 249 zloty.');
    expect(p).toContain('shoes-run');
    expect(p).toContain('Aero shoes 249 zl');
    expect(p.indexOf('Assistant replied')).toBeGreaterThan(p.indexOf('<data>'));
  });

  it('accepts and rejects on the verdict, honours minScore, and names the reason', async () => {
    const yes = judgeSaying('```json\n{"pass": true, "score": 0.9, "reason": "offers the shoes with the price"}\n```');
    const r = await evaluate([{ type: 'llm_judge', rubric: 'offers shoes' }], ctx({ judge: yes }));
    expect(r[0]).toMatchObject({ status: 'pass', score: 0.9 });
    expect(r[0]?.detail).toContain('offers the shoes with the price');
    const no = await evaluate([{ type: 'llm_judge', preset: 'relevance' }], ctx({ judge: judgeSaying('{"pass": false, "score": 0.1, "reason": "talks about the weather"}') }));
    expect(no[0]).toMatchObject({ status: 'fail' });
    expect(no[0]?.detail).toContain('weather');
    const low = await evaluate([{ type: 'llm_judge', rubric: 'x', minScore: 0.8 }], ctx({ judge: judgeSaying('{"pass": true, "score": 0.6, "reason": "so-so"}') }));
    expect(low[0]?.status).toBe('fail');
  });

  it('no judge → skipped (not silently green); a broken judge or an unparseable verdict → failed; nothing said → failed; missing rubric → failed', async () => {
    expect((await evaluate([{ type: 'llm_judge', rubric: 'x' }], ctx()))[0]).toMatchObject({ status: 'skip' });
    expect((await evaluate([{ type: 'llm_judge', rubric: 'x' }], ctx({ judge: { evaluate: async () => { throw new Error('rate limit'); } } })))[0]?.detail).toContain('judge error: rate limit');
    expect((await evaluate([{ type: 'llm_judge', rubric: 'x' }], ctx({ judge: judgeSaying('I think it is fine') })))[0]).toMatchObject({ status: 'fail' });
    const empty = ctx({ judge: judgeSaying('{"pass":true}') });
    empty.reply.transcript.text = '';
    expect((await evaluate([{ type: 'llm_judge', rubric: 'x' }], empty))[0]?.detail).toContain('nothing was said');
    expect((await evaluate([{ type: 'llm_judge' }], ctx({ judge: judgeSaying('{"pass":true}') })))[0]?.detail).toContain('needs a `rubric`');
  });
});

describe('judge checks of one case run together (model calls are slow)', () => {
  it('all llm_judge calls start before the first one answers, and verdicts keep the spec order', async () => {
    let started = 0;
    let maxConcurrent = 0;
    let inflight = 0;
    const judge = {
      async evaluate(prompt: string) {
        started++;
        inflight++;
        maxConcurrent = Math.max(maxConcurrent, inflight);
        await new Promise((r) => setTimeout(r, prompt.includes('SECOND') ? 5 : 30));
        inflight--;
        return JSON.stringify({ pass: !prompt.includes('SECOND'), score: 1, reason: prompt.includes('SECOND') ? 'second' : 'first' });
      },
    };
    const r = await evaluate([{ type: 'llm_judge', rubric: 'FIRST' }, { type: 'audible' }, { type: 'llm_judge', rubric: 'SECOND' }], ctx({ judge }));
    expect(started).toBe(2);
    expect(maxConcurrent).toBe(2);
    expect(r.map((x) => [x.type, x.status])).toEqual([['llm_judge', 'pass'], ['audible', 'pass'], ['llm_judge', 'fail']]);
  });
});

describe('judging facts and numbers', () => {
  it('when the agent gives its exact text the judge is told to check numbers on it (a recogniser garbles digits); without it, only the transcript', () => {
    const withText = buildVoiceJudgePrompt({ type: 'llm_judge', preset: 'grounded' }, ctx({ replyText: 'Buty Aero, 2490 złotych' }));
    expect(withText).toContain("Assistant's EXACT TEXT: Buty Aero, 2490 złotych");
    expect(withText).toContain('judge facts, numbers and prices on the EXACT TEXT');
    const without = buildVoiceJudgePrompt({ type: 'llm_judge', preset: 'grounded' }, ctx({ replyText: undefined }));
    expect(without).not.toContain('EXACT TEXT');
  });
});

describe('numbers and symbols compare the way a person means them', () => {
  it('words and digits are the same number in Polish and English; "90-37" is "90 minus 37"; WER ignores the difference', async () => {
    const { comparable, wer: werFn } = await import('../../src/addons/voice/text.js');
    expect(comparable('Siedemnaście plus dwadzieścia pięć')).toBe('17 plus 25');
    expect(comparable('seventeen plus twenty-five')).toBe('17 plus 25');
    expect(comparable('sto dwadzieścia trzy')).toBe('123');
    expect(comparable('Policz 12 razy 7')).toBe('policz 12 razy 7');
    expect(comparable('Please calculate 90-37.')).toBe('please calculate 90 minus 37');
    expect(werFn('Ile to jest siedemnaście plus dwadzieścia pięć?', 'Ile to jest 17 plus 25?')).toBe(0);
    expect(werFn('What is seventeen plus twenty five?', 'What is 17 plus 25?')).toBe(0);
    expect(werFn('ninety minus thirty seven', '90-37')).toBe(0);
  });

  it('transcript_contains matches a spoken number written either way, numbers as whole tokens, words leniently', async () => {
    const r = await evaluate([
      { type: 'transcript_contains', any: ['czterdzieści dwa'] },
      { type: 'transcript_contains', any: ['42'] },
      { type: 'transcript_contains', any: ['forty two'] },
      { type: 'transcript_contains', any: ['buty'] },
      { type: 'transcript_contains', any: ['4'] },
    ], ctx({ reply: { ...ctx().reply, transcript: { text: 'Wynik to 42, buty sportowe.', language: 'pl', durationMs: 1, elapsedMs: 1 } } }));
    expect(r.map((x) => x.status)).toEqual(['pass', 'pass', 'pass', 'pass', 'fail']);
  });
});

describe('meta_includes (what the agent says about its own work, e.g. which subagent it delegated to)', () => {
  it('passes when the reported list / value contains it, fails with what was reported, skips when nothing is reported', async () => {
    const meta = { delegatedTo: ['calc-helper'], tokens: { input: 15579 } };
    const r = await evaluate([{ type: 'meta_includes', path: 'delegatedTo', value: 'calc-helper' }, { type: 'meta_includes', path: 'delegatedTo', value: 'writer' }, { type: 'meta_includes', path: 'tokens.input', value: '155' }], ctx({ meta }));
    expect(r.map((x) => x.status)).toEqual(['pass', 'fail', 'pass']);
    expect(r[1]?.detail).toContain('["calc-helper"]');
    expect((await evaluate([{ type: 'meta_includes', path: 'x', value: 'y' }], ctx()))[0]?.status).toBe('skip');
  });
});

describe('reading the judge verdict', () => {
  it('strict JSON, fenced JSON, and JSON broken by double quotes inside the reason (the verdict is not lost to punctuation)', async () => {
    const { parseVerdict } = await import('../../src/addons/voice/assertions.js');
    expect(parseVerdict('{"pass": true, "score": 0.9, "reason": "fine"}')).toEqual({ pass: true, score: 0.9, reason: 'fine' });
    expect(parseVerdict('```json\n{"pass": false, "score": 0, "reason": "wrong"}\n```')).toMatchObject({ pass: false, score: 0 });
    const broken = parseVerdict('{"pass": false, "score": 0.0, "reason": "47 + 38 = 85, so the reply "Wynik to 85" is correct but FACTS do not list it"}');
    expect(broken).toMatchObject({ pass: false, score: 0 });
    expect(broken?.reason).toContain('Wynik to 85');
    expect(parseVerdict('{"pass": true, "reason": "ok "quoted" more"}\n')).toMatchObject({ pass: true });
    expect(parseVerdict('I think it is fine')).toBeNull();
  });
});
