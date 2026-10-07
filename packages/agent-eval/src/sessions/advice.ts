import type { Finding, SessionThresholds } from './findings.js';
import { DEFAULT_THRESHOLDS } from './findings.js';
import type { Session } from './model.js';
import { delegationsOf, shortAgent, startContext } from './delegations.js';
import { estimateTokens } from './util.js';

/**
 * Savings and speed advice (S26): turns what the analysis measured into suggestions with an estimated gain.
 * Principles — every suggestion carries its evidence, a **range** (never one made-up number), how sure we are
 * (`measured` from the recording, `estimated` with a stated factor, `hypothesis` that needs a check) and what could go wrong.
 * Suggestions that rest on the same turns or sessions do not add up twice: the one with the higher priority is counted, the
 * others are listed as alternatives. Nothing is sent anywhere and no model is called.
 */

export type AdviceKind = 'merge-calls' | 'cap-rounds' | 'parallelize' | 'share-payload' | 'shrink-context' | 'trim-output' | 'reduce-reasoning' | 'cheaper-model';
export type Confidence = 'measured' | 'estimated' | 'hypothesis';

export interface Range {
  min: number;
  max: number;
}

export interface Advice {
  id: string;
  kind: AdviceKind;
  title: string;
  /** One sentence, plain language. */
  why: string;
  agent?: string;
  sessionIds: string[];
  evidence: Array<{ sessionId: string; turn?: number; note: string }>;
  saving: { tokens?: Range; ms?: Range; costUsd?: Range };
  confidence: Confidence;
  caveats: string[];
  /** What this suggestion rests on; two suggestions sharing a claim are alternatives. */
  claims: string[];
  /** false when an earlier suggestion already claims the same turns / sessions (the gain is not added to the total). */
  counted: boolean;
  /** The suggestion that already covers it, when not counted. */
  alternativeTo?: string;
  /** How to check afterwards that it helped. */
  verify: string;
}

export interface AdviceSummary {
  items: Advice[];
  /** Sum over the counted suggestions only. */
  total: { tokens: Range; ms: Range; costUsd?: Range };
}

/** USD per million tokens, per model id (as it appears in the sessions); optional, supplied by the project. */
export type PriceTable = Record<string, { input: number; output: number; cacheRead?: number }>;

/** Keeps valid price entries, reports the rest (a typo must be visible, never silently change the advice). */
export function sanitizePrices(raw: unknown): { prices: PriceTable; ignored: string[] } {
  const prices: PriceTable = {};
  const ignored: string[] = [];
  if (raw === undefined || raw === null) return { prices, ignored };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { prices, ignored: ['(prices must be an object: model -> { input, output, cacheRead? } in USD per million tokens)'] };
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  for (const [model, v] of Object.entries(raw as Record<string, unknown>).slice(0, 200)) {
    const e = v as Record<string, unknown> | null;
    if (!e || typeof e !== 'object' || !num(e['input']) || !num(e['output']) || (e['cacheRead'] !== undefined && !num(e['cacheRead']))) ignored.push(`${model} (needs numeric input and output, optional cacheRead)`);
    else prices[model] = { input: e['input'], output: e['output'], ...(e['cacheRead'] !== undefined ? { cacheRead: e['cacheRead'] as number } : {}) };
  }
  return { prices, ignored };
}

export interface AdviceOptions {
  thresholds?: Partial<SessionThresholds>;
  prices?: PriceTable;
}

const scale = (n: number, lo: number, hi: number): Range => ({ min: Math.round(n * lo), max: Math.round(n * hi) });
const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);
const fmtK = (n: number): string => (n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(n));
const fmtS = (ms: number): string => `${Math.round(ms / 1000)} s`;

const PRIORITY: Record<AdviceKind, number> = { 'merge-calls': 1, parallelize: 2, 'share-payload': 3, 'shrink-context': 4, 'trim-output': 5, 'reduce-reasoning': 6, 'cap-rounds': 7, 'cheaper-model': 8 };

const CACHE_NOTE = 'Most of these tokens are probably cache reads, which cost far less than fresh input; changing the start of a prompt can also invalidate the cache.';

