import Anthropic from "@anthropic-ai/sdk";
import type { EdgeKind, NodeKind } from "../core/model.js";
import { EDGE_KINDS, PROMPT_VERSION, RESULT_SCHEMA, SYSTEM_PROMPT, buildUserMessage, formatKnownEntities, type KnownEntities } from "./prompt.js";

// ---------- contract (docs/PLAN-parallel.md §2.5) ----------

export interface EnrichInput {
  nodeId: string;
  kind: NodeKind;
  path: string;
  content: string;
  /** Existing project entities the model may refer to (additive to the §2.5 contract; optional for mocks). */
  known?: KnownEntities;
}

export interface EnrichFinding {
  target: string;
  kind: EdgeKind;
  /** Verbatim quote (≤ 1 line) from the analysed file. */
  evidence: string;
  /** 0..1 */
  confidence: number;
}

export interface EnrichResult {
  summary?: string;
  group?: string;
  groupConfidence?: number;
  findings: EnrichFinding[];
  checkpoints: string[];
  risks: string[];
}

export interface Enricher {
  analyze(input: EnrichInput): Promise<EnrichResult>;
  readonly promptVersion: string;
}

// ---------- result normalisation (shared by the API client and the cache reader) ----------

const clamp01 = (n: unknown, fallback: number): number => (typeof n === "number" && Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter((s): s is string => s !== undefined) : []);

/** Coerces arbitrary JSON into a well-formed EnrichResult: unknown edge kinds and non-object findings are dropped. */
export function normalizeEnrichResult(raw: unknown): EnrichResult {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const findings: EnrichFinding[] = [];
  if (Array.isArray(o.findings)) {
    for (const f of o.findings) {
      if (!f || typeof f !== "object") continue;
      const r = f as Record<string, unknown>;
      const target = str(r.target);
      const kind = str(r.kind) as EdgeKind | undefined;
      if (!target || !kind || !EDGE_KINDS.includes(kind)) continue;
      findings.push({ target, kind, evidence: typeof r.evidence === "string" ? r.evidence.trim() : "", confidence: clamp01(r.confidence, 0.5) });
    }
  }
  const summary = str(o.summary);
  const group = str(o.group);
  const result: EnrichResult = { findings, checkpoints: strList(o.checkpoints), risks: strList(o.risks) };
  if (summary) result.summary = summary;
  if (group) {
    result.group = group;
    result.groupConfidence = clamp01(o.groupConfidence, 0.5);
  }
  return result;
}

// ---------- Anthropic implementation ----------

/** Sonnet class on purpose (cost): ~33 prompt files on a real project per run. Override with ATLAS_MODEL / --model. */
export const DEFAULT_MODEL = "claude-sonnet-5-5";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface AnthropicEnricherOptions {
  model?: string;
  /** Defaults to ANTHROPIC_API_KEY (the SDK also accepts ANTHROPIC_AUTH_TOKEN / an `ant auth login` profile). */
  apiKey?: string;
  maxTokens?: number;
  /** Thinking effort; "low" is enough for quote extraction. Not sent for Haiku-class models (they reject it). */
  effort?: Effort;
  maxRetries?: number;
  /** Injected client (tests). When absent the client is created lazily on the first analyze() — never on construction. */
  client?: Anthropic;
}

