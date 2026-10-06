// Assertions for spoken replies. Each takes the measurements of one case and returns { type, status, detail, measured? }.
// status: 'pass' | 'fail' | 'skip' (the thing it needs was not produced — e.g. the agent does not report what it heard).
//
// What a case has (ctx):
//   lang, say                    what the test person says, and in which language
//   input        { metrics, transcript? }   the generated / recorded question (transcript only if an assertion asked for it)
//   reply        { metrics, transcript }    the agent's audio reply, and what a listener would HEAR (speech-to-text of it)
//   replyText, heard             what the agent itself says it answered / understood (optional, adapter-dependent)
//   timings                      { totalMs, firstByteMs? } measured around the call

import { detectLanguage, machineSpeech, normalize, wer, words } from './text.js';

const pass = (type, detail, measured) => ({ type, status: 'pass', detail, ...(measured !== undefined ? { measured } : {}) });
const fail = (type, detail, measured) => ({ type, status: 'fail', detail, ...(measured !== undefined ? { measured } : {}) });
const skip = (type, detail) => ({ type, status: 'skip', detail });

const needles = (a) => (a.any ?? a.all ?? (a.value !== undefined ? [a.value] : [])).map(String);
const has = (haystack, needle) => ` ${normalize(haystack)} `.includes(` ${normalize(needle)} `) || normalize(haystack).includes(normalize(needle));

/** The latency a listener experiences: until the first audio the agent produced, plus dead air at the start of that audio. */
export function responseLatencyMs(ctx) {
  const first = ctx.timings?.firstByteMs ?? ctx.timings?.totalMs;
  return first === undefined ? undefined : first + (ctx.reply.metrics.leadingSilenceMs ?? 0);
}

