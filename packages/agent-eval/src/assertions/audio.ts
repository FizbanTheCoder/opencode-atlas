import { evaluate, type CheckResult, type VoiceAssertion, type VoiceContext } from '../addons/voice/assertions.js';
import { analyzeAudio } from '../addons/voice/metrics.js';
import type { AudioEvalContext } from '../audio/eval-audio.js';
import type { AssertionDef, AssertionResult } from '../types.js';
import type { Judge } from './judge.js';

/**
 * `type: audio` in a classic eval: one check on the voice sample sent to the agent or on the audio the agent produced, using the
 * checks of the voice add-on (`audio_check: transcript_contains | language | duration_s | silence_ratio | audible | max_words |
 * input_intelligible | llm_judge …`). The agent's text reply is the "reply text" those checks may compare with the audio.
 */

const EMPTY = analyzeAudio(new Float32Array(1), 16_000);

function toVoiceAssertion(def: AssertionDef): VoiceAssertion {
  const a: VoiceAssertion = { type: def.audio_check ?? '' };
  if (def.value !== undefined) a.value = def.value;
  if (def.any) a.any = def.any;
  if (def.all) a.all = def.all;
  if (def.pattern !== undefined) a.pattern = def.pattern;
  if (def.flags !== undefined) a.flags = def.flags;
  if (def.is !== undefined) a.is = def.is;
  if (def.path !== undefined) a.path = def.path;
  if (def.max !== undefined) a.max = def.max;
  if (def.min !== undefined) a.min = def.min;
  if (def.minRmsDb !== undefined) a.minRmsDb = def.minRmsDb;
  if (def.rubric !== undefined) a.rubric = def.rubric;
  if (def.preset !== undefined) a.preset = def.preset;
  if (def.facts !== undefined) a.facts = def.facts;
  if (def.minScore !== undefined) a.minScore = def.minScore;
  return a;
}

const label = (def: AssertionDef): string => `audio:${def.audio_check ?? '?'}`;

function map(def: AssertionDef, r: CheckResult): AssertionResult {
  const measured = r.measured === undefined ? undefined : typeof r.measured === 'string' ? r.measured : JSON.stringify(r.measured);
  const expected = def.value ?? def.pattern ?? def.is ?? (def.max !== undefined ? `<= ${def.max}` : def.min !== undefined ? `>= ${def.min}` : def.rubric);
  if (r.status === 'skip') return { type: label(def), expected, actual: 'skipped', passed: true, message: `skipped: ${r.detail}` };
  return { type: label(def), expected, actual: measured, passed: r.status === 'pass', message: r.detail };
}

export async function assertAudio(def: AssertionDef, ctx: { audio?: AudioEvalContext; replyText: string; durationMs?: number; judge?: Judge }): Promise<AssertionResult> {
  const check = def.audio_check ?? '';
  const audio = ctx.audio;
  const fail = (message: string): AssertionResult => ({ type: label(def), expected: def.value ?? def.pattern ?? def.is, actual: undefined, passed: false, message });
  if (!audio) return fail('no audio in this test case (add audio and / or audio_reply)');
  const needsInput = check === 'input_intelligible';
  if (needsInput && !audio.input) return fail('input_intelligible needs an audio input on the test case');
  if (!needsInput && (!audio.reply || 'missing' in audio.reply)) return fail(audio.reply && 'missing' in audio.reply ? audio.reply.missing : 'this test case has no audio_reply: nothing to check');
  const reply = !audio.reply || 'missing' in audio.reply ? { metrics: EMPTY, transcript: { text: '', durationMs: 0, elapsedMs: 0 } } : audio.reply;
  const vctx: VoiceContext = {
    lang: audio.input?.lang ?? audio.lang,
    say: audio.input?.say ?? audio.input?.transcript?.text,
    input: audio.input ? { metrics: audio.input.metrics, transcript: audio.input.transcript } : { metrics: EMPTY },
    reply,
    replyText: ctx.replyText || undefined,
    heard: audio.heard,
    meta: audio.meta,
    timings: audio.timings ?? (ctx.durationMs !== undefined ? { totalMs: ctx.durationMs } : undefined),
    judge: ctx.judge,
  };
  const [r] = await evaluate([toVoiceAssertion(def)], vctx);
  return map(def, r ?? { type: check, status: 'fail', detail: 'the check returned nothing' });
}
