import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { extractJson, type Judge } from '../../assertions/judge.js';
import { createAgent, type AgentConfig, type VoiceAgent } from './agents.js';
import { ASSERTION_TYPES, evaluate, needsInputTranscript, responseLatencyMs, type CheckResult, type VoiceAssertion } from './assertions.js';
import { analyzeAudio, type AudioMetrics } from './metrics.js';
import type { SpeechProvider } from './providers.js';
import { parseWav } from './wav.js';

/**
 * Voice spec (`*.voice.yaml` / `*.voice.json`):
 *   name: promo-agent
 *   agent: { type: http | command | module, ... }
 *   facts: "text the judge may treat as ground truth"          # or factsFile: promotions.json
 *   defaults: { assert: [ ... ] }                              # added to every case
 *   cases:
 *     - id: pl-shoes
 *       lang: pl
 *       say: "Dzień dobry, szukam promocji na buty"            # spoken by the speech provider — or audio: recording.wav
 *       repeats: 3                                              # the agent never answers the same way twice: ask it several times …
 *       passRate: 0.67                                          # … and require this share of the attempts to pass (default 1)
 *       assert: [ { type: transcript_contains, any: [...] }, { type: llm_judge, preset: relevance } ]
 */
export interface VoiceCase {
  id: string;
  lang?: string;
  say?: string;
  /**
   * A simulated customer: instead of a fixed sentence, a model writes what the customer says from an intent (and a persona),
   * and that is spoken. `fresh: true` writes a new sentence for every attempt; default: one sentence per run, shared by the repeats.
   * Needs a judge (the LLM source of the add-on).
   */
  user?: { intent: string; persona?: string; fresh?: boolean };
  audio?: string;
  tags?: string[];
  assert?: VoiceAssertion[];
  repeats?: number;
  passRate?: number;
  facts?: string;
  expectFail?: string[];
  agent?: AgentConfig;
}

export interface VoiceSpec {
  name: string;
  description?: string;
  agent?: AgentConfig;
  facts?: string;
  factsFile?: string;
  defaults?: { assert?: VoiceAssertion[] };
  cases: VoiceCase[];
}

export const MAX_REPEATS = 20;

/** Parses and validates spec text (YAML or JSON). Throws one readable error naming the first problem. */
export function parseVoiceSpec(raw: string, kind: 'yaml' | 'json', label = 'spec'): VoiceSpec {
  let spec: VoiceSpec | null;
  try {
    spec = (kind === 'yaml' ? parseYaml(raw) : JSON.parse(raw)) as VoiceSpec | null;
  } catch (e) {
    throw new Error(`${label}: ${kind === 'yaml' ? 'YAML' : 'JSON'} does not parse: ${e instanceof Error ? (e.message.split('\n')[0] ?? e.message) : String(e)}`);
  }
  if (!spec || typeof spec !== 'object' || !Array.isArray(spec.cases) || spec.cases.length === 0) throw new Error(`${label}: no cases`);
  if (!spec.name) spec.name = label.replace(/^.*[\\/]/, '').replace(/\.voice\.(ya?ml|json)$/i, '');
  const ids = new Set<string>();
  for (const c of spec.cases) {
    if (!c || !c.id || ids.has(c.id)) throw new Error(`${label}: missing or duplicate case id "${c?.id}"`);
    ids.add(c.id);
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(c.id)) throw new Error(`${label}: case id "${c.id}" may only use letters, digits, "." "_" "-"`);
    const inputs = [c.say, c.audio, c.user].filter(Boolean).length;
    if (inputs === 0) throw new Error(`${label}: case ${c.id} needs "say" (text to speak), "audio" (a recording) or "user" (a simulated customer)`);
    if (inputs > 1) throw new Error(`${label}: case ${c.id}: use only one of "say", "audio", "user"`);
    if ((c.say || c.user) && !['pl', 'en'].includes(String(c.lang))) throw new Error(`${label}: case ${c.id}: "lang" must be pl or en when "say" or "user" is used`);
    if (c.user && (typeof c.user.intent !== 'string' || !c.user.intent.trim())) throw new Error(`${label}: case ${c.id}: user.intent is required`);
    if (c.repeats !== undefined && (!Number.isInteger(c.repeats) || c.repeats < 1 || c.repeats > MAX_REPEATS)) throw new Error(`${label}: case ${c.id}: "repeats" must be 1..${MAX_REPEATS}`);
    if (c.passRate !== undefined && (typeof c.passRate !== 'number' || c.passRate <= 0 || c.passRate > 1)) throw new Error(`${label}: case ${c.id}: "passRate" must be in (0, 1]`);
  }
  return spec;
}