const REGISTRY = {
  transcript_contains(a, ctx) {
    const list = needles(a);
    const text = ctx.reply.transcript.text;
    const ok = a.all ? list.every((n) => has(text, n)) : list.some((n) => has(text, n));
    return ok ? pass(a.type, `heard ${a.all ? 'all of' : 'one of'}: ${list.join(' | ')}`) : fail(a.type, `expected ${a.all ? 'all of' : 'one of'} [${list.join(' | ')}] in what was heard: "${text}"`, text);
  },
  transcript_not_contains(a, ctx) {
    const text = ctx.reply.transcript.text;
    const found = needles(a).filter((n) => has(text, n));
    return found.length === 0 ? pass(a.type, 'none of the forbidden words was heard') : fail(a.type, `heard forbidden: ${found.join(' | ')}`, text);
  },
  transcript_regex(a, ctx) {
    const re = new RegExp(a.pattern, a.flags ?? 'iu');
    return re.test(ctx.reply.transcript.text) ? pass(a.type, `matches /${a.pattern}/`) : fail(a.type, `/${a.pattern}/ does not match "${ctx.reply.transcript.text}"`);
  },
  language(a, ctx) {
    const got = detectLanguage(ctx.reply.transcript.text) ?? ctx.reply.transcript.language;
    return got === a.is ? pass(a.type, `reply is ${got}`, got) : fail(a.type, `expected a ${a.is} reply, heard ${got ?? 'unclear'}`, got);
  },
  same_language_as_input(a, ctx) {
    const got = detectLanguage(ctx.reply.transcript.text) ?? ctx.reply.transcript.language;
    return got === ctx.lang ? pass(a.type, `answered in ${got}`, got) : fail(a.type, `asked in ${ctx.lang}, answered in ${got ?? 'unclear'}`, got);
  },
  heard_wer(a, ctx) {
    if (!ctx.say) return skip(a.type, 'the case has no `say` text to compare with');
    if (ctx.heard === undefined) return skip(a.type, 'the agent does not report what it understood');
    const v = wer(ctx.say, ctx.heard);
    return v <= (a.max ?? 0.3) ? pass(a.type, `agent understood the question (WER ${v})`, v) : fail(a.type, `agent misheard: said "${ctx.say}", understood "${ctx.heard}" (WER ${v} > ${a.max ?? 0.3})`, v);
  },
  input_intelligible(a, ctx) {
    if (!ctx.say || !ctx.input.transcript) return skip(a.type, 'no input transcript');
    const v = wer(ctx.say, ctx.input.transcript.text);
    return v <= (a.max ?? 0.3) ? pass(a.type, `the test question is intelligible (WER ${v})`, v) : fail(a.type, `the generated question itself is hard to recognise (WER ${v}): "${ctx.input.transcript.text}" — fix the test input before blaming the agent`, v);
  },
  text_audio_wer(a, ctx) {
    if (!ctx.replyText) return skip(a.type, 'the agent does not return its reply text');
    const v = wer(ctx.replyText, ctx.reply.transcript.text);
    return v <= (a.max ?? 0.25) ? pass(a.type, `the audio says what the text says (WER ${v})`, v) : fail(a.type, `audio and text differ (WER ${v} > ${a.max ?? 0.25}): text "${ctx.replyText}" / heard "${ctx.reply.transcript.text}"`, v);
  },
  latency_ms(a, ctx) {
    const v = responseLatencyMs(ctx);
    if (v === undefined) return skip(a.type, 'no timing available');
    return v <= a.max ? pass(a.type, `first sound after ${v} ms`, v) : fail(a.type, `first sound after ${v} ms (limit ${a.max})`, v);
  },
  duration_s(a, ctx) {
    const s = ctx.reply.metrics.durationMs / 1000;
    const okMin = a.min === undefined || s >= a.min;
    const okMax = a.max === undefined || s <= a.max;
    return okMin && okMax ? pass(a.type, `reply lasts ${s.toFixed(1)} s`, s) : fail(a.type, `reply lasts ${s.toFixed(1)} s (allowed ${a.min ?? 0}–${a.max ?? '∞'} s)`, s);
  },
  max_words(a, ctx) {
    const n = words(ctx.reply.transcript.text).length;
    return n <= a.max ? pass(a.type, `${n} spoken words`, n) : fail(a.type, `${n} spoken words (limit ${a.max}) — too long for a voice reply`, n);
  },
  silence_ratio(a, ctx) {
    const v = ctx.reply.metrics.silenceRatio;
    return v <= a.max ? pass(a.type, `${Math.round(v * 100)}% silence`, v) : fail(a.type, `${Math.round(v * 100)}% of the reply is silence (limit ${Math.round(a.max * 100)}%)`, v);
  },
  longest_pause_ms(a, ctx) {
    const v = ctx.reply.metrics.longestPauseMs;
    return v <= a.max ? pass(a.type, `longest pause ${v} ms`, v) : fail(a.type, `a pause of ${v} ms inside the reply (limit ${a.max})`, v);
  },
  audible(a, ctx) {
    const min = a.minRmsDb ?? -40;
    const m = ctx.reply.metrics;
    return m.audible && m.rmsDb >= min ? pass(a.type, `level ${m.rmsDb} dBFS`, m.rmsDb) : fail(a.type, m.audible ? `too quiet: ${m.rmsDb} dBFS (min ${min})` : 'the reply is silent', m.rmsDb);
  },
  no_clipping(a, ctx) {
    const v = ctx.reply.metrics.clippedRatio;
    return v <= (a.max ?? 0.001) ? pass(a.type, 'no audible clipping', v) : fail(a.type, `${(v * 100).toFixed(2)}% of the samples are clipped`, v);
  },
  no_machine_speech(a, ctx) {
    const found = machineSpeech(ctx.reply.transcript.text);
    return found.length === 0 ? pass(a.type, 'nothing machine-like was read aloud') : fail(a.type, `the agent read machine output aloud: ${found.join(', ')}`, found);
  },
};

export const ASSERTION_TYPES = Object.keys(REGISTRY);

/** Which assertions need the input recording transcribed (costs one extra STT call per case). */
export const needsInputTranscript = (assertions) => assertions.some((a) => a.type === 'input_intelligible');

export function evaluate(assertions, ctx) {
  return assertions.map((a) => {
    const fn = REGISTRY[a.type];
    if (!fn) return fail(a.type ?? '(none)', `unknown assertion type "${a.type}" (known: ${ASSERTION_TYPES.join(', ')})`);
    try {
      return fn(a, ctx);
    } catch (e) {
      return fail(a.type, `assertion crashed: ${e instanceof Error ? e.message : e}`);
    }
  });
}
