// Voice-agent adapters. An adapter turns "a recording of a person asking something" into "what the agent answered".
//   ask({ audio, lang, caseId, outDir }) -> { replyAudio, replyText?, heard?, timings: { totalMs, ... } }
//   promo-mock  an in-process stand-in for the concept (find promotions by voice) so the whole pipeline can be exercised today
//   http        POST the recording to a real service and map its answer (the likely shape of the real agent)
//   command     run a program: it gets the input path and the output path, optionally prints the reply text
// Writing the adapter for the real agent is the only thing that changes when it becomes available.

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectLanguage, normalize } from './text.js';
import { parseWav, writeWav } from './wav.js';

const HERE = dirname(fileURLToPath(import.meta.url));

export function loadPromotions(file = resolve(HERE, '..', 'data', 'promotions.json')) {
  return JSON.parse(readFileSync(file, 'utf-8'));
}

/** Keyword search with stem matching (Polish inflection: "buty" / "butów" / "butach" all start with "but"). */
export function searchPromotions(query, lang, promotions = loadPromotions()) {
  const tokens = normalize(query).split(' ').filter((t) => t.length >= 3);
  const scored = promotions.map((p) => {
    const stems = (p.keywords[lang] ?? p.keywords.pl).map((k) => normalize(k));
    const score = tokens.filter((t) => stems.some((s) => s.length >= 3 && (t.startsWith(s) || (s.startsWith(t) && t.length >= 4)))).length;
    return { p, score };
  });
  return scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score || b.p.discountPct - a.p.discountPct).map((x) => x.p);
}

export function promoReply(hits, lang) {
  if (lang === 'pl') {
    if (hits.length === 0) return 'Niestety nie znalazłem promocji dla tego zapytania. Spróbuj zapytać inaczej.';
    const [a, b] = hits;
    const one = `Znalazłem promocję: ${a.name.pl}, teraz ${a.price} złotych zamiast ${a.oldPrice}, taniej o ${a.discountPct} procent.`;
    return b ? `${one} Mam też: ${b.name.pl}, ${b.price} złotych.` : one;
  }
  if (hits.length === 0) return 'Sorry, I could not find any promotions for that. Try asking in a different way.';
  const [a, b] = hits;
  const one = `I found a deal: ${a.name.en}, now ${a.price} zloty instead of ${a.oldPrice}, that is ${a.discountPct} percent off.`;
  return b ? `${one} There is also ${b.name.en} for ${b.price} zloty.` : one;
}

export const FAULTS = ['wrong-language', 'read-json', 'silent', 'slow', 'rambling'];

/**
 * @param {{ provider: any, promotions?: any[], fault?: string, slowMs?: number }} deps
 * `fault` makes the stand-in misbehave on purpose — it is how the evaluator itself is tested (a check that never fails proves nothing):
 *   wrong-language  answers in the other language      read-json  reads a JSON document aloud     silent  returns a silent recording
 *   slow            waits before answering             rambling   repeats the answer four times
 */
export function createPromoMockAgent({ provider, promotions, fault, slowMs = 12_000 }) {
  if (fault && !FAULTS.includes(fault)) throw new Error(`unknown fault "${fault}" (${FAULTS.join(' | ')})`);
  return {
    name: 'promo-mock',
    async ask({ audio, lang, caseId, outDir }) {
      const t0 = Date.now();
      const heard = await provider.stt({ audio, lang: lang ?? undefined });
      const tStt = Date.now();
      const spoken = heard.language === 'pl' || heard.language === 'en' ? heard.language : (detectLanguage(heard.text) ?? lang ?? 'en');
      const hits = searchPromotions(heard.text, spoken, promotions);
      let replyText = promoReply(hits, fault === 'wrong-language' ? (spoken === 'pl' ? 'en' : 'pl') : spoken);
      const replyLang = fault === 'wrong-language' ? (spoken === 'pl' ? 'en' : 'pl') : spoken;
      if (fault === 'read-json') replyText = JSON.stringify({ status: 'ok', results: hits.map((h) => ({ id: h.id, price: h.price })) });
      if (fault === 'rambling') replyText = `${replyText} ${replyText} ${replyText} ${replyText}`;
      if (fault === 'slow') await new Promise((r) => setTimeout(r, slowMs));
      const tSearch = Date.now();
      const out = join(outDir, `${caseId}.reply.wav`);
      await provider.tts({ text: replyText, lang: replyLang, out });
      if (fault === 'silent') {
        const w = parseWav(readFileSync(out));
        writeFileSync(out, writeWav(new Float32Array(w.samples.length), w.sampleRate));
      }
      const t1 = Date.now();
      return { replyAudio: out, replyText, heard: heard.text, heardLanguage: spoken, timings: { totalMs: t1 - t0, sttMs: tStt - t0, searchMs: tSearch - tStt, ttsMs: t1 - tSearch }, meta: { hits: hits.map((h) => h.id) } };
    },
    close() {},
  };
}

