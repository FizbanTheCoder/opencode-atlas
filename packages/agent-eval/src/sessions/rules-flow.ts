import type { Finding } from './findings.js';
import type { Turn } from './model.js';
import { delegationsOf, shortAgent, turnGaps, type Delegation } from './delegations.js';
import { flatCalls, mk, preview, uniq, type RuleContext } from './rule-kit.js';
import { estimateTokens } from './util.js';

/**
 * Flow rules (S26): how the work moved between agents and through time — rounds of rework, pauses, delegations that could have run
 * together, a last change nobody validated. They read the delegation ledger; none of them needs the project graph.
 */

const turnOf = (ctx: RuleContext, index: number): Turn | undefined => ctx.session.turns.find((t) => t.index === index);
const sec = (ms: number): string => `${Math.round(ms / 1000)} s`;
const fmtTime = (ms: number): string => (ms >= 120_000 ? `${Math.round(ms / 60_000)} min` : sec(ms));

/** Tokens a delegation cost: the imported subtree, else the size of what went in and came back. */
const costOf = (d: Delegation): { tokens: number; estimated: boolean } =>
  d.childTokens !== undefined ? { tokens: d.childTokens, estimated: false } : { tokens: estimateTokens(d.promptChars + d.result.length), estimated: true };

// ---------- subagent-rework ----------

export function ruleSubagentRework(ctx: RuleContext): Finding[] {
  const out: Finding[] = [];
  const groups = new Map<string, Delegation[]>();
  for (const d of delegationsOf(ctx.session, ctx.loaded, { wholeSession: !ctx.root })) {
    const key = `${d.window}|${shortAgent(d.callee)}`;
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  for (const list of groups.values()) {
    const turns = uniq(list.map((d) => d.turnIndex)); // calls of one turn run side by side: that is fan-out, not rounds
    if (turns.length < ctx.thresholds.reworkRounds) continue;
    const later = list.filter((d) => d.turnIndex !== turns[0]);
    const cost = later.map(costOf);
    const ms = later.reduce((n, d) => n + (d.durationMs ?? 0), 0);
    const first = list.find((d) => d.turnIndex === turns[1])!;
    out.push(mk(ctx, 'subagent-rework', turnOf(ctx, first.turnIndex), ctx.session.turns.flatMap((t) => t.toolCalls).find((c) => c.id === first.callId), {
      title: `${list[0]!.callee} called in ${turns.length} rounds`,
      detail: `${list[0]!.caller ?? 'The agent'} delegated to ${list[0]!.callee} in turns ${turns.join(', ')} for one request of the user; every round starts the subagent again (${later.length} call(s) after the first).`,
      evidence: preview(list.map((d) => preview(d.prompt, 80)).join(' | '), 400),
      related: turns,
      impact: { tokens: cost.reduce((n, c) => n + c.tokens, 0), ...(ms > 0 ? { ms } : {}), estimated: cost.some((c) => c.estimated) },
    }));
  }
  return out;
}

// ---------- delegation-without-session ----------

export function ruleDelegationWithoutSession(ctx: RuleContext): Finding[] {
  const ds = delegationsOf(ctx.session, ctx.loaded, { wholeSession: !ctx.root });
  const missing = new Map<string, Delegation | undefined>();
  for (const d of ds) if (d.childId && !d.childLoaded) missing.set(d.childId, d);
  for (const c of ctx.session.children) if (!ctx.loaded.has(c) && !missing.has(c)) missing.set(c, undefined);
  if (missing.size === 0) return [];
  const total = Math.max(ds.length, ctx.session.children.length);
  const share = missing.size / total;
  const ids = [...missing.keys()];
  const firstWithCall = [...missing.values()].find((d): d is Delegation => d !== undefined);
  const turn = firstWithCall ? turnOf(ctx, firstWithCall.turnIndex) : undefined;
  return [mk(ctx, 'delegation-without-session', turn, undefined, {
    severity: share > 0.3 ? 'warning' : 'info',
    title: `${missing.size} of ${total} subagent session(s) not imported`,
    detail: `This session delegated ${total} time(s) but ${missing.size} child session(s) are not in the store: ${ids.slice(0, 5).join(', ')}${ids.length > 5 ? ` and ${ids.length - 5} more` : ''}. Their tokens, time and problems are missing from the numbers.`,
    related: uniq([...missing.values()].filter((d): d is Delegation => d !== undefined).map((d) => d.turnIndex)),
  })];
}

// ---------- idle-gap ----------

export function ruleIdleGap(ctx: RuleContext): Finding[] {
  const out: Finding[] = [];
  for (const g of turnGaps(ctx.session)) {
    if (g.gapMs < ctx.thresholds.idleGapMs) continue;
    const turn = turnOf(ctx, g.turnIndex)!;
    if (g.role === 'user') {
      if (!ctx.root) continue; // the message of a parent agent to its subagent is not a human
      out.push(mk(ctx, 'idle-gap', turn, undefined, {
        severity: 'info',
        title: `Waited ${fmtTime(g.gapMs)} for the user`,
        detail: `The user answered ${fmtTime(g.gapMs)} after the previous turn ended (waiting for the human, not a stall).`,
      }));
      continue;
    }
    const prev = ctx.session.turns[ctx.session.turns.indexOf(turn) - 1];
    const ran = prev?.toolCalls.map((c) => c.subagent ?? c.tool).join(', ');
    out.push(mk(ctx, 'idle-gap', turn, undefined, {
      title: `Nothing happened for ${fmtTime(g.gapMs)}`,
      detail: `Turn ${turn.index} started ${fmtTime(g.gapMs)} after turn ${prev?.index ?? '?'} ended${ran ? `; that turn ran ${ran}` : ''}. A stall of a tool, the provider or an approval?`,
      impact: { ms: g.gapMs, estimated: false },
    }));
  }
  return out;
}

// ---------- sequential-independent-delegations ----------

/** Tokens of a result that identify it: long identifiers, paths, ids (something a dependent prompt would have to quote). */
function distinctive(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/[A-Za-z0-9_./:-]{8,}/g)) {
    const t = m[0];
    if (/[0-9_/.:-]/.test(t) || /[a-z][A-Z]/.test(t)) out.add(t);
    if (out.size >= 300) break;
  }
  return out;
}