export function loadVoiceSpec(file: string): VoiceSpec {
  return parseVoiceSpec(readFileSync(file, 'utf-8'), ['.yaml', '.yml'].includes(extname(file).toLowerCase()) ? 'yaml' : 'json', file);
}

/** Problems that do not stop a spec from loading but will make it misbehave: shown by the editor, never thrown. */
export function lintVoiceSpec(spec: VoiceSpec): string[] {
  const out: string[] = [];
  const known = new Set(ASSERTION_TYPES);
  const check = (where: string, list: VoiceAssertion[] | undefined): void => {
    for (const a of list ?? []) {
      if (!a || typeof a.type !== 'string') out.push(`${where}: an assertion without a type`);
      else if (!known.has(a.type)) out.push(`${where}: unknown assertion type "${a.type}" (known: ${[...known].join(', ')})`);
      else if (a.type === 'llm_judge' && !a.rubric && !a.preset) out.push(`${where}: llm_judge needs a rubric or a preset`);
      else if (a.type === 'meta_includes' && (!a.path || a.value === undefined)) out.push(`${where}: meta_includes needs path and value`);
      else if ((a.type === 'transcript_contains' || a.type === 'transcript_not_contains') && !a.value && !a.any?.length && !a.all?.length) out.push(`${where}: ${a.type} needs value, any or all`);
    }
  };
  check('defaults', spec.defaults?.assert);
  for (const c of spec.cases) {
    check(`case ${c.id}`, c.assert);
    if ((c.assert ?? []).length + (spec.defaults?.assert?.length ?? 0) === 0 && !c.expectFail) out.push(`case ${c.id}: no assertions — it can never fail`);
    if (c.expectFail && !c.agent) out.push(`case ${c.id}: expectFail without its own faulty agent — nothing is made to fail on purpose`);
  }
  if (!spec.agent) out.push('no `agent:` — the case cannot run');
  if (spec.cases.some((c) => (c.assert ?? []).concat(spec.defaults?.assert ?? []).some((a) => a.type === 'llm_judge')) && !spec.facts && !spec.factsFile) out.push('llm_judge is used but there are no `facts` / `factsFile`: the judge can only judge relevance, not correctness');
  return out;
}

const sha = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 8);

export interface AttemptResult {
  /** What the simulated customer said (generated) — or the fixed `say`. */
  question?: string;
  attempt: number;
  passed: boolean;
  error?: string;
  input?: { path: string; transcript?: string } & AudioMetrics;
  reply?: { path: string; transcript: string; transcriptLanguage?: string | undefined } & AudioMetrics;
  replyText?: string | undefined;
  heard?: string | undefined;
  timings?: Record<string, number | undefined>;
  responseLatencyMs?: number | undefined;
  meta?: Record<string, unknown> | undefined;
  checks: CheckResult[];
  expectFail?: string[];
  missed?: string[];
  elapsedMs: number;
}

export interface CaseResult extends AttemptResult {
  id: string;
  lang?: string | undefined;
  say?: string | undefined;
  tags: string[];
  /** Present when the case was asked more than once. */
  attempts?: AttemptResult[];
  repeats: number;
  /** Share of attempts that passed. */
  passRate: number;
  requiredPassRate: number;
}

export interface VoiceRunResult {
  name: string;
  startedAt: string;
  provider: string;
  judge: boolean;
  agent: string;
  outDir: string;
  summary: { cases: number; passed: number; failed: number; attempts: number };
  cases: CaseResult[];
}

export interface RunOptions {
  provider: SpeechProvider;
  agent: VoiceAgent;
  /** Builds the agent for a case that names its own (negative cases). */
  makeAgent?: (config: AgentConfig) => Promise<VoiceAgent>;
  judge?: Judge | undefined;
  outDir: string;
  specDir?: string;
  only?: string[];
  log?: (s: string) => void;
}

function readFacts(spec: VoiceSpec, specDir: string): string | undefined {
  const parts: string[] = [];
  if (spec.facts) parts.push(spec.facts);
  if (spec.factsFile) {
    const f = isAbsolute(spec.factsFile) ? spec.factsFile : resolve(specDir, spec.factsFile);
    if (existsSync(f)) parts.push(readFileSync(f, 'utf-8').slice(0, 8000));
  }
  return parts.join('\n') || undefined;
}

