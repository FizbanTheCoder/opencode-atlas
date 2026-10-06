import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { analyzeAudio } from './audio-metrics.js';
import { evaluate, needsInputTranscript, responseLatencyMs } from './assertions.js';
import { parseWav } from './wav.js';

/**
 * Spec (JSON, `*.voice-eval.json`):
 * { "name": "...", "agent": { "type": "promo-mock" | "http" | "command", ... },
 *   "defaults": { "assert": [ ... ] },                       // added to every case
 *   "cases": [ { "id": "pl-shoes", "lang": "pl", "say": "…" | "audio": "path.wav", "assert": [ … ], "tags": [] } ] }
 */
export function loadSpec(file) {
  const spec = JSON.parse(readFileSync(file, 'utf-8'));
  if (!spec.cases?.length) throw new Error(`${file}: no cases`);
  const ids = new Set();
  for (const c of spec.cases) {
    if (!c.id || ids.has(c.id)) throw new Error(`${file}: missing or duplicate case id "${c.id}"`);
    ids.add(c.id);
    if (!c.say && !c.audio) throw new Error(`${file}: case ${c.id} needs "say" (text to speak) or "audio" (a recording)`);
    if (c.say && !['pl', 'en'].includes(c.lang)) throw new Error(`${file}: case ${c.id}: "lang" must be pl or en when "say" is used`);
  }
  return spec;
}

const hash = (s) => createHash('sha1').update(s).digest('hex').slice(0, 8);

/**
 * @param {object} spec
 * @param {{ provider: any, agent: any, makeAgent?: (config: object) => any, outDir: string, specDir?: string, only?: string[], log?: (s: string) => void }} o
 */
export async function runSpec(spec, { provider, agent, makeAgent, outDir, specDir = '.', only, log = () => {} }) {
  const started = new Date();
  mkdirSync(join(outDir, 'inputs'), { recursive: true });
  mkdirSync(join(outDir, 'replies'), { recursive: true });
  const cases = [];
  for (const c of spec.cases.filter((x) => !only || only.includes(x.id))) {
    const t0 = Date.now();
    const result = { id: c.id, lang: c.lang, say: c.say, tags: c.tags ?? [], error: undefined };
    try {
      // 1. the question as audio: speak the text, or take a recording
      let inputPath;
      let ttsMs = 0;
      if (c.audio) inputPath = isAbsolute(c.audio) ? c.audio : resolve(specDir, c.audio);
      else {
        inputPath = join(outDir, 'inputs', `${c.id}.${hash(`${c.lang}|${c.say}`)}.wav`);
        if (!existsSync(inputPath)) ttsMs = (await provider.tts({ text: c.say, lang: c.lang, out: inputPath })).elapsedMs ?? 0;
      }
      const inWav = parseWav(readFileSync(inputPath));
      const input = { path: inputPath, metrics: analyzeAudio(inWav.samples, inWav.sampleRate), ttsMs };
      const assertions = [...(spec.defaults?.assert ?? []), ...(c.assert ?? [])];
      if (needsInputTranscript(assertions)) input.transcript = await provider.stt({ audio: inputPath, lang: c.lang });

      // 2. ask the agent
      const caseAgent = c.agent && makeAgent ? makeAgent(c.agent) : agent; // a case may name its own agent (negative cases use a faulty one)
      const answer = await caseAgent.ask({ audio: inputPath, lang: c.lang, caseId: c.id, outDir: join(outDir, 'replies') });

      // 3. measure and transcribe the reply — what a listener hears, not what the agent claims to have said
      const repWav = parseWav(readFileSync(answer.replyAudio));
      const reply = { path: answer.replyAudio, metrics: analyzeAudio(repWav.samples, repWav.sampleRate) };
      reply.transcript = await provider.stt({ audio: answer.replyAudio, lang: undefined });
      const ctx = { lang: c.lang, say: c.say, input, reply, replyText: answer.replyText, heard: answer.heard, timings: answer.timings };
      const checks = evaluate(assertions, ctx);
      Object.assign(result, {
        input: { path: input.path, ...input.metrics, ...(input.transcript ? { transcript: input.transcript.text } : {}) },
        reply: { path: reply.path, ...reply.metrics, transcript: reply.transcript.text, transcriptLanguage: reply.transcript.language },
        replyText: answer.replyText,
        heard: answer.heard,
        timings: answer.timings,
        responseLatencyMs: responseLatencyMs(ctx),
        meta: answer.meta,
        checks,
        // a negative case (`expectFail`) is about the evaluator: it passes only when exactly the named checks catch the fault
        ...(c.expectFail
          ? (() => {
              const failed = new Set(checks.filter((x) => x.status === 'fail').map((x) => x.type));
              const missed = c.expectFail.filter((t) => !failed.has(t));
              return { expectFail: c.expectFail, missed, passed: missed.length === 0 };
            })()
          : { passed: checks.every((x) => x.status !== 'fail') }),
      });
    } catch (e) {
      result.error = e instanceof Error ? e.message : String(e);
      result.passed = false;
      result.checks = [];
    }
    result.elapsedMs = Date.now() - t0;
    cases.push(result);
    log(`${result.passed ? 'PASS' : 'FAIL'}  ${c.id}${result.error ? `  (${result.error})` : ''}`);
  }
  const passed = cases.filter((c) => c.passed).length;
  return { name: spec.name, startedAt: started.toISOString(), provider: provider.name, agent: agent.name, outDir, summary: { cases: cases.length, passed, failed: cases.length - passed }, cases };
}

