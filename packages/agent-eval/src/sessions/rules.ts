import { DEFAULT_THRESHOLDS, type Finding, type SessionThresholds } from './findings.js';
import type { ExpectLookup } from './expect.js';
import { EXTRA_RULES } from './rules-extra.js';
import { FLOW_RULES } from './rules-flow.js';
import { callTokens, flatCalls, mk, preview, uniq, type FlatCall, type RuleContext, type StructureLookup } from './rule-kit.js';
import { totalTokens, type Session, type ToolCall, type Turn } from './model.js';
import { detectCycle, stageBefore } from './stage.js';
import { estimateTokens, hash, median, stableStringify } from './util.js';

export { callTokens, flatCalls, looksLikeJson, mk, preview, uniq } from './rule-kit.js';
import { looksLikeJson } from './rule-kit.js';
export type { FlatCall, RuleContext, StructureLookup } from './rule-kit.js';

// ---------- communication ----------

export function ruleFinalReplyJson(ctx: RuleContext): Finding[] {
  if (!ctx.root) return [];
  const out: Finding[] = [];
  for (const turn of ctx.session.turns) {
    if (turn.role !== 'assistant' || !turn.text) continue;
    const answersUser = turn.toolCalls.length === 0 && (turn.finish === undefined || turn.finish === 'stop');
    if (!answersUser || !looksLikeJson(turn.text)) continue;
    out.push(mk(ctx, 'final-reply-json', turn, undefined, {
      title: 'Reply to the user is raw JSON',
      detail: `Turn ${turn.index} (${turn.agent ?? 'agent'}) answers the user with a JSON document (${turn.textChars} characters) instead of text for a human.`,
      evidence: preview(turn.text),
    }));
  }
  return out;
}