export function buildAdvice(sessions: Session[], findings: Finding[], options: AdviceOptions = {}): AdviceSummary {
  const th: SessionThresholds = { ...DEFAULT_THRESHOLDS, ...options.thresholds };
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const roots = new Set(sessions.filter((s) => !sessions.some((p) => p.children.includes(s.id))).map((s) => s.id));
  const out: Advice[] = [];

  // ---- merge-calls / cap-rounds: the same subagent called round after round ----
  for (const f of findings.filter((x) => x.rule === 'subagent-rework')) {
    const s = byId.get(f.sessionId);
    if (!s) continue;
    const turns = f.related ?? [];
    const callee = f.title.replace(/ called in \d+ rounds$/, '');
    const ds = delegationsOf(s, byId, { wholeSession: !roots.has(s.id) }).filter((d) => d.callee === callee && turns.includes(d.turnIndex));
    const firstTurn = Math.min(...ds.map((d) => d.turnIndex));
    const later = ds.filter((d) => d.turnIndex !== firstTurn);
    const starts = later.map((d) => d.childStartContext).filter((n): n is number => n !== undefined);
    const claims = later.flatMap((d) => (d.childId ? [`s:${d.childId}`, `ctx:${d.childId}`] : [`t:${s.id}:${d.turnIndex}`]));
    const evidence = later.map((d) => ({ sessionId: s.id, turn: d.turnIndex, note: `round ${turns.indexOf(d.turnIndex) + 1}: ${d.promptChars} chars of prompt${d.childTokens !== undefined ? `, ${fmtK(d.childTokens)} tokens in the subagent session` : ''}` }));
    if (starts.length > 0) {
      const startSum = sum(starts);
      out.push(advice('merge-calls', `${f.id}`, {
        title: `Give ${callee} the whole job in one call (now ${turns.length} rounds)`,
        why: `${callee} is started again for every round and re-reads its whole start-up context (~${fmtK(Math.round(startSum / starts.length))} tokens) each time.`,
        sessionIds: [s.id], evidence, saving: { tokens: scale(startSum, 0.5, 1) }, confidence: 'estimated', claims,
        caveats: ['The work of the later rounds stays; only the repeated start-up context goes away.', 'Merging rounds is possible only when the later rounds do not depend on a decision made between them.', CACHE_NOTE],
        verify: `Fewer calls to ${callee} per request; compare tokens of the tagged sessions before / after.`,
        ...(f.agent ? { agent: f.agent } : {}),
      }));
    } else {
      out.push(advice('merge-calls', `${f.id}`, {
        title: `Give ${callee} the whole job in one call (now ${turns.length} rounds)`,
        why: `${callee} is started again for every round; the subagent sessions are not imported, so the saving is a rough guess.`,
        sessionIds: [s.id], evidence, saving: { tokens: scale(f.impact?.tokens ?? 0, 0.1, 0.3) }, confidence: 'hypothesis', claims,
        caveats: ['Import the subagent sessions to get a measured estimate.', 'Merging rounds is possible only when the later rounds do not depend on a decision made between them.'],
        verify: `Fewer calls to ${callee} per request; compare tokens before / after.`,
        ...(f.agent ? { agent: f.agent } : {}),
      }));
    }
    if (turns.length >= th.reworkRounds + 1) {
      const beyond = later.slice(th.reworkRounds - 1);
      const tok = sum(beyond.map((d) => d.childTokens ?? estimateTokens(d.promptChars + d.result.length)));
      out.push(advice('cap-rounds', `${f.id}:cap`, {
        title: `Stop after ${th.reworkRounds} rounds with ${callee} and report what is still wrong`,
        why: `Rounds beyond the ${th.reworkRounds}rd cost ~${fmtK(tok)} tokens and did not converge.`,
        sessionIds: [s.id], evidence: evidence.slice(th.reworkRounds - 1), saving: { tokens: scale(tok, 0.3, 1) }, confidence: beyond.every((d) => d.childTokens !== undefined) ? 'estimated' : 'hypothesis',
        claims: beyond.map((d) => (d.childId ? `s:${d.childId}` : `t:${s.id}:${d.turnIndex}`)),
        caveats: ['A cap trades tokens for the risk of stopping with an unfinished result.'],
        verify: `No request with more than ${th.reworkRounds} rounds of ${callee}.`,
      }));
    }
  }

  // ---- parallelize ----
  for (const f of findings.filter((x) => x.rule === 'sequential-independent-delegations')) {
    const ms = f.impact?.ms ?? 0;
    if (ms <= 0) continue;
    out.push(advice('parallelize', f.id, {
      title: 'Start independent delegations together',
      why: `${(f.related ?? []).length} delegations ran one after the other although the later ones use nothing from the earlier ones.`,
      sessionIds: [f.sessionId], evidence: (f.related ?? []).map((t) => ({ sessionId: f.sessionId, turn: t, note: 'delegation in its own turn' })),
      saving: { ms: scale(ms, 0.5, 1) }, confidence: 'hypothesis', claims: (f.related ?? []).map((t) => `p:${f.sessionId}:${t}`),
      caveats: ['The analyser only sees that the prompts do not quote earlier results; check that the work is really independent.', 'Parallel runs need the same number of tokens, only less waiting; they may hit rate limits sooner.'],
      verify: 'The delegations share one turn; compare the duration of the request before / after.',
      ...(f.agent ? { agent: f.agent } : {}),
    }));
  }

  // ---- share-payload ----
  for (const f of findings.filter((x) => x.rule === 'duplicate-payload')) {
    const tok = f.impact?.tokens ?? 0;
    if (tok <= 0) continue;
    out.push(advice('share-payload', f.id, {
      title: 'Pass big shared text by file or reference, not inside every prompt',
      why: `The same large text was sent to several subagents (~${fmtK(tok)} tokens repeated).`,
      sessionIds: [f.sessionId], evidence: [{ sessionId: f.sessionId, ...(f.turnIndex !== undefined ? { turn: f.turnIndex } : {}), note: f.title }],
      saving: { tokens: scale(tok, 0.5, 1) }, confidence: 'estimated', claims: [`d:${f.sessionId}:${f.turnIndex ?? '-'}`],
      caveats: ['The subagents must be able to read the file; a reference they do not follow is worse than a long prompt.'],
      verify: 'The delegation prompts no longer contain the repeated block.',
      ...(f.agent ? { agent: f.agent } : {}),
    }));
  }

  // ---- shrink-context: per agent, the fixed context carried by every turn ----
  const covered = new Set(out.flatMap((a) => a.claims)); // start-up context already counted by a higher-priority suggestion
  const byAgent = new Map<string, Session[]>();
  for (const s of sessions) if (s.agent && !covered.has(`ctx:${s.id}`)) byAgent.set(s.agent, [...(byAgent.get(s.agent) ?? []), s]);
  for (const [agent, list] of byAgent) {
    let carried = 0;
    let baselines: number[] = [];
    const used: Session[] = [];
    for (const s of list) {
      const base = startContext(s);
      const turns = s.turns.filter((t) => t.role === 'assistant' && t.tokens).length;
      if (base === undefined || base < th.baselineContextTokens / 2 || turns < 2) continue;
      carried += base * turns;
      baselines = [...baselines, base];
      used.push(s);
    }
    if (carried < 100_000 || used.length === 0) continue;
    const avg = Math.round(sum(baselines) / baselines.length);
    out.push(advice('shrink-context', `shrink:${agent}`, {
      title: `Shrink the fixed context of ${shortAgent(agent)} (~${fmtK(avg)} tokens before any work)`,
      why: `Every turn of ${shortAgent(agent)} re-reads its instructions, skills and tool descriptions: ~${fmtK(carried)} tokens over ${used.length} session(s).`,
      agent, sessionIds: used.map((s) => s.id),
      evidence: used.slice(0, 5).map((s) => ({ sessionId: s.id, note: `starts with ${fmtK(startContext(s) ?? 0)} tokens, ${s.turns.filter((t) => t.role === 'assistant').length} turns` })),
      saving: { tokens: scale(carried, 0.1, 0.3) }, confidence: 'estimated', claims: used.map((s) => `ctx:${s.id}`),
      caveats: ['Assumes 10-30% of the start-up context can go (skills loaded on demand, shorter instructions); the real share depends on the agent.', CACHE_NOTE, 'Removing instructions can change behaviour: re-run the agent’s evals.'],
      verify: 'The first model call of the agent carries fewer tokens; its evals still pass.',
    }));
  }

  // ---- trim-output: big tool output that stays in the context of every later turn ----
  for (const f of findings.filter((x) => x.rule === 'large-tool-output' && x.callId)) {
    const s = byId.get(f.sessionId);
    const call = s?.turns.flatMap((t) => t.toolCalls).find((c) => c.id === f.callId);
    if (!s || !call || f.turnIndex === undefined) continue;
    const later = s.turns.filter((t) => t.role === 'assistant' && t.index > f.turnIndex!).length;
    const tok = estimateTokens(call.outputChars);
    if (later < 1) continue;
    out.push(advice('trim-output', f.id, {
      title: `Limit the output of ${call.tool}${s.agent ? ` in ${shortAgent(s.agent)}` : ''} (${fmtK(call.outputChars)} characters)`,
      why: `The output (~${fmtK(tok)} tokens) is carried by the ${later} turn(s) after it.`,
      sessionIds: [s.id], evidence: [{ sessionId: s.id, turn: f.turnIndex, note: f.title }],
      saving: { tokens: scale(tok * later, 0.3, 0.8) }, confidence: 'estimated', claims: [`o:${s.id}:${f.turnIndex}`],
      caveats: ['Filter at the source (grep, head, a narrower query) instead of dropping information the agent needs.', CACHE_NOTE],
      verify: 'The same call returns far fewer characters.',
      ...(f.agent ? { agent: f.agent } : {}),
    }));
  }

  // ---- reduce-reasoning ----
  for (const f of findings.filter((x) => x.rule === 'reasoning-heavy')) {
    const s = byId.get(f.sessionId);
    if (!s) continue;
    const r = s.totals.tokens.reasoning;
    if (r <= 0) continue;
    out.push(advice('reduce-reasoning', f.id, {
      title: `Reduce the reasoning of ${shortAgent(s.agent ?? 'the agent')}`,
      why: `${f.title.toLowerCase()} (${fmtK(r)} reasoning tokens in this session).`,
      sessionIds: [s.id], evidence: [{ sessionId: s.id, note: f.title }], saving: { tokens: scale(r, 0.2, 0.5) }, confidence: 'estimated', claims: [`r:${s.id}`],
      caveats: ['Lower reasoning effort or a simpler prompt can make hard steps worse; check the quality on this agent’s evals.'],
      verify: 'The share of reasoning in the output drops; evals still pass.',
      ...(s.agent ? { agent: s.agent } : {}),
    }));
  }

  // ---- cheaper-model (only with a price table) ----
  if (options.prices && Object.keys(options.prices).length > 1) out.push(...cheaperModel(sessions, options.prices));

  return finish(out);
}