const dig = (obj, path) => String(path ?? '').split('.').filter(Boolean).reduce((o, k) => (o == null ? undefined : o[k]), obj);

/**
 * config: { url, headers?, requestAs: 'wav' | 'json', audioField?, extra?, replyAs: 'wav' | 'json',
 *           replyTextPath?, replyAudioPath? (base64 WAV), heardPath?, timeoutMs? }
 */
export function createHttpAgent(config, { fetchImpl = fetch } = {}) {
  return {
    name: 'http',
    async ask({ audio, lang, caseId, outDir }) {
      const t0 = Date.now();
      const wav = readFileSync(audio);
      const asJson = (config.requestAs ?? 'wav') === 'json';
      const res = await fetchImpl(config.url, {
        method: 'POST',
        headers: { ...(asJson ? { 'content-type': 'application/json' } : { 'content-type': 'audio/wav' }), ...(config.headers ?? {}) },
        body: asJson ? JSON.stringify({ [config.audioField ?? 'audio']: wav.toString('base64'), language: lang, ...(config.extra ?? {}) }) : wav,
        signal: AbortSignal.timeout(config.timeoutMs ?? 120_000),
      });
      if (!res.ok) throw new Error(`agent answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const tFirst = Date.now();
      const out = join(outDir, `${caseId}.reply.wav`);
      mkdirSync(dirname(out), { recursive: true });
      let replyText;
      let heard;
      if ((config.replyAs ?? 'wav') === 'wav') {
        writeFileSync(out, Buffer.from(await res.arrayBuffer()));
      } else {
        const j = await res.json();
        const b64 = dig(j, config.replyAudioPath ?? 'audio');
        if (typeof b64 !== 'string') throw new Error(`no audio at "${config.replyAudioPath ?? 'audio'}" in the agent's JSON answer`);
        writeFileSync(out, Buffer.from(b64, 'base64'));
        replyText = dig(j, config.replyTextPath);
        heard = dig(j, config.heardPath);
      }
      return { replyAudio: out, ...(replyText ? { replyText: String(replyText) } : {}), ...(heard ? { heard: String(heard) } : {}), timings: { totalMs: Date.now() - t0, firstByteMs: tFirst - t0 } };
    },
    close() {},
  };
}

/** config: { command, args: ['{in}', '{out}', '{lang}'], replyTextFrom?: 'stdout', timeoutMs? } — {in}/{out}/{lang} are substituted. */
export function createCommandAgent(config) {
  return {
    name: 'command',
    ask({ audio, lang, caseId, outDir }) {
      const out = join(outDir, `${caseId}.reply.wav`);
      mkdirSync(dirname(out), { recursive: true });
      const args = (config.args ?? ['{in}', '{out}']).map((a) => a.replaceAll('{in}', resolve(audio)).replaceAll('{out}', resolve(out)).replaceAll('{lang}', lang ?? ''));
      const t0 = Date.now();
      return new Promise((resolveAsk, reject) => {
        const child = spawn(config.command, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: false });
        let stdout = '';
        let stderr = '';
        const timer = setTimeout(() => { child.kill(); reject(new Error(`agent command timed out after ${config.timeoutMs ?? 120_000} ms`)); }, config.timeoutMs ?? 120_000);
        child.stdout.on('data', (d) => { stdout += d; });
        child.stderr.on('data', (d) => { stderr += d; });
        child.on('error', (e) => { clearTimeout(timer); reject(e); });
        child.on('close', (code) => {
          clearTimeout(timer);
          if (code !== 0) return reject(new Error(`agent command exited ${code}: ${stderr.slice(0, 200)}`));
          resolveAsk({ replyAudio: out, ...(config.replyTextFrom === 'stdout' && stdout.trim() ? { replyText: stdout.trim() } : {}), timings: { totalMs: Date.now() - t0 } });
        });
      });
    },
    close() {},
  };
}

export function createAgent(config, deps) {
  switch (config?.type) {
    case 'promo-mock': return createPromoMockAgent({ provider: deps.provider, promotions: deps.promotions, ...(config.fault ? { fault: config.fault } : {}), ...(config.slowMs ? { slowMs: config.slowMs } : {}) });
    case 'http': return createHttpAgent(config, deps);
    case 'command': return createCommandAgent(config);
    default: throw new Error(`unknown agent type "${config?.type}" (promo-mock | http | command)`);
  }
}
