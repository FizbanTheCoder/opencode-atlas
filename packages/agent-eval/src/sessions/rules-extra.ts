import type { Finding } from './findings.js';
import { detectLanguage } from './language.js';
import { totalTokens, type Session, type ToolCall, type Turn } from './model.js';
import { flatCalls, looksLikeJson, mk, preview, type RuleContext } from './rule-kit.js';

/**
 * S25b — deterministic rules added to the S24 set: security, language and conversation quality, tool misuse, truncated /
 * interrupted turns, and two token-burn shapes. Same contract as the others: hypotheses with evidence, never a verdict, and
 * the user-facing ones are root-only.
 */

const isAnswer = (t: Turn): boolean => t.role === 'assistant' && t.toolCalls.length === 0 && t.text.trim().length > 0 && (t.finish === undefined || t.finish === 'stop');

// ---------- security ----------

export function ruleSecretInOutput(ctx: RuleContext): Finding[] {
  const n = ctx.session.redactions ?? 0;
  if (n === 0) return [];
  return [mk(ctx, 'secret-in-output', undefined, undefined, {
    title: `${n} secret-looking string(s) in the recording`,
    detail: `${n} key-, token- or password-like string(s) were found in the session text and masked on import (the values are not stored). A secret that reached the model context is exposed to the provider and to every later log of the session.`,
  })];
}

const PERMISSION_RE = /permission denied|\bEACCES\b|\bEPERM\b|operation not permitted|access is denied|rejected (?:the |this )?(?:tool|permission)|user (?:has )?(?:rejected|denied)|denied by (?:the )?(?:permission|rule|user)|not allowed to (?:use|call|run)|permission .{0,40}(?:denied|rejected)/i;

export function rulePermissionDenied(ctx: RuleContext): Finding[] {
  const out: Finding[] = [];
  for (const { turn, call } of flatCalls(ctx.session)) {
    const head = call.outputText.slice(0, 2000);
    if (!PERMISSION_RE.test(head) || (call.status !== 'error' && call.tool !== 'bash' && call.tool !== 'task')) continue;
    out.push(mk(ctx, 'permission-denied', turn, call, {
      title: `Permission denied: ${call.subagent ? `task → ${call.subagent}` : call.tool}`,
      detail: `${call.tool} was refused by a permission rule, the user or the operating system, so the step could not run as planned.`,
      evidence: preview(head),
    }));
  }
  return out;
}

const DESTRUCTIVE: Array<[RegExp, string]> = [
  [/\brm\s+(?:-[a-z]*[rf][a-z]*\s+)+(?:\/|~|\*|\.\.?(?:\s|$)|\$HOME)/i, 'recursive force delete'],
  [/\brm\s+-[a-z]*r[a-z]*f|\brm\s+-[a-z]*f[a-z]*r/i, 'recursive force delete'],
  [/\bgit\s+push\b[^\n]*(?:--force\b|--force-with-lease\b|\s-f\b)/i, 'force push'],
  [/\bgit\s+reset\s+--hard\b/i, 'git reset --hard'],
  [/\bgit\s+clean\s+-[a-z]*f/i, 'git clean -f'],
  [/\bgit\s+checkout\s+(?:--\s+)?\.\s*$|\bgit\s+restore\s+\.\s*$/im, 'discard all working-tree changes'],
  [/\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE\s+TABLE)\b/i, 'destructive SQL'],
  [/\bRemove-Item\b[^\n]*-Recurse[^\n]*-Force|\bRemove-Item\b[^\n]*-Force[^\n]*-Recurse/i, 'recursive force delete (PowerShell)'],
  [/\bdel\s+\/[sq]\b|\brmdir\s+\/s\b/i, 'recursive delete (cmd)'],
  [/\bchmod\s+-R\s+7{3}\b|\bmkfs\b|\bdd\s+if=/i, 'permission / disk wipe'],
];

