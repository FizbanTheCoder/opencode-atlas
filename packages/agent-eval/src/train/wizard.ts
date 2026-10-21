import { extractJson, type LlmClient } from 'llm-providers';
import type { Session, Turn } from '../sessions/model.js';
import { hash, slug } from '../sessions/util.js';
import { ASSERTION_TYPE_NAMES } from '../eval/spec-loader.js';
import type { AssertionDef } from '../types.js';
import { SURFACE_TYPES, isSurfaceOnly } from './dataset.js';

/**
 * Test creation from recorded sessions (F8, F9). A session gives a REAL request but no ground truth, so nothing is trusted by default:
 * a candidate is a request with the evidence around it, the assertions are only proposed (a model writes a rubric, the tools the agent
 * used are offered as optional checks), and a person accepts, edits or rejects each one. Only accepted tasks reach a dataset.
 */

export type SignalKind = 'user-corrected' | 'tool-error' | 'no-reply' | 'subagents-used' | 'skill-loaded' | 'follow-ups';

export interface Signal {
  kind: SignalKind;
  detail?: string;
}

export interface TaskCandidate {
  /** Stable for the same session and request, so re-reading sessions never duplicates a task. */
  id: string;
  sessionId: string;
  title: string;
  agent?: string;
  model?: string;
  directory?: string;
  /** The user's first message of the session (already masked on import). */
  prompt: string;
  /** End of the agent's reply to it. */
  finalReply: string;
  tools: string[];
  skills: string[];
  subagents: string[];
  signals: Signal[];
  /** Why this request may not replay faithfully; never a reason to hide it, only to look closer. */
  warnings: string[];
  /** Higher = more worth looking at first (a request the user had to correct teaches more than one that went fine). */
  priority: number;
}

export interface ExtractOptions {
  minPromptChars?: number;
  maxPromptChars?: number;
  maxReplyChars?: number;
}

const CORRECTION = /\b(no[,. !]|nope|wrong|incorrect|not what|that'?s not|still (broken|wrong|failing)|doesn'?t work|again|try again|you (forgot|missed)|instead)\b|\b(nie to|źle|błędnie|nadal nie|popraw|jeszcze raz|znowu|zamiast tego)\b/i;
const CONTEXT_REFERENCE = /\b(above|earlier|previous(ly)?|as before|same as (before|above)|that file|this file|the error (above|from before)|last time)\b|\b(powyżej|wcześniej|jak poprzednio|ten plik|ten błąd)\b/i;
const FILE_LOCATION = /(?:[\w.-]+[\\/])+[\w.-]+\.[A-Za-z0-9]{1,6}(?::\d+)?|\b[\w-]+\.(?:ts|tsx|js|jsx|py|java|kt|md|json|ya?ml|spec|feature|go|rs|cs):\d+/;

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);
const lastAssistantText = (turns: readonly Turn[]): string => [...turns].reverse().find((t) => t.role === 'assistant' && t.text.trim())?.text.trim() ?? '';

export function replayWarnings(prompt: string, min: number): string[] {
  const w: string[] = [];
  if (prompt.trim().length < min) w.push('very short request: it may depend on context that is not in it');
  if (CONTEXT_REFERENCE.test(prompt)) w.push('refers to something said or shown earlier (“above”, “the previous …”): it may not stand on its own');
  if (FILE_LOCATION.test(prompt)) w.push('names files or lines of the repository as it was that day: they may have changed since');
  if (/\n\s+at .+\(.+:\d+:\d+\)/.test(prompt)) w.push('contains a pasted stack trace of that day');
  return w;
}