function advice(kind: AdviceKind, id: string, a: Omit<Advice, 'id' | 'kind' | 'counted'>): Advice {
  return { id: `${kind}:${id}`, kind, counted: true, ...a };
}

/** Counts a suggestion unless a higher-priority one already claims the same turns / sessions; totals only the counted ones. */
function finish(items: Advice[]): AdviceSummary {
  const ordered = [...items].sort((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind]);
  const claimed = new Map<string, string>();
  for (const a of ordered) {
    const clash = a.claims.find((c) => claimed.has(c));
    if (clash) {
      a.counted = false;
      a.alternativeTo = claimed.get(clash)!;
    } else for (const c of a.claims) claimed.set(c, a.id);
  }
  const counted = ordered.filter((a) => a.counted);
  const add = (pick: (a: Advice) => Range | undefined): Range => ({ min: sum(counted.map((a) => pick(a)?.min ?? 0)), max: sum(counted.map((a) => pick(a)?.max ?? 0)) });
  const cost = counted.some((a) => a.saving.costUsd) ? add((a) => a.saving.costUsd) : undefined;
  const items2 = ordered.sort((a, b) => Number(b.counted) - Number(a.counted) || (b.saving.tokens?.max ?? 0) - (a.saving.tokens?.max ?? 0) || (b.saving.ms?.max ?? 0) - (a.saving.ms?.max ?? 0));
  return { items: items2, total: { tokens: add((a) => a.saving.tokens), ms: add((a) => a.saving.ms), ...(cost ? { costUsd: cost } : {}) } };
}

