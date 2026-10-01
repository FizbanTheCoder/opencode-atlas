import type { Usage } from "../usage.js";

export interface SystemBlock {
  text: string;
  /** Mark a prompt-cache breakpoint after this block (Anthropic `cache_control: ephemeral`; ignored elsewhere). */
  cache?: boolean;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface CompleteRequest {
  system?: string | SystemBlock[];
  messages: ChatMessage[];
  /** JSON schema for a structured reply: the client enforces it where the API supports it and parses `json` in the result. */
  json?: Record<string, unknown>;
  maxTokens?: number;
  temperature?: number;
  /** Thinking effort (Anthropic); harness clients map it to `--variant` where supported. */
  effort?: Effort;
  /** Abort / timeout. */
  signal?: AbortSignal;
}

export type StopReason = "end_turn" | "max_tokens" | "refusal" | "error" | "unknown";

export interface CompleteResult {
  text: string;
  /** Parsed JSON when `json` was requested and the reply parsed; otherwise undefined (callers decide how strict to be). */
  json?: unknown;
  usage: Usage;
  provider: string;
  model: string;
  stopReason: StopReason;
  durationMs: number;
  /** Provider-specific detail for a refusal / error stop. */
  stopDetail?: string;
}

export interface LlmClient {
  readonly provider: string;
  readonly model: string;
  readonly type: string;
  complete(request: CompleteRequest): Promise<CompleteResult>;
}

/** Error thrown by clients: `kind` lets callers decide whether a failure is fatal for a whole run (auth/model) or per-item (rate limit). */
export class LlmError extends Error {
  constructor(
    readonly kind: "no-credentials" | "auth" | "forbidden" | "model-not-found" | "rate-limit" | "bad-request" | "network" | "timeout" | "harness" | "api",
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "LlmError";
  }
  /** Authentication/model problems affect every call — stop the run instead of retrying each file. */
  get fatal(): boolean {
    return this.kind === "no-credentials" || this.kind === "auth" || this.kind === "forbidden" || this.kind === "model-not-found";
  }
}

export function systemBlocks(system: CompleteRequest["system"]): SystemBlock[] {
  if (!system) return [];
  return typeof system === "string" ? [{ text: system }] : system;
}

export function systemText(system: CompleteRequest["system"]): string {
  return systemBlocks(system)
    .map((b) => b.text)
    .join("\n\n");
}

/**
 * Best-effort JSON extraction for providers without structured outputs: strips ``` fences and takes the outermost
 * `{…}` / `[…]` span. Returns undefined when nothing parses.
 */
export function extractJson(text: string): unknown {
  if (!text) return undefined;
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = (fence?.[1] ?? text).trim();
  try {
    return JSON.parse(candidate);
  } catch {
    /* fall through */
  }
  const starts = [candidate.indexOf("{"), candidate.indexOf("[")].filter((i) => i >= 0);
  if (!starts.length) return undefined;
  const start = Math.min(...starts);
  const close = candidate[start] === "{" ? "}" : "]";
  const end = candidate.lastIndexOf(close);
  if (end <= start) return undefined;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

/** Appended to the last user message for providers that cannot enforce a schema. */
export function jsonInstruction(schema: Record<string, unknown>): string {
  return `\n\nReply with a single JSON object only — no prose, no code fences — that matches this JSON schema:\n${JSON.stringify(schema)}`;
}