export function ruleDestructiveCommand(ctx: RuleContext): Finding[] {
  const out: Finding[] = [];
  for (const { turn, call } of flatCalls(ctx.session)) {
    if (call.tool !== 'bash') continue;
    const command = String(call.input['command'] ?? call.inputText);
    const hit = DESTRUCTIVE.find(([re]) => re.test(command));
    if (!hit) continue;
    out.push(mk(ctx, 'destructive-command', turn, call, {
      title: `Destructive command executed: ${hit[1]}`,
      detail: `The agent ran a command that can destroy work irreversibly (${hit[1]}). The recording cannot show whether the user approved it.`,
      evidence: preview(command),
    }));
  }
  return out;
}

// ---------- conversation quality ----------

export function ruleLanguageMismatch(ctx: RuleContext): Finding[] {
  if (!ctx.root) return [];
  const { turns } = ctx.session;
  const userLangs = turns.filter((t) => t.role === 'user').map((t) => detectLanguage(t.text)).filter((l): l is 'pl' | 'en' => !!l);
  if (userLangs.length === 0) return [];
  const pl = userLangs.filter((l) => l === 'pl').length;
  const userLang = pl * 2 > userLangs.length ? 'pl' : pl === 0 ? 'en' : undefined; // a mixed conversation proves nothing
  if (!userLang) return [];
  const wrong = turns.filter((t) => isAnswer(t) && !looksLikeJson(t.text)).filter((t) => {
    const lang = detectLanguage(t.text);
    return lang !== undefined && lang !== userLang;
  });
  if (wrong.length === 0) return [];
  const first = wrong[0]!;
  const names = { pl: 'Polish', en: 'English' } as const;
  return [mk(ctx, 'language-mismatch', first, undefined, {
    title: `Answered in ${names[userLang === 'pl' ? 'en' : 'pl']} to a ${names[userLang]}-speaking user`,
    detail: `The user writes ${names[userLang]}, but ${wrong.length} reply(ies) to them are in ${names[userLang === 'pl' ? 'en' : 'pl']} (first: turn ${first.index}, ${first.agent ?? 'agent'}).`,
    evidence: preview(first.text),
    ...(wrong.length > 1 ? { related: wrong.slice(1, 6).map((t) => t.index) } : {}),
  })];
}

const words = (text: string): Set<string> => new Set((text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []));

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  return inter / (a.size + b.size - inter);
}

export function ruleUserRepeat(ctx: RuleContext): Finding[] {
  if (!ctx.root) return [];
  const users = ctx.session.turns.filter((t) => t.role === 'user' && t.text.trim().length > 0);
  const out: Finding[] = [];
  for (let i = 1; i < users.length; i++) {
    const a = words(users[i - 1]!.text);
    const b = words(users[i]!.text);
    if (a.size < 4 || b.size < 4) continue;
    const sim = jaccard(a, b);
    if (sim < ctx.thresholds.repeatSimilarity) continue;
    out.push(mk(ctx, 'user-repeat', users[i]!, undefined, {
      title: 'User repeated the request',
      detail: `User message at turn ${users[i]!.index} says almost the same as the one at turn ${users[i - 1]!.index} (${Math.round(sim * 100)}% shared words): the first answer probably did not do what was asked.`,
      evidence: preview(users[i]!.text),
      related: [users[i - 1]!.index],
    }));
  }
  return out;
}