function cheaperModel(sessions: Session[], prices: PriceTable): Advice[] {
  const cost = (model: string, t: Session['totals']['tokens']): number => {
    const p = prices[model]!;
    return (t.input * p.input + t.output * p.output + (t.cacheRead + t.cacheWrite) * (p.cacheRead ?? p.input)) / 1e6;
  };
  const out: Advice[] = [];
  const byAgent = new Map<string, Session[]>();
  for (const s of sessions) if (s.agent && s.model && prices[s.model] && s.turns.length <= 8 && s.totals.toolCalls <= 3) byAgent.set(s.agent, [...(byAgent.get(s.agent) ?? []), s]);
  for (const [agent, list] of byAgent) {
    const model = list[0]!.model!;
    const current = sum(list.map((s) => cost(model, s.totals.tokens)));
    const alternatives = Object.keys(prices).filter((m) => m !== model).map((m) => ({ m, c: sum(list.map((s) => cost(m, s.totals.tokens))) })).sort((a, b) => a.c - b.c);
    const cheapest = alternatives[0];
    if (!cheapest || cheapest.c >= current * 0.8 || list.length < 2) continue;
    out.push(advice('cheaper-model', `model:${agent}`, {
      title: `Try ${cheapest.m} for ${shortAgent(agent)}`,
      why: `${shortAgent(agent)} does small jobs (${list.length} sessions, at most 8 turns and 3 tool calls each) on ${model}.`,
      agent, sessionIds: list.map((s) => s.id), evidence: list.slice(0, 5).map((s) => ({ sessionId: s.id, note: `${s.turns.length} turns, ${s.totals.toolCalls} tool calls` })),
      saving: { costUsd: { min: Math.round((current - cheapest.c) * 0.5 * 1e4) / 1e4, max: Math.round((current - cheapest.c) * 1e4) / 1e4 } },
      confidence: 'hypothesis', claims: list.map((s) => `m:${s.id}`),
      caveats: ['The quality of the result on the cheaper model is NOT measured: run this agent’s evals with it before switching.', 'Prices come from your price table.'],
      verify: 'The agent’s evals pass on the cheaper model; cost per session drops.',
    }));
  }
  return out;
}