export interface TokenUsage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export class AnthropicEnricher implements Enricher {
  readonly promptVersion = PROMPT_VERSION;
  readonly model: string;
  readonly usage: TokenUsage = { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  private client: Anthropic | undefined;
  private readonly opts: AnthropicEnricherOptions;

  constructor(options: AnthropicEnricherOptions = {}) {
    this.opts = options;
    this.model = options.model ?? (process.env.ATLAS_MODEL || DEFAULT_MODEL);
    if (options.client) this.client = options.client;
  }

  /**
   * Lazy: `--dry-run` never gets here. Credentials are resolved by the SDK (ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN,
   * `ant auth login` profile); when none exists the first request fails and describeApiError() names the fix.
   */
  private getClient(): Anthropic {
    if (this.client) return this.client;
    try {
      this.client = new Anthropic({ ...(this.opts.apiKey ? { apiKey: this.opts.apiKey } : {}), maxRetries: this.opts.maxRetries ?? 3 });
    } catch (err) {
      throw new Error(`cannot create Anthropic client: ${err instanceof Error ? err.message : String(err)}`);
    }
    return this.client;
  }

  async analyze(input: EnrichInput): Promise<EnrichResult> {
    const client = this.getClient();
    const system: Anthropic.TextBlockParam[] = [{ type: "text", text: SYSTEM_PROMPT }];
    // The entity list is identical for every file of a run → one cache breakpoint after it makes the prefix reusable.
    if (input.known) system.push({ type: "text", text: formatKnownEntities(input.known), cache_control: { type: "ephemeral" } });
    const useEffort = !/haiku/i.test(this.model);
    const maxTokens = this.opts.maxTokens ?? 16000;
    let response: Anthropic.Message;
    try {
      response = await client.messages.create({
        model: this.model,
        max_tokens: maxTokens,
        system,
        messages: [{ role: "user", content: buildUserMessage(input) }],
        output_config: {
          format: { type: "json_schema", schema: RESULT_SCHEMA as unknown as Record<string, unknown> },
          ...(useEffort ? { effort: this.opts.effort ?? "low" } : {}),
        },
      });
    } catch (err) {
      throw describeApiError(err, input);
    }
    this.usage.calls++;
    this.usage.inputTokens += response.usage.input_tokens;
    this.usage.outputTokens += response.usage.output_tokens;
    this.usage.cacheReadTokens += response.usage.cache_read_input_tokens ?? 0;
    this.usage.cacheWriteTokens += response.usage.cache_creation_input_tokens ?? 0;

    if (response.stop_reason === "refusal") {
      return { findings: [], checkpoints: [], risks: [`LLM declined to analyse this file (${response.stop_details?.category ?? "refusal"})`] };
    }
    if (response.stop_reason === "max_tokens") throw new Error(`${input.path}: LLM output truncated at max_tokens=${maxTokens}`);
    const text = response.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`${input.path}: LLM returned non-JSON output: ${text.slice(0, 200)}`);
    }
    return normalizeEnrichResult(parsed);
  }
}

/** Most specific first; the message names the fix (key, model, concurrency) instead of the raw SDK text alone. */
export const NO_CREDENTIALS_MESSAGE = "ANTHROPIC_API_KEY is not set — export it (or ANTHROPIC_AUTH_TOKEN, or run `ant auth login`) before `atlas enrich`; `--dry-run` works without a key";

function describeApiError(err: unknown, input: EnrichInput): Error {
  if (err instanceof Error && !(err instanceof Anthropic.APIError) && /Could not resolve authentication method/i.test(err.message)) return new Error(NO_CREDENTIALS_MESSAGE);
  if (err instanceof Anthropic.AuthenticationError) return new Error("Anthropic API rejected the credentials (401) — check ANTHROPIC_API_KEY");
  if (err instanceof Anthropic.PermissionDeniedError) return new Error(`Anthropic API: permission denied (403) — ${err.message}`);
  if (err instanceof Anthropic.NotFoundError) return new Error(`Anthropic API: model not found (404) — check --model / ATLAS_MODEL: ${err.message}`);
  if (err instanceof Anthropic.RateLimitError) return new Error(`${input.path}: rate limited (429) after retries — lower --concurrency: ${err.message}`);
  if (err instanceof Anthropic.BadRequestError) return new Error(`${input.path}: bad request (400) — ${err.message}`);
  if (err instanceof Anthropic.APIConnectionError) return new Error(`${input.path}: cannot reach the Anthropic API — ${err.message}`);
  if (err instanceof Anthropic.APIError) return new Error(`${input.path}: Anthropic API error ${err.status ?? ""} — ${err.message}`);
  return err instanceof Error ? err : new Error(String(err));
}
