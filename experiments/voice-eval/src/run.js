import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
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
  writeFileSync(join(r.outDir, 'report.html'), reportHtml(r));
  return { json: join(r.outDir, 'report.json'), md: join(r.outDir, 'report.md'), html: join(r.outDir, 'report.html') };
}

export const ensureDir = (p) => mkdirSync(dirname(p), { recursive: true });

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const rel = (outDir, p) => relative(outDir, p).split(sep).map(encodeURIComponent).join('/');

/** Self-contained HTML (data inline, audio by relative path): open the file in a browser and press play. */
export function reportHtml(r) {
  const cases = r.cases.map((c) => {
    const audio = (label, p) => (p ? `<div class="a"><span>${label}</span><audio controls preload="none" src="${rel(r.outDir, p)}"></audio></div>` : '');
    const checks = (c.checks ?? []).map((k) => `<li class="${k.status}"><b>${esc(k.type)}</b> ${esc(k.detail)}</li>`).join('');
    return `<section class="case ${c.passed ? 'ok' : 'bad'}">
  <h2>${esc(c.id)} <small>${esc(c.lang ?? '')}</small> <em>${c.passed ? 'PASS' : 'FAIL'}</em></h2>
  ${c.error ? `<p class="err">error: ${esc(c.error)}</p>` : ''}
  <div class="grid">
    <div><h3>Question</h3><p class="say">${esc(c.say ?? '(recording)')}</p>${audio('play question', c.input?.path)}
      <p class="muted">the agent understood: <q>${esc(c.heard ?? '(not reported)')}</q></p></div>
    <div><h3>Reply</h3><p class="say">${esc(c.reply?.transcript ?? '')}</p>${audio('play reply', c.reply?.path)}
      <p class="muted">${c.responseLatencyMs !== undefined ? `first sound after ${c.responseLatencyMs} ms · ` : ''}${c.reply ? `${(c.reply.durationMs / 1000).toFixed(1)} s · ${c.reply.rmsDb} dBFS · ${Math.round(c.reply.silenceRatio * 100)}% silence` : ''}</p></div>
  </div>
  <ul class="checks">${checks}</ul>
</section>`;
  }).join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Voice eval — ${esc(r.name)}</title>
<style>
:root{color-scheme:light dark;--bg:#fff;--fg:#1c2330;--mut:#667085;--card:#f5f7fa;--ok:#1a7f4b;--bad:#c0362c;--line:#d9dee6}
@media (prefers-color-scheme:dark){:root{--bg:#0f172a;--fg:#e2e8f0;--mut:#94a3b8;--card:#1e293b;--ok:#4ade80;--bad:#f87171;--line:#334155}}
body{margin:0;padding:1.5rem;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,Segoe UI,sans-serif;max-width:1100px;margin-inline:auto}
h1{margin:0 0 .25rem}h2{margin:.2rem 0;font-size:1.05rem}h2 em{font-style:normal;font-size:.8rem;padding:.1rem .5rem;border-radius:1rem;border:1px solid currentColor;margin-left:.4rem}
.case{background:var(--card);border-left:5px solid var(--line);border-radius:.5rem;padding:1rem;margin:1rem 0}.case.ok{border-color:var(--ok)}.case.ok em{color:var(--ok)}.case.bad{border-color:var(--bad)}.case.bad em{color:var(--bad)}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:1rem}@media (max-width:700px){.grid{grid-template-columns:1fr}}
h3{margin:.2rem 0;font-size:.85rem;text-transform:uppercase;letter-spacing:.05em;color:var(--mut)}.say{margin:.2rem 0 .5rem;font-size:1.02rem}.muted{color:var(--mut);font-size:.85rem;margin:.4rem 0 0}
.a{display:flex;align-items:center;gap:.6rem}.a span{color:var(--mut);font-size:.8rem;min-width:5.5rem}audio{width:100%;max-width:340px;height:34px}
.checks{list-style:none;padding:0;margin:.8rem 0 0;font-size:.88rem}.checks li{padding:.15rem 0}.checks li.fail{color:var(--bad)}.checks li.pass::before{content:"✓ ";color:var(--ok)}.checks li.fail::before{content:"✗ "}.checks li.skip{color:var(--mut)}.checks li.skip::before{content:"– "}.err{color:var(--bad)}
</style></head><body>
<h1>Voice eval — ${esc(r.name)}</h1>
<p class="muted">${r.summary.passed}/${r.summary.cases} passed · provider ${esc(r.provider)} · agent ${esc(r.agent)} · ${esc(r.startedAt)}</p>
${cases}
<p class="muted">Experiment. Transcripts are produced by a speech recogniser and can contain recognition errors; listen to the audio before trusting a verdict.</p>
</body></html>
`;
}