const CONFUSION_RE = /^(\?+|\.{2,}|co\??|co\?\?+|what\??|wtf\??|why\??|dlaczego\??|huh\??|hm+\??|i co\??|and\??|ok\?|nie rozumiem\.?|that'?s it\??|to wszystko\??)$/i;

export function ruleUserConfusion(ctx: RuleContext): Finding[] {
  if (!ctx.root) return [];
  const out: Finding[] = [];
  const { turns } = ctx.session;
  for (let i = 1; i < turns.length; i++) {
    const turn = turns[i]!;
    const prev = turns[i - 1]!;
    if (turn.role !== 'user' || prev.role !== 'assistant') continue;
    const text = turn.text.trim();
    if (text.length === 0 || text.length > ctx.thresholds.confusionMaxChars || !CONFUSION_RE.test(text)) continue;
    const machine = looksLikeJson(prev.text);
    out.push(mk(ctx, 'user-confusion', turn, undefined, {
      title: 'User had to ask “what?”',
      detail: `The user answered “${text}” right after turn ${prev.index}${machine ? ', which was a raw JSON reply' : ''} — that reply did not communicate.`,
      evidence: preview(prev.text),
      related: [prev.index],
      ...(machine ? { severity: 'error' as const } : {}),
    }));
  }
  return out;
}

export function ruleNoFinalAnswer(ctx: RuleContext): Finding[] {
  if (!ctx.root) return [];
  const last = ctx.session.turns.at(-1);
  if (!last || last.role !== 'assistant' || last.text.trim()) return [];
  return [mk(ctx, 'no-final-answer', last, undefined, { title: 'Session ends without a reply', detail: `The last turn (${last.index}) has no text for the user${last.toolCalls.length ? ` — it ended on ${last.toolCalls.length} tool call(s)` : ''}.` })];
}

// ---------- contract / reliability ----------

const WANTS_JSON = /\bJSON[ -]only\b|\bonly (?:a )?JSON\b|\breturn (?:exactly |strictly )?(?:a |the )?JSON\b|\brespond with (?:only )?JSON\b/i;

export function taskResult(output: string): string {
  const m = /<task_result>\s*([\s\S]*?)\s*<\/task_result>/.exec(output);
  return (m ? m[1]! : output).trim();
}

export function ruleSubagentContract(ctx: RuleContext): Finding[] {
  const out: Finding[] = [];
  for (const { turn, call } of flatCalls(ctx.session)) {
    if (call.tool !== 'task' || call.status === 'pending') continue;
    const prompt = typeof call.input['prompt'] === 'string' ? call.input['prompt'] : '';
    if (!WANTS_JSON.test(prompt)) continue;
    if (/<task id="[^"]*" state="(?!completed)/.test(call.outputText)) continue; // reported by task-not-completed
    const result = taskResult(call.outputText);
    let problem: string | undefined;
    if (!result) problem = 'the result is empty';
    else if (call.outputChars > call.outputText.length) problem = undefined; // output was cut by the storage cap: cannot judge
    else if (/^```/.test(result)) problem = 'the JSON is wrapped in a code fence';
    else if (!result.startsWith('{') && !result.startsWith('[')) problem = 'the result starts with prose instead of JSON';
    else {
      try {
        JSON.parse(result);
      } catch {
        problem = /[}\]]\s*\S/.test(result.slice(-200).replace(/[}\]]\s*$/, '')) ? 'the result is not valid JSON' : 'the result is not valid JSON (trailing text or truncation)';
      }
    }
    if (!problem) continue;
    out.push(mk(ctx, 'subagent-contract-violation', turn, call, {
      title: 'Subagent broke its output contract',
      detail: `The delegation to ${call.subagent ?? 'a subagent'} asks for JSON only, but ${problem}.`,
      evidence: preview(result || '(empty)'),
    }));
  }
  return out;
}

export function ruleTaskNotCompleted(ctx: RuleContext): Finding[] {
  const out: Finding[] = [];
  for (const { turn, call } of flatCalls(ctx.session)) {
    if (call.tool !== 'task') continue;
    const state = /<task id="[^"]*" state="([^"]+)"/.exec(call.outputText)?.[1];
    if (call.status === 'error' || (state !== undefined && state !== 'completed')) {
      out.push(mk(ctx, 'task-not-completed', turn, call, { title: 'Delegation did not complete', detail: `The task to ${call.subagent ?? 'a subagent'} ended as “${state ?? call.status}”.`, evidence: preview(call.outputText) }));
    }
  }
  return out;
}

const ERROR_PATTERN = /(?:^|\n)\s*(?:error|fatal|exception)\b[: ]|Traceback \(most recent call last\)|\bENOENT\b|\bEACCES\b|\bEPERM\b|command not found|is not recognized as|exit code:? [1-9]|exited with (?:code )?[1-9]|npm ERR!|\bFAILED\b|Unhandled(?:Promise)?Rejection|No such file or directory|File not found/i;

function scriptOf(call: ToolCall): string | undefined {
  if (call.tool !== 'bash') return undefined;
  const cmd = typeof call.input['command'] === 'string' ? call.input['command'] : '';
  return /([\w./\\-]+\.(?:m?js|cjs|ts|py|sh|ps1|bat))/.exec(cmd)?.[1] ?? /^\s*(gauge|npm|pnpm|npx|node|python3?|dotnet|mvn|gradle)\b/.exec(cmd)?.[1];
}

export function ruleToolError(ctx: RuleContext): Finding[] {
  const out: Finding[] = [];
  for (const { turn, call } of flatCalls(ctx.session)) {
    if (call.tool === 'task') continue;
    const patternHit = ERROR_PATTERN.test(call.outputText.slice(0, 4000));
    if (call.status !== 'error' && !patternHit) continue;
    const script = scriptOf(call);
    const strong = call.status === 'error' || call.tool === 'bash';
    out.push(mk(ctx, 'tool-error', turn, call, {
      severity: strong ? 'warning' : 'info',
      title: script ? `Script failed: ${script}` : `Tool failed: ${call.tool}`,
      detail: `${call.tool}${script ? ` (${script})` : ''} ${call.status === 'error' ? 'reported an error' : 'printed an error pattern'}.`,
      evidence: preview(call.outputText || call.inputText),
    }));
  }
  return out;
}

// ---------- loops ----------

const callKey = (c: ToolCall): string => (c.tool === 'task' ? `task:${c.subagent ?? ''}:${hash(String(c.input['prompt'] ?? c.inputText))}` : `${c.tool}:${hash(stableStringify(c.input))}`);

export function ruleRepeatedCall(ctx: RuleContext): Finding[] {
  const groups = new Map<string, FlatCall[]>();
  for (const f of flatCalls(ctx.session)) (groups.get(callKey(f.call)) ?? groups.set(callKey(f.call), []).get(callKey(f.call))!).push(f);
  const out: Finding[] = [];
  for (const calls of groups.values()) {
    const first = calls[0]!;
    const isTask = first.call.tool === 'task';
    if (calls.length < (isTask ? ctx.thresholds.repeatedTask : ctx.thresholds.repeatedCall)) continue;
    const repeats = calls.slice(1);
    const tokens = repeats.reduce((n, f) => n + callTokens(ctx, f.call), 0);
    const ms = repeats.reduce((n, f) => n + (f.call.durationMs ?? 0), 0);
    out.push(mk(ctx, 'repeated-tool-call', repeats[0]!.turn, repeats[0]!.call, {
      title: `${isTask ? `Delegation to ${first.call.subagent}` : first.call.tool} repeated ${calls.length}×`,
      detail: `Identical ${isTask ? 'delegation (same subagent and prompt)' : 'call'} made ${calls.length} times, in turns ${calls.map((c) => c.turn.index).join(', ')}.`,
      evidence: preview(first.call.inputText),
      impact: { tokens, ...(ms ? { ms } : {}), estimated: true },
      related: uniq(calls.map((c) => c.turn.index)),
    }));
  }
  return out;
}

export function rulePingPong(ctx: RuleContext): Finding[] {
  const subs = flatCalls(ctx.session).filter((f) => f.call.tool === 'task' && f.call.subagent);
  const out: Finding[] = [];
  const seen = new Set<string>();
  for (let i = 0; i + 3 < subs.length; i++) {
    const [a, b] = [subs[i]!.call.subagent!, subs[i + 1]!.call.subagent!];
    if (a === b) continue;
    let end = i + 2;
    while (end < subs.length && subs[end]!.call.subagent === (end % 2 === i % 2 ? a : b)) end++;
    const cycles = Math.floor((end - i) / 2);
    const key = [a, b].sort().join('|');
    if (cycles >= ctx.thresholds.pingPongCycles && !seen.has(key)) {
      seen.add(key);
      const span = subs.slice(i, end);
      out.push(mk(ctx, 'ping-pong', span[0]!.turn, span[0]!.call, {
        title: `${a} ⇄ ${b} (${cycles} rounds)`,
        detail: `Delegations alternate ${a}, ${b}, ${a}, ${b} … for ${end - i} consecutive calls (turns ${span.map((s) => s.turn.index).join(', ')}).`,
        impact: { tokens: span.slice(2).reduce((n, s) => n + callTokens(ctx, s.call), 0), estimated: true },
        related: uniq(span.map((s) => s.turn.index)),
      }));
    }
    i = Math.max(i, end - 2);
  }
  return out;
}

export function ruleRetryWithoutChange(ctx: RuleContext): Finding[] {
  const calls = flatCalls(ctx.session);
  const out: Finding[] = [];
  const failed = (c: ToolCall): boolean => c.status === 'error' || (c.tool !== 'task' && ERROR_PATTERN.test(c.outputText.slice(0, 4000)));
  for (let i = 1; i < calls.length; i++) {
    const [prev, cur] = [calls[i - 1]!, calls[i]!];
    if (callKey(prev.call) !== callKey(cur.call) || !failed(prev.call)) continue;
    out.push(mk(ctx, 'retry-without-change', cur.turn, cur.call, {
      title: `${cur.call.tool} retried unchanged after a failure`,
      detail: `The call in turn ${prev.turn.index} failed and was repeated with identical input in turn ${cur.turn.index}.`,
      evidence: preview(cur.call.outputText || cur.call.inputText),
      impact: { tokens: callTokens(ctx, cur.call), ...(cur.call.durationMs ? { ms: cur.call.durationMs } : {}), estimated: true },
      related: uniq([prev.turn.index, cur.turn.index]),
    }));
  }
  return out;
}

export function ruleCycleLimit(ctx: RuleContext): Finding[] {
  for (const turn of ctx.session.turns) {
    if (turn.role !== 'assistant') continue;
    const c = detectCycle(turn.text);
    if (c && c.m > 0 && c.n >= c.m) {
      return [mk(ctx, 'cycle-limit-reached', turn, undefined, { title: `Cycle ${c.n}/${c.m} reached`, detail: `The agent's cycle counter reached its limit (${c.n}/${c.m}) in turn ${turn.index}.`, evidence: preview(turn.text) })];
    }
  }
  return [];
}

