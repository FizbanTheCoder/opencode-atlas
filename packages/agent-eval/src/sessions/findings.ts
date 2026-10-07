import { EXTRA_RULE_INFO } from './rules-catalogue-extra.js';

/**
 * Findings of the session analyser (S24): what was seen, where (session / turn / call / stage / agent), how bad, what it cost,
 * and what to change. A finding is a **hypothesis with evidence**, never a proof of cause.
 */

export type Severity = 'error' | 'warning' | 'info';
export type Category = 'communication' | 'contract' | 'reliability' | 'loop' | 'tokens' | 'latency' | 'structure' | 'security';

export interface FindingImpact {
  tokens?: number;
  ms?: number;
  costUsd?: number;
  /** true when derived from text length / repetition counts rather than measured counts. */
  estimated: boolean;
}

export interface Finding {
  /** Stable within one analysis: `<rule>:<session>:<turn>:<call>`. */
  id: string;
  rule: string;
  category: Category;
  severity: Severity;
  sessionId: string;
  turnIndex?: number;
  callId?: string;
  agent?: string;
  stage?: string;
  tool?: string;
  title: string;
  detail: string;
  /** Short verbatim excerpt (redacted, capped) that shows the problem. */
  evidence?: string;
  impact?: FindingImpact;
  recommendation: string;
  /** Other turns that belong to the same finding (repeats, ping-pong). */
  related?: number[];
  /** Set when the architect marked this kind of finding as known (dismissed ones are removed from the analysis). */
  triage?: { status: 'dismissed' | 'accepted'; note?: string; at: string };
}

export interface SessionThresholds {
  /** Identical non-task tool calls before `repeated-tool-call` fires. */
  repeatedCall: number;
  /** Identical `task` calls (same subagent + prompt) before it fires. */
  repeatedTask: number;
  /** Full A,B,A,B alternations before `ping-pong` fires. */
  pingPongCycles: number;
  /** Characters of identical prompt text shared by ≥ 2 delegations before `duplicate-payload` fires. */
  duplicateChars: number;
  largeToolOutputChars: number;
  largePromptChars: number;
  /** Input + cache-read tokens of one assistant turn before `context-bloat` fires. */
  contextBloatTokens: number;
  lowCacheMinTokens: number;
  lowCacheRatio: number;
  reasoningShare: number;
  reasoningMinTokens: number;
  /** Absolute floor for `slow-turn`; the turn must also exceed `slowTurnFactor` × the session's median turn. */
  slowTurnMs: number;
  slowTurnFactor: number;
  /** Longest user message (characters) still treated as a "what?" for `user-confusion`. */
  confusionMaxChars: number;
  /** Jaccard similarity of two consecutive user messages from which the second counts as a repeat. */
  repeatSimilarity: number;
  /** Context tokens of the first model call from which the baseline counts as fat. */
  baselineContextTokens: number;
  /** A step is tiny when it outputs at most this many tokens ... */
  tinyStepOutputTokens: number;
  /** ... while running on at least this much context ... */
  tinyStepContextTokens: number;
  /** ... and at least this many such steps are needed for a finding. */
  tinyStepMinTurns: number;
  /** Calls to the same subagent within one request of the user from which `subagent-rework` fires. */
  reworkRounds: number;
  /** A pause between two turns longer than this (ms) is reported by `idle-gap`. */
  idleGapMs: number;
  /** Delegations inside one request of the user from which `delegation-fanout` fires. */
  fanout: number;
}

export const DEFAULT_THRESHOLDS: SessionThresholds = {
  repeatedCall: 3,
  repeatedTask: 2,
  // 3, not 2: "compose → validate → persist → validate" is a normal two-round hand-off; real loops keep going
  pingPongCycles: 3,
  duplicateChars: 1500,
  largeToolOutputChars: 20_000,
  largePromptChars: 8_000,
  contextBloatTokens: 120_000,
  lowCacheMinTokens: 100_000,
  lowCacheRatio: 0.1,
  reasoningShare: 0.4,
  reasoningMinTokens: 2_000,
  slowTurnMs: 60_000,
  slowTurnFactor: 3,
  confusionMaxChars: 12,
  repeatSimilarity: 0.6,
  baselineContextTokens: 30_000,
  tinyStepOutputTokens: 50,
  tinyStepContextTokens: 60_000,
  tinyStepMinTurns: 5,
  reworkRounds: 3,
  idleGapMs: 600_000,
  fanout: 8,
};

/**
 * Per-project overrides of the thresholds (`sessionThresholds` in agent-eval.projects.json, `--thresholds <file>` in the CLI).
 * Unknown keys, non-numbers and values <= 0 are dropped and reported, never applied — a typo must not silently disable a rule.
 */
export function sanitizeThresholds(raw: unknown): { thresholds: Partial<SessionThresholds>; ignored: string[] } {
  const thresholds: Partial<SessionThresholds> = {};
  const ignored: string[] = [];
  if (raw === undefined || raw === null) return { thresholds, ignored };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { thresholds, ignored: ['(thresholds must be an object)'] };
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!(k in DEFAULT_THRESHOLDS)) ignored.push(`${k} (unknown threshold)`);
    else if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) ignored.push(`${k} (must be a positive number)`);
    else (thresholds as Record<string, number>)[k] = v;
  }
  return { thresholds, ignored };
}

export interface RuleInfo {
  id: string;
  category: Category;
  severity: Severity;
  title: string;
  what: string;
  recommendation: string;
  /** Needs the atlas graph of the project to fire. */
  needsGraph?: boolean;
}