function dependsOn(later: Delegation, earlier: Delegation): boolean {
  if (earlier.childId && later.prompt.includes(earlier.childId)) return true;
  if (earlier.result.length >= 60 && later.prompt.includes(earlier.result.slice(0, 60))) return true;
  let shared = 0;
  for (const t of distinctive(earlier.result)) if (later.prompt.includes(t) && ++shared >= 2) return true;
  return false;
}

const MIN_SEQUENTIAL_SAVING_MS = 5_000;

export function ruleSequentialDelegations(ctx: RuleContext): Finding[] {
  const out: Finding[] = [];
  // runs of consecutive assistant turns that only delegate (no words of their own): the caller waited for each before the next
  const turns = ctx.session.turns;
  let run: Turn[] = [];
  const flush = (): void => {
    if (run.length >= 2) {
      const ds = delegationsOf({ ...ctx.session, turns: run }, ctx.loaded, { wholeSession: true });
      // the first delegation plus every later one that uses nothing an earlier delegation (of another turn) returned
      const group = ds.filter((d, i) => i === 0 || !ds.slice(0, i).some((e) => e.turnIndex !== d.turnIndex && dependsOn(d, e)));
      const timed = group.filter((d) => d.durationMs !== undefined);
      const distinctTurns = uniq(group.map((d) => d.turnIndex));
      if (distinctTurns.length >= 2 && timed.length === group.length) {
        const total = timed.reduce((n, d) => n + d.durationMs!, 0);
        const saving = total - Math.max(...timed.map((d) => d.durationMs!));
        if (saving >= MIN_SEQUENTIAL_SAVING_MS) {
          const first = group[1]!;
          out.push(mk(ctx, 'sequential-independent-delegations', turnOf(ctx, first.turnIndex), undefined, {
            title: `${group.length} delegations that look independent ran one after the other`,
            detail: `${group.map((d) => `${d.callee} (turn ${d.turnIndex}, ${sec(d.durationMs!)})`).join(', ')} were issued in separate turns; none of the later prompts uses what an earlier one returned. In parallel they would take about ${sec(Math.max(...timed.map((d) => d.durationMs!)))} instead of ${sec(total)}.`,
            related: distinctTurns,
            impact: { ms: saving, estimated: true },
          }));
        }
      }
    }
    run = [];
  };
  for (const t of turns) {
    const delegatesOnly = t.role === 'assistant' && t.toolCalls.length > 0 && t.toolCalls.every((c) => c.tool === 'task') && t.text.trim().length < 20;
    if (delegatesOnly) run.push(t);
    else flush();
  }
  flush();
  return out;
}

// ---------- delegation-fanout ----------

export function ruleDelegationFanout(ctx: RuleContext): Finding[] {
  const out: Finding[] = [];
  const byWindow = new Map<number, Delegation[]>();
  for (const d of delegationsOf(ctx.session, ctx.loaded, { wholeSession: !ctx.root })) byWindow.set(d.window, [...(byWindow.get(d.window) ?? []), d]);
  for (const list of byWindow.values()) {
    if (list.length < ctx.thresholds.fanout) continue;
    const callees = [...new Set(list.map((d) => shortAgent(d.callee)))];
    out.push(mk(ctx, 'delegation-fanout', turnOf(ctx, list[0]!.turnIndex), undefined, {
      title: `${list.length} delegations for one request`,
      detail: `${list[0]!.caller ?? 'The agent'} made ${list.length} delegations (${callees.slice(0, 6).join(', ')}${callees.length > 6 ? ', …' : ''}) while handling a single request of the user.`,
      related: uniq(list.map((d) => d.turnIndex)),
    }));
  }
  return out;
}

// ---------- unvalidated-final-artifact ----------

export function ruleUnvalidatedFinalArtifact(ctx: RuleContext): Finding[] {
  const v = ctx.expect?.validateAfterWrite;
  if (!v) return [];
  const calls = flatCalls(ctx.session);
  let last = -1;
  for (const c of calls) if (v.isWriter(c.call)) last = c.seq;
  if (last < 0) return [];
  if (calls.some((c) => c.seq > last && v.isValidator(c.call))) return [];
  const w = calls[last]!;
  return [mk(ctx, 'unvalidated-final-artifact', w.turn, w.call, {
    title: 'The last change was not validated',
    detail: `The last write (${w.call.tool}, turn ${w.turn.index}) is not followed by any of the configured validators: ${v.validators.join(', ')}.`,
    evidence: preview(w.call.inputText, 160),
  })];
}

export const FLOW_RULES: Array<(ctx: RuleContext) => Finding[]> = [
  ruleSubagentRework,
  ruleDelegationWithoutSession,
  ruleIdleGap,
  ruleSequentialDelegations,
  ruleDelegationFanout,
  ruleUnvalidatedFinalArtifact,
];