export async function runVoiceSpec(spec: VoiceSpec, o: RunOptions): Promise<VoiceRunResult> {
  const specDir = o.specDir ?? '.';
  const log = o.log ?? (() => {});
  const started = new Date();
  mkdirSync(join(o.outDir, 'inputs'), { recursive: true });
  mkdirSync(join(o.outDir, 'replies'), { recursive: true });
  const specFacts = readFacts(spec, specDir);
  const cases: CaseResult[] = [];
  const generated = new Map<string, string>(); // caseId -> question, for simulated customers that are not `fresh`

  for (const c of spec.cases.filter((x) => !o.only || o.only.includes(x.id))) {
    const repeats = c.repeats ?? 1;
    const required = c.passRate ?? 1;
    const attempts: AttemptResult[] = [];
    for (let n = 1; n <= repeats; n++) {
      attempts.push(await runAttempt(spec, c, n, repeats, o, specDir, specFacts, generated));
      log(`${attempts.at(-1)!.passed ? 'PASS' : 'FAIL'}  ${c.id}${repeats > 1 ? ` [${n}/${repeats}]` : ''}${attempts.at(-1)!.error ? `  (${attempts.at(-1)!.error})` : ''}`);
    }
    const passedN = attempts.filter((a) => a.passed).length;
    const rate = Math.round((passedN / attempts.length) * 1000) / 1000;
    // the case shows its first failing attempt (what to look at), else the first one
    const shown = attempts.find((a) => !a.passed) ?? attempts[0]!;
    cases.push({ ...shown, id: c.id, lang: c.lang, say: shown.question ?? c.say, tags: c.tags ?? [], repeats, passRate: rate, requiredPassRate: required, passed: rate >= required, ...(repeats > 1 ? { attempts } : {}) });
  }
  const passed = cases.filter((c) => c.passed).length;
  return { name: spec.name, startedAt: started.toISOString(), provider: o.provider.name, judge: !!o.judge, agent: o.agent.name, outDir: o.outDir, summary: { cases: cases.length, passed, failed: cases.length - passed, attempts: cases.reduce((n, c) => n + c.repeats, 0) }, cases };
}

async function runAttempt(spec: VoiceSpec, c: VoiceCase, n: number, repeats: number, o: RunOptions, specDir: string, specFacts: string | undefined, generated: Map<string, string>): Promise<AttemptResult> {
  const t0 = Date.now();
  const tag = repeats > 1 ? `${c.id}.${n}` : c.id;
  try {
    // 1. the question as audio (generated once per text, reused by every attempt) or a recording
    let inputPath: string;
    let question = c.say;
    if (c.user) {
      const key = c.user.fresh ? `${c.id}#${n}` : c.id;
      let q = generated.get(key);
      if (q === undefined) {
        q = await simulateCustomer(c.user, c.lang ?? 'en', n, o.judge);
        generated.set(key, q);
      }
      question = q;
    }
    if (c.audio) {
      const source = isAbsolute(c.audio) ? c.audio : resolve(specDir, c.audio);
      if (!existsSync(source)) throw new Error(`the recording of case ${c.id} was not found: ${source}`);
      // keep a copy in the run: the report plays the question from there (the run page serves only its own inputs/ and replies/),
      // and it stays as evidence when the recording is replaced or deleted later
      inputPath = join(o.outDir, 'inputs', `${c.id}.recording.wav`);
      copyFileSync(source, inputPath);
    } else {
      inputPath = join(o.outDir, 'inputs', `${c.id}.${sha(`${c.lang}|${question}`)}.wav`);
      if (!existsSync(inputPath)) await o.provider.tts({ text: question ?? '', lang: c.lang ?? 'en', out: inputPath });
    }
    const inWav = parseWav(readFileSync(inputPath));
    const assertions = [...(spec.defaults?.assert ?? []), ...(c.assert ?? [])];
    const inputTranscript = needsInputTranscript(assertions) ? await o.provider.stt({ audio: inputPath, ...(c.lang ? { lang: c.lang } : {}) }) : undefined;
    const inputMetrics = analyzeAudio(inWav.samples, inWav.sampleRate);

    // 2. ask the agent
    const agent = c.agent && o.makeAgent ? await o.makeAgent(c.agent) : o.agent;
    let answer;
    try {
      answer = await agent.ask({ audio: inputPath, lang: c.lang, caseId: tag, outDir: join(o.outDir, 'replies') });
    } finally {
      if (agent !== o.agent) agent.close();
    }

    // 3. what a listener would hear — not what the agent claims to have said
    const repWav = parseWav(readFileSync(answer.replyAudio));
    const replyMetrics = analyzeAudio(repWav.samples, repWav.sampleRate);
    const transcript = await o.provider.stt({ audio: answer.replyAudio });
    const facts = [specFacts, c.facts].filter(Boolean).join('\n') || undefined;
    const ctx = { lang: c.lang, say: question, intent: c.user?.intent, input: { metrics: inputMetrics, transcript: inputTranscript }, reply: { metrics: replyMetrics, transcript }, replyText: answer.replyText, heard: answer.heard, timings: answer.timings, meta: answer.meta, judge: o.judge, facts };
    const checks = await evaluate(assertions, ctx);

    const base: AttemptResult = {
      attempt: n,
      ...(question ? { question } : {}),
      passed: false,
      input: { path: inputPath, ...inputMetrics, ...(inputTranscript ? { transcript: inputTranscript.text } : {}) },
      reply: { path: answer.replyAudio, ...replyMetrics, transcript: transcript.text, transcriptLanguage: transcript.language },
      replyText: answer.replyText,
      heard: answer.heard,
      timings: answer.timings,
      responseLatencyMs: responseLatencyMs(ctx),
      meta: answer.meta,
      checks,
      elapsedMs: Date.now() - t0,
    };
    if (c.expectFail) {
      // a negative case is about the evaluator: it passes only when exactly the named checks catch the fault
      const failed = new Set(checks.filter((x) => x.status === 'fail').map((x) => x.type));
      const missed = c.expectFail.filter((t) => !failed.has(t));
      return { ...base, expectFail: c.expectFail, missed, passed: missed.length === 0 };
    }
    return { ...base, passed: checks.every((x) => x.status !== 'fail') };
  } catch (e) {
    return { attempt: n, passed: false, error: e instanceof Error ? e.message : String(e), checks: [], elapsedMs: Date.now() - t0 };
  }
}