const cut = (s, n) => (s && s.length > n ? `${s.slice(0, n - 1)}…` : (s ?? ''));

export function reportMarkdown(r) {
  const L = [`# Voice eval — ${r.name}`, '', `${r.summary.passed}/${r.summary.cases} passed · provider ${r.provider} · agent ${r.agent} · ${r.startedAt}`, ''];
  L.push('| case | lang | result | first sound | reply length | what was asked → what the agent understood | what was heard back |', '|---|---|---|---|---|---|---|');
  for (const c of r.cases) {
    L.push(`| ${c.id} | ${c.lang ?? '-'} | ${c.passed ? 'pass' : '**FAIL**'} | ${c.responseLatencyMs !== undefined ? `${c.responseLatencyMs} ms` : '-'} | ${c.reply ? `${(c.reply.durationMs / 1000).toFixed(1)} s` : '-'} | ${cut(c.say, 60)} → ${cut(c.heard, 60) || '(not reported)'} | ${cut(c.reply?.transcript, 120)} |`);
  }
  const failed = r.cases.filter((c) => !c.passed);
  if (failed.length) {
    L.push('', '## Failures', '');
    for (const c of failed) {
      L.push(`### ${c.id}`);
      if (c.error) L.push(`- error: ${c.error}`);
      if (c.missed?.length) L.push(`- the evaluator did NOT catch the fault: expected failures of ${c.missed.join(', ')}`);
      for (const k of c.checks.filter((x) => x.status === 'fail')) L.push(`- **${k.type}**: ${k.detail}`);
      L.push('');
    }
  }
  const skipped = r.cases.flatMap((c) => c.checks.filter((x) => x.status === 'skip').map((x) => `${c.id}: ${x.type} — ${x.detail}`));
  if (skipped.length) L.push('', '## Skipped checks', '', ...skipped.map((s) => `- ${s}`));
  return L.join('\n') + '\n';
}

export function writeReport(r) {
  mkdirSync(r.outDir, { recursive: true });
  writeFileSync(join(r.outDir, 'report.json'), JSON.stringify(r, null, 2));
  writeFileSync(join(r.outDir, 'report.md'), reportMarkdown(r));
  return { json: join(r.outDir, 'report.json'), md: join(r.outDir, 'report.md') };
}

export const ensureDir = (p) => mkdirSync(dirname(p), { recursive: true });