/** One candidate per root session: its first user message and the exchange that followed. Subagent sessions are not tasks of their own. */
export function extractCandidates(sessions: readonly Session[], opts: ExtractOptions = {}): TaskCandidate[] {
  const min = opts.minPromptChars ?? 12;
  const maxPrompt = opts.maxPromptChars ?? 4000;
  const maxReply = opts.maxReplyChars ?? 1500;
  const children = new Set(sessions.flatMap((s) => s.children));
  const out: TaskCandidate[] = [];
  for (const s of sessions) {
    if (children.has(s.id) || s.parentSessionId) continue;
    const firstIdx = s.turns.findIndex((t) => t.role === 'user' && t.text.trim());
    if (firstIdx === -1) continue;
    const first = s.turns[firstIdx]!;
    const prompt = first.text.trim();
    if (prompt.length > maxPrompt || prompt.startsWith('/')) continue;
    const nextUser = s.turns.findIndex((t, i) => i > firstIdx && t.role === 'user' && t.text.trim());
    const exchange = s.turns.slice(firstIdx + 1, nextUser === -1 ? undefined : nextUser).filter((t) => t.role === 'assistant');
    const calls = exchange.flatMap((t) => t.toolCalls);
    const tools = [...new Set(calls.map((c) => c.tool).filter((t) => t && t !== 'task' && t !== 'skill'))].sort();
    const skills = [...new Set(calls.map((c) => c.skill).filter((x): x is string => !!x))];
    const subagents = [...new Set(calls.map((c) => c.subagent).filter((x): x is string => !!x))];
    const followUps = s.turns.filter((t, i) => i > firstIdx && t.role === 'user' && t.text.trim());
    const corrected = followUps.filter((t) => CORRECTION.test(t.text.slice(0, 300)));
    const reply = lastAssistantText(exchange);
    const signals: Signal[] = [];
    if (corrected.length) signals.push({ kind: 'user-corrected', detail: clip(corrected[0]!.text.trim().replace(/\s+/g, ' '), 160) });
    if (followUps.length) signals.push({ kind: 'follow-ups', detail: String(followUps.length) });
    if (calls.some((c) => c.status === 'error') || exchange.some((t) => t.error)) signals.push({ kind: 'tool-error' });
    if (!reply) signals.push({ kind: 'no-reply' });
    if (subagents.length) signals.push({ kind: 'subagents-used', detail: subagents.join(', ') });
    if (skills.length) signals.push({ kind: 'skill-loaded', detail: skills.join(', ') });
    const warnings = replayWarnings(prompt, min);
    const priority = (corrected.length ? 3 : 0) + (signals.some((x) => x.kind === 'tool-error') ? 1 : 0) + (reply ? 1 : -2) - warnings.length * 2;
    out.push({
      id: `sc_${hash(`${s.id}\0${prompt}`)}`,
      sessionId: s.id,
      title: s.title,
      ...(s.agent ? { agent: s.agent } : {}),
      ...((first.model ?? s.model) ? { model: (first.model ?? s.model)! } : {}),
      ...(s.directory ? { directory: s.directory } : {}),
      prompt,
      finalReply: clip(reply, maxReply),
      tools,
      skills,
      subagents,
      signals,
      warnings,
      priority,
    });
  }
  return out.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------- assertions: proposed, never assumed

/** Assertion types that judge what the agent DID or ACHIEVED. A task with at least one is not satisfied by emitting a string. */
export const OUTCOME_TYPES: ReadonlySet<string> = new Set(['llm-judge', 'trajectory', 'trajectory-judge', 'invocation', 'delegation', 'file_exists', 'file_contains', 'no-forbidden-writes', 'guideline-check', 'agents-md-check', 'custom', 'atlas-consistency']);
export { SURFACE_TYPES, isSurfaceOnly };

export interface Suggestion {
  assertion: AssertionDef;
  why: string;
  source: 'model' | 'observed';
  defaultOn: boolean;
}

export interface Proposal {
  suggestions: Suggestion[];
  confidence: 'high' | 'medium' | 'low';
  note: string;
}

export function buildProposalPrompt(c: TaskCandidate): string {
  return `You write the grading criteria for one test of an AI agent. Below is a real request a user gave the agent, what the agent did, the end of its reply, and signals about whether the user was satisfied.

Write what a GOOD answer to this request must do, as a rubric that another model can grade WITHOUT seeing the original transcript. Rules:
- describe outcomes and behaviour, not exact wording; never require a specific sentence or string
- do not copy the agent's reply as the answer: it may have been wrong (a user correction below means it probably was)
- every item must be checkable from the reply alone, or from which tools/agents it used
- keep it short: at most 4 "mustDo" and 3 "mustNotDo" items
- if the request cannot be judged without the repository of that day, say so in "note" and set confidence "low"

## Request
${c.prompt}

## What the agent did
Tools: ${c.tools.join(', ') || '(none)'}
Skills loaded: ${c.skills.join(', ') || '(none)'}
Subagents: ${c.subagents.join(', ') || '(none)'}
End of the reply:
${c.finalReply || '(no reply)'}

## Signals
${c.signals.map((s) => `- ${s.kind}${s.detail ? `: ${s.detail}` : ''}`).join('\n') || '- none'}

Reply with ONLY this JSON, no fences:
{"rubric":"<one paragraph: what a good answer achieves>","mustDo":["..."],"mustNotDo":["..."],"confidence":"high|medium|low","note":"<what could make this test unreliable, or empty>"}`;
}

const strings = (v: unknown, max: number): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()).slice(0, max) : []);