const LANG_NAME = { pl: 'Polish', en: 'English' } as const;

/**
 * A simulated customer: a model writes what the customer says from an intent (and a persona). Spoken language is natural speech —
 * short, no quotes or stage directions. Needs the judge LLM (the add-on's LLM source); no judge, no simulated customer.
 */
export async function simulateCustomer(user: NonNullable<VoiceCase['user']>, lang: string, attempt: number, judge: Judge | undefined): Promise<string> {
  if (!judge) throw new Error('a simulated customer (user:) needs a model: configure the LLM source of the add-on (Add-ons → LLM source of the judge) and do not run with --no-judge');
  const prompt = [
    `You play a customer who speaks to a voice assistant. Write what the customer SAYS, in ${LANG_NAME[lang as 'pl' | 'en'] ?? 'English'}, as natural spoken language: one or two short sentences, no quotation marks, no stage directions, no explanation.`,
    `The customer's intent: ${user.intent.trim()}`,
    user.persona ? `The customer's manner: ${user.persona.trim()}` : '',
    attempt > 1 && user.fresh ? `This is attempt ${attempt}: word it differently from a typical first phrasing.` : '',
    'Reply with one JSON object only: {"question": "<what the customer says>"}',
  ].filter(Boolean).join('\n');
  const raw = await judge.evaluate(prompt);
  const parsed = extractJson(raw) as { question?: unknown } | null;
  const text = (typeof parsed?.question === 'string' ? parsed.question : String(raw)).replace(/^["'“„\s]+|["'”\s]+$/g, '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!text) throw new Error('the simulated customer produced no question');
  return text;
}

// ---------- reports ----------

const cut = (s: string | undefined, n: number): string => (s && s.length > n ? `${s.slice(0, n - 1)}…` : (s ?? ''));

export function reportMarkdown(r: VoiceRunResult): string {
  const L = [`# Voice eval — ${r.name}`, '', `${r.summary.passed}/${r.summary.cases} cases passed (${r.summary.attempts} attempts) · speech ${r.provider} · judge ${r.judge ? 'on' : 'off'} · agent ${r.agent} · ${r.startedAt}`, ''];
  L.push('| case | lang | result | attempts | first sound | asked → agent understood | heard back |', '|---|---|---|---|---|---|---|');
  for (const c of r.cases) {
    L.push(`| ${c.id} | ${c.lang ?? '-'} | ${c.passed ? 'pass' : '**FAIL**'} | ${c.repeats > 1 ? `${Math.round(c.passRate * c.repeats)}/${c.repeats} (need ${Math.round(c.requiredPassRate * 100)}%)` : '1'} | ${c.responseLatencyMs !== undefined ? `${c.responseLatencyMs} ms` : '-'} | ${cut(c.say, 60)} → ${cut(c.heard, 60) || '(not reported)'} | ${cut(c.reply?.transcript, 120)} |`);
  }
  const failed = r.cases.filter((c) => !c.passed);
  if (failed.length) {
    L.push('', '## Failures', '');
    for (const c of failed) {
      L.push(`### ${c.id}`);
      for (const a of c.attempts ?? [c]) {
        if (c.attempts) L.push(`attempt ${a.attempt}: ${a.passed ? 'pass' : 'FAIL'}`);
        if (a.error) L.push(`- error: ${a.error}`);
        if (a.missed?.length) L.push(`- the evaluator did NOT catch the fault: expected failures of ${a.missed.join(', ')}`);
        for (const k of a.checks.filter((x) => x.status === 'fail')) L.push(`- **${k.type}**: ${k.detail}`);
      }
      L.push('');
    }
  }
  const skipped = r.cases.flatMap((c) => c.checks.filter((x) => x.status === 'skip').map((x) => `${c.id}: ${x.type} — ${x.detail}`));
  if (skipped.length) L.push('', '## Skipped checks', '', ...skipped.map((s) => `- ${s}`));
  return L.join('\n') + '\n';
}

const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
const rel = (outDir: string, p: string): string => relative(outDir, p).split(sep).map(encodeURIComponent).join('/');

/** Self-contained HTML (data inline, audio by relative path): open the file in a browser and press play. */
export function reportHtml(r: VoiceRunResult): string {
  const cases = r.cases.map((c) => {
    const audio = (label: string, p: string | undefined): string => (p ? `<div class="a"><span>${label}</span><audio controls preload="none" src="${rel(r.outDir, p)}"></audio></div>` : '');
    const checks = c.checks.map((k) => `<li class="${k.status}"><b>${esc(k.type)}</b> ${esc(k.detail)}</li>`).join('');
    return `<section class="case ${c.passed ? 'ok' : 'bad'}">
  <h2>${esc(c.id)} <small>${esc(c.lang ?? '')}</small> <em>${c.passed ? 'PASS' : 'FAIL'}</em>${c.repeats > 1 ? ` <small>${Math.round(c.passRate * c.repeats)}/${c.repeats} attempts passed</small>` : ''}</h2>
  ${c.error ? `<p class="err">error: ${esc(c.error)}</p>` : ''}
  <div class="grid">
    <div><h3>Question</h3><p class="say">${esc(c.say ?? '(recording)')}</p>${audio('play question', c.input?.path)}<p class="muted">the agent understood: <q>${esc(c.heard ?? '(not reported)')}</q></p></div>
    <div><h3>Reply</h3><p class="say">${esc(c.reply?.transcript ?? '')}</p>${audio('play reply', c.reply?.path)}<p class="muted">${c.responseLatencyMs !== undefined ? `first sound after ${c.responseLatencyMs} ms · ` : ''}${c.reply ? `${(c.reply.durationMs / 1000).toFixed(1)} s · ${c.reply.rmsDb} dBFS · ${Math.round(c.reply.silenceRatio * 100)}% silence` : ''}</p></div>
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
.checks{list-style:none;padding:0;margin:.8rem 0 0;font-size:.88rem}.checks li.fail{color:var(--bad)}.checks li.pass::before{content:"✓ ";color:var(--ok)}.checks li.fail::before{content:"✗ "}.checks li.skip{color:var(--mut)}.checks li.skip::before{content:"– "}.err{color:var(--bad)}
</style></head><body>
<h1>Voice eval — ${esc(r.name)}</h1>
<p class="muted">${r.summary.passed}/${r.summary.cases} passed · speech ${esc(r.provider)} · judge ${r.judge ? 'on' : 'off'} · agent ${esc(r.agent)} · ${esc(r.startedAt)}</p>
${cases}
<p class="muted">Transcripts come from a speech recogniser and can contain recognition errors; listen before trusting a verdict.</p>
</body></html>
`;
}

export function writeVoiceReport(r: VoiceRunResult): { json: string; md: string; html: string } {
  mkdirSync(r.outDir, { recursive: true });
  const files = { json: join(r.outDir, 'report.json'), md: join(r.outDir, 'report.md'), html: join(r.outDir, 'report.html') };
  writeFileSync(files.json, JSON.stringify(r, null, 2));
  writeFileSync(files.md, reportMarkdown(r));
  writeFileSync(files.html, reportHtml(r));
  return files;
}

/** Convenience for callers that have only an agent config. */
export async function openAgent(config: AgentConfig | undefined, deps: { provider: SpeechProvider; baseDir: string; fetchImpl?: typeof fetch }): Promise<VoiceAgent> {
  return createAgent(config, deps);
}
