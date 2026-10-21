/**
 * Normalised model of a recorded agent session (S24). Both OpenCode exports (`opencode export` JSON and the TUI's markdown
 * export) are parsed into this shape, so rules, aggregation and the dashboard never see a source format.
 *
 * Everything user-visible is **data**: session text can contain anything (prompt injection, HTML) and is only ever rendered
 * as text. Secrets are masked at parse time (see redact.ts); free text is length-capped so one session stays small.
 */

export type SessionSource = 'opencode-json' | 'opencode-markdown' | 'claude-jsonl' | 'pi-jsonl';

export interface TokenCounts {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
}

export type ToolStatus = 'completed' | 'error' | 'pending' | 'unknown';

export interface ToolCall {
  /** OpenCode call id, or a synthetic `t<turn>.<n>` for markdown exports. */
  id: string;
  tool: string;
  status: ToolStatus;
  title?: string;
  /** Redacted input as recorded (an object for JSON exports, parsed from the fenced block for markdown). */
  input: Record<string, unknown>;
  /** Compact JSON of `input` (capped) — used for hashing and display. */
  inputText: string;
  inputChars: number;
  /** Tool output (capped; `outputChars` is the original length). */
  outputText: string;
  outputChars: number;
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
  /** `task`: the `subagent_type` that was called. */
  subagent?: string;
  /** `task`: id of the child session (JSON exports: `metadata.sessionId`; markdown: `<task id="…">`). */
  childSessionId?: string;
  /** `skill`: the skill that was loaded. */
  skill?: string;
}

export interface Turn {
  index: number;
  id: string;
  role: 'user' | 'assistant';
  agent?: string;
  model?: string;
  provider?: string;
  createdAt?: number;
  completedAt?: number;
  durationMs?: number;
  /** Real counts for JSON exports; `tokensEstimated` is true when they were derived from text length. */
  tokens?: TokenCounts;
  tokensEstimated: boolean;
  cost?: number;
  /** OpenCode `finish` reason (`stop`, `tool-calls`, …); absent for markdown exports. */
  finish?: string;
  /** Provider / harness error recorded on the message (`name: message`), e.g. an abort or an API failure. */
  error?: string;
  /** Visible text of the turn (what the user saw / typed), redacted and capped. */
  text: string;
  textChars: number;
  reasoningChars: number;
  reasoningMs?: number;
  toolCalls: ToolCall[];
  /** Workflow stage in force at this turn (`phase: X` convention of orchestrated agents), carried forward. */
  stage?: string;
}

export interface SessionTotals {
  tokens: TokenCounts;
  cost: number;
  durationMs: number;
  tokensEstimated: boolean;
  turns: number;
  toolCalls: number;
}

export interface Session {
  id: string;
  title: string;
  source: SessionSource;
  agent?: string;
  model?: string;
  provider?: string;
  directory?: string;
  createdAt?: number;
  updatedAt?: number;
  turns: Turn[];
  totals: SessionTotals;
  /** Child sessions referenced by `task` calls (ids), in call order. */
  children: string[];
  parentSessionId?: string;
  /** Things the parser could not map (unknown part types, missing fields) — shown, never fatal. */
  warnings: string[];
  /** When this record was imported (epoch ms). */
  importedAt?: number;
  /** Name given by the user ("run name"); survives re-imports of the same session. */
  label?: string;
  /** Free tags ("before-fix", "v2" ...) used to group sessions for comparison. */
  tags?: string[];
  /** How many secret-looking strings were masked while importing (the values themselves are never kept). */
  redactions?: number;
}

export const EMPTY_TOKENS: TokenCounts = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };

export const addTokens = (a: TokenCounts, b: Partial<TokenCounts> | undefined): TokenCounts => ({
  input: a.input + (b?.input ?? 0),
  output: a.output + (b?.output ?? 0),
  reasoning: a.reasoning + (b?.reasoning ?? 0),
  cacheRead: a.cacheRead + (b?.cacheRead ?? 0),
  cacheWrite: a.cacheWrite + (b?.cacheWrite ?? 0),
});

/** Total tokens counted the way providers bill the prompt side: fresh input + cache reads + cache writes + output + reasoning. */
export const totalTokens = (t: TokenCounts): number => t.input + t.output + t.reasoning + t.cacheRead + t.cacheWrite;

/** Root flows analysed together. Subagent sessions (any depth) never count towards it. */
export const MAX_SESSIONS_PER_ANALYSIS = 50;