// ---------- tokens ----------

const WINDOW = 256;
const STRIDE = 64;

export function ruleDuplicatePayload(ctx: RuleContext): Finding[] {
  const prompts = flatCalls(ctx.session)
    .filter((f) => f.call.tool === 'task' && typeof f.call.input['prompt'] === 'string')
    .map((f) => ({ f, text: String(f.call.input['prompt']).replace(/\s+/g, ' ') }));
  if (prompts.length < 2) return [];
  const owners = new Map<string, Set<number>>();
  prompts.forEach((p, idx) => {
    for (let o = 0; o + WINDOW <= p.text.length; o += STRIDE) {
      const h = hash(p.text.slice(o, o + WINDOW));
      (owners.get(h) ?? owners.set(h, new Set()).get(h)!).add(idx);
    }
  });
  const covered = prompts.map((p) => {
    let windows = 0;
    for (let o = 0; o + WINDOW <= p.text.length; o += STRIDE) if ((owners.get(hash(p.text.slice(o, o + WINDOW)))?.size ?? 0) > 1) windows++;
    return windows === 0 ? 0 : Math.min(p.text.length, windows * STRIDE + (WINDOW - STRIDE));
  });
  const wasted = covered.reduce((n, c) => n + c, 0) - Math.max(0, ...covered);
  if (wasted < ctx.thresholds.duplicateChars) return [];
  const sharing = covered.map((c, i) => (c > 0 ? i : -1)).filter((i) => i >= 0);
  const sample = (() => {
    const p = prompts[sharing[0]!]!;
    for (let o = 0; o + WINDOW <= p.text.length; o += STRIDE) if ((owners.get(hash(p.text.slice(o, o + WINDOW)))?.size ?? 0) > 1) return p.text.slice(o, o + 140);
    return '';
  })();
  const first = prompts[sharing[1] ?? sharing[0]!]!;
  return [mk(ctx, 'duplicate-payload', first.f.turn, first.f.call, {
    title: `~${Math.round(wasted / 1000)}k characters repeated across ${sharing.length} delegations`,
    detail: `${sharing.length} delegation prompts (turns ${sharing.map((i) => prompts[i]!.f.turn.index).join(', ')}) carry the same large block of text; every extra copy is paid for as input.`,
    evidence: preview(sample, 140),
    impact: { tokens: estimateTokens(wasted), estimated: true },
    related: uniq(sharing.map((i) => prompts[i]!.f.turn.index)),
  })];
}