/** Plain-text rendering, e.g. for the CLI and the markdown export. */
export function formatAdvice(summary: AdviceSummary, md = false): string {
  if (summary.items.length === 0) return 'No savings or speed suggestions: nothing in the analysed sessions pointed to a clear waste.\n';
  const L: string[] = [];
  const r = (x: Range | undefined, unit: string, f: (n: number) => string): string => (x && x.max > 0 ? `${f(x.min)}–${f(x.max)} ${unit}` : '');
  const t = summary.total;
  L.push(md ? '## Savings and speed' : 'SAVINGS AND SPEED');
  L.push('', `Counted together (no turn counted twice): ${[r(t.tokens, 'tokens', fmtK), r(t.ms, 'less waiting', fmtS), t.costUsd ? r(t.costUsd, 'USD', (n) => n.toFixed(4)) : ''].filter(Boolean).join(', ') || 'nothing measurable'}.`, '');
  summary.items.forEach((a, i) => {
    const gain = [r(a.saving.tokens, 'tokens', fmtK), r(a.saving.ms, 'faster', fmtS), a.saving.costUsd ? r(a.saving.costUsd, 'USD', (n) => n.toFixed(4)) : ''].filter(Boolean).join(', ');
    L.push(`${md ? `### ${i + 1}. ` : `${i + 1}. `}${a.title}${a.counted ? '' : ' (alternative)'}`);
    L.push(`${md ? '- ' : '   '}${a.why}`);
    L.push(`${md ? '- ' : '   '}Gain: ${gain || 'not measurable'} — ${a.confidence}${a.counted ? '' : `; overlaps with ${a.alternativeTo}`}`);
    for (const c of a.caveats) L.push(`${md ? '- ' : '   '}Caution: ${c}`);
    L.push(`${md ? '- ' : '   '}Check: ${a.verify}`, '');
  });
  return `${L.join('\n')}\n`;
}