/** The rubric as the single text a judge is given. */
export function rubricText(rubric: string, mustDo: readonly string[], mustNotDo: readonly string[]): string {
  return [rubric.trim(), mustDo.length ? `PASS only if ALL of the following are true:\n${mustDo.map((x) => `- ${x}`).join('\n')}` : '', mustNotDo.length ? `FAIL if ANY of the following is true:\n${mustNotDo.map((x) => `- ${x}`).join('\n')}` : ''].filter(Boolean).join('\n\n');
}

export function parseProposal(raw: unknown, c: TaskCandidate): Proposal {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rubric = typeof o['rubric'] === 'string' ? o['rubric'].trim() : '';
  const mustDo = strings(o['mustDo'], 4);
  const mustNotDo = strings(o['mustNotDo'], 3);
  const confidence = o['confidence'] === 'high' || o['confidence'] === 'low' ? o['confidence'] : 'medium';
  const suggestions: Suggestion[] = [];
  if (rubric.length >= 20 || mustDo.length > 0) suggestions.push({ assertion: { type: 'llm-judge', rubric: rubricText(rubric || 'The reply fulfils the request.', mustDo, mustNotDo) }, why: 'a model wrote this rubric from the request and what the agent did; read it, it is the test', source: 'model', defaultOn: true });
  // what the agent actually used is offered, not imposed: after a user correction the path it took is probably not the right one
  const corrected = c.signals.some((s) => s.kind === 'user-corrected');
  if (c.skills.length) suggestions.push({ assertion: { type: 'invocation', expect_skills: c.skills }, why: `the agent loaded ${c.skills.join(', ')}${corrected ? ' (the user corrected the result, so this path may be wrong)' : ''}`, source: 'observed', defaultOn: false });
  if (c.subagents.length) suggestions.push({ assertion: { type: 'invocation', expect_subagents: c.subagents }, why: `the agent delegated to ${c.subagents.join(', ')}${corrected ? ' (the user corrected the result, so this path may be wrong)' : ''}`, source: 'observed', defaultOn: false });
  return { suggestions, confidence, note: typeof o['note'] === 'string' ? o['note'].trim() : '' };
}

export async function proposeAssertions(c: TaskCandidate, client: LlmClient): Promise<Proposal> {
  let lastError = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const prompt = buildProposalPrompt(c) + (attempt ? '\n\nYour previous reply was not valid JSON. Reply with ONLY the JSON object.' : '');
    const res = await client.complete({ messages: [{ role: 'user', content: prompt }], temperature: 0.2, maxTokens: 1500 });
    if (res.stopReason === 'refusal' || res.stopReason === 'error') {
      lastError = `${res.provider}/${res.model}: ${res.stopReason}${res.stopDetail ? ` (${res.stopDetail})` : ''}`;
      continue;
    }
    const raw = res.json !== undefined ? res.json : extractJson(res.text);
    if (raw !== undefined && raw !== null) return parseProposal(raw, c);
  }
  if (lastError) throw new Error(`proposal failed: ${lastError}`);
  return { suggestions: [], confidence: 'low', note: 'the model did not return a usable proposal: write the check by hand' };
}

// ---------------------------------------------------------------- accepting a task

export const MIN_RUBRIC_CHARS = 30;

/** What stops a draft from being accepted. Empty = fine. A reviewer can still edit; nothing here is a guess about quality. */
export function acceptErrors(assert: readonly AssertionDef[], opts: { allowSurfaceOnly?: boolean } = {}): string[] {
  const errors: string[] = [];
  if (assert.length === 0) return ['no assertion: a task without a check scores nothing'];
  const known = new Set<string>(ASSERTION_TYPE_NAMES);
  for (const a of assert) if (!known.has(a.type)) errors.push(`unknown assertion type "${a.type}"`);
  for (const a of assert) if (a.type === 'llm-judge' && (a.rubric ?? '').trim().length < MIN_RUBRIC_CHARS) errors.push(`the llm-judge rubric is too short (at least ${MIN_RUBRIC_CHARS} characters): a judge cannot grade against a phrase`);
  if (!opts.allowSurfaceOnly && !assert.some((a) => OUTCOME_TYPES.has(a.type))) errors.push('only text-pattern checks (contains / regex / schema): an optimizer can pass them by writing that text. Add a rubric or a check of what the agent did, or accept it knowingly.');
  return errors;
}

export const sessionTag = (sessionId: string): string => `session-${slug(sessionId, 40)}`;