export function ruleLargeOutputsAndPrompts(ctx: RuleContext): Finding[] {
  const out: Finding[] = [];
  for (const { turn, call } of flatCalls(ctx.session)) {
    if (call.tool !== 'task' && call.outputChars >= ctx.thresholds.largeToolOutputChars) {
      out.push(mk(ctx, 'large-tool-output', turn, call, { title: `${call.tool} returned ${Math.round(call.outputChars / 1000)}k characters`, detail: `The output (~${estimateTokens(call.outputChars)} tokens) stays in the context for every later step.`, impact: { tokens: estimateTokens(call.outputChars), estimated: true } }));
    }
    const promptChars = typeof call.input['prompt'] === 'string' ? call.input['prompt'].length : 0;
    if (call.tool === 'task' && promptChars >= ctx.thresholds.largePromptChars) {
      out.push(mk(ctx, 'large-prompt', turn, call, { title: `Delegation prompt of ${Math.round(promptChars / 1000)}k characters`, detail: `The prompt to ${call.subagent ?? 'a subagent'} is ~${estimateTokens(promptChars)} tokens.`, impact: { tokens: estimateTokens(promptChars), estimated: true } }));
    }
  }
  return out;
}

export function ruleContextBloat(ctx: RuleContext): Finding[] {
  if (ctx.session.totals.tokensEstimated) return [];
  const out: Finding[] = [];
  for (const turn of ctx.session.turns) {
    if (turn.role !== 'assistant' || !turn.tokens) continue;
    const context = turn.tokens.input + turn.tokens.cacheRead + turn.tokens.cacheWrite;
    if (context >= ctx.thresholds.contextBloatTokens) {
      out.push(mk(ctx, 'context-bloat', turn, undefined, { title: `${Math.round(context / 1000)}k tokens of context in one turn`, detail: `Turn ${turn.index} ran with ${context} tokens of prompt context (${turn.tokens.cacheRead} from cache).`, impact: { tokens: context, estimated: false } }));
    }
  }
  return out;
}

export function ruleLowCacheHit(ctx: RuleContext): Finding[] {
  if (ctx.session.totals.tokensEstimated) return [];
  const t = ctx.session.totals.tokens;
  const prompt = t.input + t.cacheRead;
  if (prompt < ctx.thresholds.lowCacheMinTokens || t.cacheRead / prompt >= ctx.thresholds.lowCacheRatio) return [];
  return [mk(ctx, 'low-cache-hit', undefined, undefined, { title: `Cache hit ${Math.round((t.cacheRead / prompt) * 100)}%`, detail: `${prompt} prompt tokens, only ${t.cacheRead} read from cache.` })];
}