/** The catalogue (also the legend in the UI and `docs/tasks/session-analysis.md` §3). */
export const RULES: RuleInfo[] = [
  { id: 'final-reply-json', category: 'communication', severity: 'warning', title: 'Reply to the user is raw JSON', what: 'A turn that answers the user (no tool calls) is a JSON document instead of text for a human.', recommendation: 'Make the orchestrator render the result as prose; keep JSON for agent-to-agent contracts only (or print a short summary first).' },
  { id: 'user-confusion', category: 'communication', severity: 'warning', title: 'User had to ask “what?”', what: 'A very short user message (“?”, “co”, “why”) right after an agent reply: the reply did not communicate.', recommendation: 'Look at the preceding reply: missing summary, machine output, or an unexplained state.' },
  { id: 'no-final-answer', category: 'communication', severity: 'warning', title: 'Session ends without a reply', what: 'The last turn is an agent turn without any text for the user.', recommendation: 'End every flow with a user-facing summary, also after errors.' },
  { id: 'subagent-contract-violation', category: 'contract', severity: 'warning', title: 'Subagent broke its output contract', what: 'The delegation prompt asks for JSON only, but the result is empty, wrapped in prose or code fences, or not valid JSON.', recommendation: 'Tighten the subagent prompt (no fences, no prose) and add an output-schema eval for it.' },
  { id: 'task-not-completed', category: 'reliability', severity: 'error', title: 'Delegation did not complete', what: 'A `task` call ended in a state other than completed.', recommendation: 'Check the subagent session (import it) and the permission / model it ran with.' },
  { id: 'tool-error', category: 'reliability', severity: 'warning', title: 'Tool or script failed', what: 'A tool call failed (status error) or its output carries an error pattern (exit code, stack trace, not found).', recommendation: 'Fix the cause, or make the agent handle the failure instead of continuing.' },
  { id: 'repeated-tool-call', category: 'loop', severity: 'warning', title: 'Same call repeated', what: 'The same tool (or the same delegation with the same prompt) was called again with identical input.', recommendation: 'Cache the first result in state, or add a stop condition; each repeat pays the full cost again.' },
  { id: 'ping-pong', category: 'loop', severity: 'warning', title: 'Agents hand work back and forth', what: 'Delegations alternate A, B, A, B without the task progressing.', recommendation: 'Give the orchestrator an explicit exit criterion or merge the two steps.' },
  { id: 'retry-without-change', category: 'loop', severity: 'warning', title: 'Retried a failing call unchanged', what: 'A failing call was repeated with the same input.', recommendation: 'Change something between retries (input, tool) or stop and report.' },
  { id: 'cycle-limit-reached', category: 'loop', severity: 'warning', title: 'Cycle budget exhausted', what: 'The agent’s own cycle counter (`cycle: n/m`) reached its limit.', recommendation: 'Inspect why the loop did not converge; raising the limit only burns more tokens.' },
  { id: 'duplicate-payload', category: 'tokens', severity: 'warning', title: 'Same large text sent to several subagents', what: 'Large identical blocks appear in several delegation prompts.', recommendation: 'Write the payload once to an artifact file and pass its path.' },
  { id: 'large-tool-output', category: 'tokens', severity: 'info', title: 'Very large tool output', what: 'A tool returned a large output that stays in the context for every later step.', recommendation: 'Filter or paginate at the source; read only the needed part.' },
  { id: 'large-prompt', category: 'tokens', severity: 'info', title: 'Very large delegation prompt', what: 'A single delegation carries a very large prompt.', recommendation: 'Pass references (paths, ids) instead of inlining content.' },
  { id: 'context-bloat', category: 'tokens', severity: 'warning', title: 'Very large context in one turn', what: 'One assistant turn ran with an extremely large prompt context.', recommendation: 'Summarise or hand off to a fresh subagent before the context grows.' },
  { id: 'low-cache-hit', category: 'tokens', severity: 'info', title: 'Prompt cache barely used', what: 'Large input volume with almost no cache reads (some providers do not report cache).', recommendation: 'Keep the stable prompt prefix first and unchanged between calls.' },
  { id: 'reasoning-heavy', category: 'tokens', severity: 'info', title: 'Reasoning dominates the output', what: 'Reasoning tokens are a large share of everything the model produced.', recommendation: 'Lower the reasoning effort for mechanical steps or use a smaller model there.' },
  { id: 'slow-turn', category: 'latency', severity: 'info', title: 'Unusually slow turn', what: 'A turn took far longer than the session’s median turn and an absolute floor.', recommendation: 'Check what ran inside (a long delegation, a large output, a slow model) and parallelise or shrink it.' },
  { id: 'unknown-subagent', category: 'structure', severity: 'error', title: 'Delegation to an agent that does not exist', what: 'The `subagent_type` is not an agent of the project graph.', recommendation: 'Fix the name in the prompt/permission or add the agent.', needsGraph: true },
  { id: 'undeclared-delegation', category: 'structure', severity: 'warning', title: 'Delegation not declared in the graph', what: 'The caller delegated to an agent it has no `delegates-to` edge to (permission.task / @mention).', recommendation: 'Declare it (or stop doing it) — the map would otherwise lie about the architecture.', needsGraph: true },
  { id: 'skill-never-loaded', category: 'structure', severity: 'info', title: 'Declared skill never loaded', what: 'An agent declares a skill, ran in the analysed sessions, and never loaded it.', recommendation: 'Remove the declaration or make the prompt actually require the skill.', needsGraph: true },
  { id: 'declared-delegation-unused', category: 'structure', severity: 'info', title: 'Declared delegation never used', what: 'An agent declares a delegation, ran in the analysed sessions, and never made it.', recommendation: 'Dead declaration, or the flow never reaches it — verify with a scenario eval.', needsGraph: true },
];

RULES.push(...EXTRA_RULE_INFO);

export const RULE_BY_ID = new Map(RULES.map((r) => [r.id, r]));