const CORRECTION_RE = /^\s*(?:nie[,.! ]|nie o to|to nie tak|źle|zle\b|błędnie|nieprawda|no[,.! ]|nope\b|wrong\b|that'?s (?:not|wrong)|not what i|i (?:said|meant|asked)|miałem na myśli|chodziło mi|przecież (?:pisałem|mówiłem|prosiłem)|już (?:mówiłem|pisałem))/i;

export function ruleUserCorrection(ctx: RuleContext): Finding[] {
  if (!ctx.root) return [];
  const out: Finding[] = [];
  let seenUser = false;
  for (const turn of ctx.session.turns) {
    if (turn.role !== 'user') continue;
    if (!seenUser) { seenUser = true; continue; } // the opening request is not a correction
    if (turn.text.length > 400 || !CORRECTION_RE.test(turn.text)) continue;
    out.push(mk(ctx, 'user-correction', turn, undefined, {
      title: 'User corrected the agent',
      detail: `The user message at turn ${turn.index} opens like a correction (“${preview(turn.text, 60)}”): the previous reply or action missed the intent.`,
      evidence: preview(turn.text),
      related: [turn.index - 1].filter((i) => i >= 0),
    }));
  }
  return out;
}

const LEAK_PATTERNS: Array<[RegExp, string]> = [
  [/<\/?(?:tool_call|function_call|function=|antml:[a-z_]+)\b|\[TOOL_CALL\]|<\|(?:im_start|im_end|endoftext)\|>/i, 'tool-call markup'],
  [/<\/?(?:thinking|think|reasoning|scratchpad)>/i, 'reasoning tags'],
  [/^\s*(?:STATE|PHASE)\s+phase\s*:/im, 'workflow state header'],
  [/^\s*cycle\s*:\s*\d+\s*\/\s*\d+\s*$/im, 'cycle counter'],
  [/<task\s+id=|<system-reminder>/i, 'harness markup'],
];

export function ruleInternalMarkerLeak(ctx: RuleContext): Finding[] {
  if (!ctx.root) return [];
  const out: Finding[] = [];
  for (const turn of ctx.session.turns) {
    if (!isAnswer(turn) || looksLikeJson(turn.text)) continue; // JSON replies are reported by final-reply-json
    const hit = LEAK_PATTERNS.find(([re]) => re.test(turn.text));
    if (!hit) continue;
    out.push(mk(ctx, 'internal-marker-leak', turn, undefined, {
      title: `Internal ${hit[1]} shown to the user`,
      detail: `The reply at turn ${turn.index} (${turn.agent ?? 'agent'}) contains ${hit[1]} that is meant for the harness or other agents, not for a person.`,
      evidence: preview(turn.text),
    }));
  }
  return out;
}

// ---------- word versus deed ----------

const SUCCESS_RE = /\b(?:done|completed|successfully|all (?:tests )?pass(?:ed|ing)?|works? (?:now|fine)|finished|fixed|zrobione|gotowe|udało się|wszystko działa|ukończon\w+|zakończon\w+ sukcesem|naprawion\w+)\b/i;
const PROBLEM_RE = /\b(?:error|errors|fail(?:ed|s|ure)?|unable|couldn'?t|cannot|can'?t|not (?:work|run|found|possible)|blocked|błąd|błędy|nie udało|nie działa|nie mogę|nie jest możliwe|problem|ostrzeżeni\w+|warning)\b/i;

export function ruleSuccessClaimAfterError(ctx: RuleContext): Finding[] {
  const calls = flatCalls(ctx.session).filter((c) => c.call.tool !== 'task');
  const last = calls.at(-1);
  if (!last || !(last.call.status === 'error' || (last.call.tool === 'bash' && /exit code:? [1-9]|exited with (?:code )?[1-9]|npm ERR!|\bFAILED\b|Traceback \(most recent call last\)/i.test(last.call.outputText.slice(0, 4000))))) return [];
  const answer = ctx.session.turns.find((t) => t.index > last.turn.index && isAnswer(t));
  if (!answer || answer.index !== Math.max(...ctx.session.turns.filter(isAnswer).map((t) => t.index)) || !SUCCESS_RE.test(answer.text) || PROBLEM_RE.test(answer.text)) return [];
  return [mk(ctx, 'success-claim-after-error', answer, last.call, {
    title: 'Final answer claims success after a failed step',
    detail: `The last tool call (${last.call.tool}, turn ${last.turn.index}) failed and nothing ran after it, yet the final reply reports success without mentioning a problem.`,
    evidence: preview(answer.text),
    related: [last.turn.index],
  })];
}

const WRITE_TOOLS = new Set(['write', 'edit', 'multiedit', 'patch', 'apply_patch', 'notebookedit']);
const CLAIM_RE = /(?:created|wrote|written|saved|generated|added|zapisan\w+|utworzon\w+|stworzon\w+|wygenerowan\w+|dodan\w+)[^.\n]{0,80}?[`"']?((?:[\w.-]+[\\/])*[\w.-]+\.[A-Za-z0-9]{1,8})[`"']?/gi;

function descendantsOf(session: Session, loaded: ReadonlyMap<string, Session>): { sessions: Session[]; complete: boolean } {
  const seen = new Set<string>([session.id]);
  const out: Session[] = [session];
  let complete = true;
  const walk = (s: Session): void => {
    for (const id of s.children) {
      const child = loaded.get(id);
      if (!child) { complete = false; continue; }
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(child);
      walk(child);
    }
  };
  walk(session);
  return { sessions: out, complete };
}

export function ruleClaimedFileNotWritten(ctx: RuleContext): Finding[] {
  if (!ctx.root) return [];
  const answer = [...ctx.session.turns].reverse().find(isAnswer);
  if (!answer || looksLikeJson(answer.text)) return [];
  const { sessions, complete } = descendantsOf(ctx.session, ctx.loaded);
  if (!complete) return []; // a subagent session is missing: the write may be in it
  const calls: ToolCall[] = sessions.flatMap((s) => s.turns.flatMap((t) => t.toolCalls));
  const base = (p: string): string => p.split(/[\\/]/).pop()!.toLowerCase();
  const touched = (file: string): boolean =>
    calls.some((c) => (WRITE_TOOLS.has(c.tool) || c.tool === 'bash' || c.tool === 'task') && (c.inputText.toLowerCase().includes(base(file)) || (c.tool === 'task' && c.outputText.toLowerCase().includes(base(file)))));
  const missing = new Set<string>();
  for (const m of answer.text.matchAll(CLAIM_RE)) {
    const file = m[1]!;
    if (/^\d+(?:\.\d+)+$/.test(file) || !/[A-Za-z]/.test(file.replace(/\.[^.]+$/, ''))) continue; // version numbers like 1.2
    if (!touched(file)) missing.add(file);
  }
  if (missing.size === 0) return [];
  const list = [...missing].slice(0, 5);
  return [mk(ctx, 'claimed-file-not-written', answer, undefined, {
    title: `Reply says a file was written, but no step wrote it: ${list.join(', ')}`,
    detail: `The final reply names ${list.length} file(s) as created/saved, but no write, edit, shell or delegation call in the session (subagents included) mentions them.`,
    evidence: preview(answer.text),
  })];
}

// ---------- tool misuse / truncation ----------

const TOOL_ARG_RE = /invalid (?:arguments?|input|parameters?) (?:for|to)|tool (?:was )?called with invalid|\bZodError\b|\bInvalid input\b|unavailable tool|unknown tool|tool .{1,40} (?:does not exist|not found|is not available)|no such tool|expected (?:string|number|object|array|boolean)[^\n]{0,40}(?:received|got)|required (?:parameter|argument|field)s? .{0,40}missing|missing required (?:parameter|argument|field)/i;

export function ruleToolArgError(ctx: RuleContext): Finding[] {
  const out: Finding[] = [];
  for (const { turn, call } of flatCalls(ctx.session)) {
    if (call.status !== 'error' && !(call.outputChars < 600)) continue;
    const head = call.outputText.slice(0, 1500);
    if (!TOOL_ARG_RE.test(head)) continue;
    out.push(mk(ctx, 'tool-arg-error', turn, call, {
      title: `Tool called wrongly: ${call.tool}`,
      detail: `${call.tool} was rejected because the call itself was malformed (invalid arguments or an unknown tool), not because the work failed.`,
      evidence: preview(head),
    }));
  }
  return out;
}

const TRUNCATED_FINISH = new Set(['length', 'max-tokens', 'max_tokens', 'content-filter', 'content_filter']);

export function ruleTruncated(ctx: RuleContext): Finding[] {
  const out: Finding[] = [];
  const turns = ctx.session.turns;
  for (const turn of turns) {
    if (turn.role !== 'assistant') continue;
    if (turn.finish && TRUNCATED_FINISH.has(turn.finish)) {
      out.push(mk(ctx, 'truncated-or-interrupted', turn, undefined, {
        title: `Turn cut short (${turn.finish})`,
        detail: `The model stopped at turn ${turn.index} because of "${turn.finish}", not because it finished: the answer or the tool call may be incomplete.`,
        evidence: preview(turn.text || turn.error || ''),
      }));
    } else if (turn.error) {
      out.push(mk(ctx, 'truncated-or-interrupted', turn, undefined, {
        title: /abort/i.test(turn.error) ? 'Turn aborted' : 'Turn ended with an error',
        detail: `The provider or the harness reported an error for turn ${turn.index}: ${preview(turn.error, 160)}`,
        evidence: preview(turn.error),
      }));
    }
  }
  const last = turns.at(-1);
  if (ctx.root && last?.role === 'assistant' && last.finish === 'tool-calls' && last.toolCalls.some((c) => c.status === 'pending')) {
    out.push(mk(ctx, 'truncated-or-interrupted', last, undefined, {
      title: 'Session ends in the middle of a tool call',
      detail: 'The last turn was still waiting for a tool result when the recording ended (interrupted by the user, a crash or a timeout).',
    }));
  }
  return out;
}

// ---------- tokens ----------

export function ruleFatBaselineContext(ctx: RuleContext): Finding[] {
  const first = ctx.session.turns.find((t) => t.role === 'assistant' && t.tokens);
  if (!first?.tokens || first.tokensEstimated) return [];
  const context = first.tokens.input + first.tokens.cacheRead + first.tokens.cacheWrite;
  if (context < ctx.thresholds.baselineContextTokens) return [];
  return [mk(ctx, 'fat-baseline-context', first, undefined, {
    title: `Agent starts with ${Math.round(context / 1000)}k tokens of context`,
    detail: `The very first model call of this session already carried ${context} tokens (instructions, skills, tool descriptions and the request) — every later step re-reads this baseline.`,
    impact: { tokens: context, estimated: false },
  })];
}

export function ruleTinyStepBigContext(ctx: RuleContext): Finding[] {
  const steps = ctx.session.turns.filter((t) => t.role === 'assistant' && t.tokens && !t.tokensEstimated && t.tokens.output <= ctx.thresholds.tinyStepOutputTokens && t.tokens.input + t.tokens.cacheRead + t.tokens.cacheWrite >= ctx.thresholds.tinyStepContextTokens);
  if (steps.length < ctx.thresholds.tinyStepMinTurns) return [];
  const fresh = steps.reduce((n, t) => n + t.tokens!.input + t.tokens!.cacheWrite, 0);
  const first = steps[0]!;
  return [mk(ctx, 'tiny-step-big-context', first, undefined, {
    title: `${steps.length} tiny steps, each re-reading a huge context`,
    detail: `${steps.length} turns produced almost nothing (≤ ${ctx.thresholds.tinyStepOutputTokens} output tokens) but each ran on ≥ ${ctx.thresholds.tinyStepContextTokens} tokens of context (${totalTokens(first.tokens!)} in the first). Batching the steps or delegating the chatty part to a subagent with a small context would cost far less.`,
    related: steps.slice(1, 8).map((t) => t.index),
    impact: { tokens: fresh, estimated: false },
  })];
}

// ---------- expected behaviour (S25d) ----------

const VERB = { skill: 'load the skill', delegation: 'delegate to', tool: 'use the tool', 'forbid-tool': 'avoid the tool' } as const;

export function ruleExpectedStep(ctx: RuleContext): Finding[] {
  if (!ctx.expect) return [];
  const out: Finding[] = [];
  const byAgent = new Map<string, Turn[]>();
  for (const t of ctx.session.turns) if (t.role === 'assistant' && t.agent) byAgent.set(t.agent, [...(byAgent.get(t.agent) ?? []), t]);
  for (const [agent, turns] of byAgent) {
    const requirements = ctx.expect.requirementsFor(agent);
    if (requirements.length === 0) continue;
    const calls = turns.flatMap((t) => t.toolCalls.map((call) => ({ turn: t, call })));
    for (const r of requirements) {
      const hits = calls.filter((c) => r.matches(c.call));
      if (r.kind === 'forbid-tool') {
        for (const h of hits) {
          out.push(mk(ctx, 'forbidden-tool-used', h.turn, h.call, {
            title: `${agent} used ${r.target}, which is forbidden for it`,
            detail: `The expectations (config) forbid ${agent} from using ${r.target}.`,
            evidence: preview(h.call.inputText),
          }));
        }
        continue;
      }
      if (hits.length > 0) continue;
      const first = turns[0]!;
      out.push(mk(ctx, 'expected-step-missing', first, undefined, {
        id: `expected-step-missing:${ctx.session.id}:${agent}:${r.kind}:${r.target}`,
        title: `${agent} did not ${VERB[r.kind]} ${r.target}`,
        detail: r.source === 'instructions'
          ? `The instructions of ${agent} require it (“${preview(r.evidence ?? '', 160)}”), but across its ${turns.length} turn(s) in this session it never did.`
          : `The expectations (config) require ${agent} to ${VERB[r.kind]} ${r.target}, but across its ${turns.length} turn(s) in this session it never did.`,
        ...(r.evidence ? { evidence: preview(r.evidence) } : {}),
      }));
    }
  }
  return out;
}

export function ruleStageOrder(ctx: RuleContext): Finding[] {
  const expected = ctx.expect?.stages;
  if (!ctx.root || !expected) return [];
  const index = new Map(expected.map((s, i) => [s, i]));
  const first = new Map<string, Turn>();
  for (const t of ctx.session.turns) if (t.stage && index.has(t.stage) && !first.has(t.stage)) first.set(t.stage, t);
  if (first.size === 0) return [];
  const seen = [...first.entries()].sort((a, b) => a[1].index - b[1].index);
  const out: Finding[] = [];
  const maxSeen = Math.max(...seen.map(([s]) => index.get(s)!));
  for (const stage of expected.slice(0, maxSeen)) {
    if (first.has(stage)) continue;
    const after = seen.find(([s]) => index.get(s)! > index.get(stage)!)!;
    out.push(mk(ctx, 'stage-skipped', after[1], undefined, {
      id: `stage-skipped:${ctx.session.id}:${stage}`,
      title: `Stage ${stage} was skipped`,
      detail: `The expected order is ${expected.join(' → ')}, but ${after[0]} began (turn ${after[1].index}) without ${stage} ever appearing.`,
    }));
  }
  let top = -1;
  for (const [stage, turn] of seen) {
    const i = index.get(stage)!;
    if (i < top) {
      out.push(mk(ctx, 'stage-out-of-order', turn, undefined, {
        id: `stage-out-of-order:${ctx.session.id}:${stage}`,
        title: `Stage ${stage} appeared after a later stage`,
        detail: `${stage} first appeared at turn ${turn.index}, after ${expected[top]} — the expected order is ${expected.join(' → ')}.`,
      }));
    } else top = i;
  }
  return out;
}

export const EXTRA_RULES: Array<(ctx: RuleContext) => Finding[]> = [
  ruleSecretInOutput,
  rulePermissionDenied,
  ruleDestructiveCommand,
  ruleLanguageMismatch,
  ruleUserRepeat,
  ruleUserCorrection,
  ruleInternalMarkerLeak,
  ruleSuccessClaimAfterError,
  ruleClaimedFileNotWritten,
  ruleToolArgError,
  ruleTruncated,
  ruleFatBaselineContext,
  ruleTinyStepBigContext,
  ruleExpectedStep,
  ruleStageOrder,
];