export function ruleReasoningHeavy(ctx: RuleContext): Finding[] {
  if (ctx.session.totals.tokensEstimated) return [];
  const t = ctx.session.totals.tokens;
  const produced = t.output + t.reasoning;
  if (t.reasoning < ctx.thresholds.reasoningMinTokens || t.reasoning / produced < ctx.thresholds.reasoningShare) return [];
  return [mk(ctx, 'reasoning-heavy', undefined, undefined, { title: `Reasoning is ${Math.round((t.reasoning / produced) * 100)}% of the output`, detail: `${t.reasoning} reasoning vs ${t.output} output tokens.`, impact: { tokens: t.reasoning, estimated: false } })];
}

// ---------- latency ----------

export function ruleSlowTurn(ctx: RuleContext): Finding[] {
  const turns = ctx.session.turns.filter((t) => t.role === 'assistant' && t.durationMs !== undefined);
  if (turns.length < 3) return [];
  const med = median(turns.map((t) => t.durationMs!));
  const out: Finding[] = [];
  for (const t of turns) {
    const d = t.durationMs!;
    if (d < ctx.thresholds.slowTurnMs || d < med * ctx.thresholds.slowTurnFactor) continue;
    const subs = t.toolCalls.map((c) => c.subagent ?? c.tool).join(', ');
    out.push(mk(ctx, 'slow-turn', t, undefined, {
      severity: d >= ctx.thresholds.slowTurnMs * 2 ? 'warning' : 'info',
      title: `Turn took ${(d / 1000).toFixed(0)} s (median ${(med / 1000).toFixed(0)} s)`,
      detail: `Turn ${t.index} (${t.agent ?? 'agent'}) is ${(d / med).toFixed(1)}× the median${subs ? `; it ran ${subs}` : ''}.`,
      impact: { ms: d - med, estimated: false },
    }));
  }
  return out;
}

// ---------- structure ----------

export function ruleStructure(ctx: RuleContext): Finding[] {
  const s = ctx.structure;
  if (!s) return [];
  const out: Finding[] = [];
  for (const { turn, call } of flatCalls(ctx.session)) {
    const callee = call.subagent;
    if (call.tool !== 'task' || !callee) continue;
    if (!s.hasAgent(callee)) {
      out.push(mk(ctx, 'unknown-subagent', turn, call, { title: `Unknown agent “${callee}”`, detail: `The delegation targets “${callee}”, which is not an agent of the project graph.` }));
      continue;
    }
    const caller = turn.agent;
    if (caller && s.hasAgent(caller) && !s.declaresDelegation(caller, callee)) {
      out.push(mk(ctx, 'undeclared-delegation', turn, call, { title: `${caller} → ${callee} is not declared`, detail: `${caller} delegated to ${callee}, but the graph has no delegates-to edge between them.` }));
    }
  }
  return out;
}

export const SESSION_RULES: Array<(ctx: RuleContext) => Finding[]> = [
  ...EXTRA_RULES,
  ...FLOW_RULES,
  ruleFinalReplyJson,
  ruleUserConfusion,
  ruleNoFinalAnswer,
  ruleSubagentContract,
  ruleTaskNotCompleted,
  ruleToolError,
  ruleRepeatedCall,
  rulePingPong,
  ruleRetryWithoutChange,
  ruleCycleLimit,
  ruleDuplicatePayload,
  ruleLargeOutputsAndPrompts,
  ruleContextBloat,
  ruleLowCacheHit,
  ruleReasoningHeavy,
  ruleSlowTurn,
  ruleStructure,
];

export function runRules(session: Session, loaded: ReadonlyMap<string, Session>, structure: StructureLookup | undefined, thresholds: SessionThresholds = DEFAULT_THRESHOLDS, root = true, expect?: ExpectLookup): Finding[] {
  const ctx: RuleContext = { session, loaded, thresholds, root, ...(structure ? { structure } : {}), ...(expect ? { expect } : {}) };
  const sev = { error: 0, warning: 1, info: 2 } as const;
  return SESSION_RULES.flatMap((r) => r(ctx)).sort((a, b) => sev[a.severity] - sev[b.severity] || (a.turnIndex ?? 1e9) - (b.turnIndex ?? 1e9));
}
