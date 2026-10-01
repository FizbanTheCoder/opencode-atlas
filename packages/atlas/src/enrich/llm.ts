import type Anthropic from "@anthropic-ai/sdk";
import { AnthropicClient, LlmError, type CompleteResult, type Effort, type LlmClient, type Usage } from "llm-providers";
import type { EdgeKind, NodeKind } from "../core/model.js";
import { EDGE_KINDS, PROMPT_VERSION, RESULT_SCHEMA, SYSTEM_PROMPT, buildUserMessage, formatKnownEntities, type KnownEntities } from "./prompt.js";

export type { Effort };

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

// ---------- LlmClient-backed implementation (S11: provider/model come from llm-providers settings) ----------

/** Sonnet class on purpose (cost): ~33 prompt files on a real project per run. Override with `atlas providers set` / ATLAS_MODEL / --model. */
export const DEFAULT_MODEL = "claude-sonnet-5-5";

export interface TokenUsage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** USD when the provider reported it or pricing is configured (undefined otherwise). */
  cost?: number;
}

export interface ClientEnricherOptions {
  maxTokens?: number;
  /** Thinking effort; "low" is enough for quote extraction. */
  effort?: Effort;
}

/**
 * Enricher over any `LlmClient` from llm-providers (Anthropic structured outputs, OpenRouter/OpenCode Zen, or the
 * OpenCode / Claude Code harness — no key). The prompt, schema and result normalisation are unchanged from S3.
 */
export class ClientEnricher implements Enricher {
  readonly promptVersion = PROMPT_VERSION;
  readonly usage: TokenUsage = { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

  constructor(
    readonly client: LlmClient,
    private readonly opts: ClientEnricherOptions = {},
  ) {}

  get model(): string {
    return this.client.model;
  }

  get provider(): string {
    return this.client.provider;
  }

  async analyze(input: EnrichInput): Promise<EnrichResult> {
    const maxTokens = this.opts.maxTokens ?? 16000;
    let res: CompleteResult;
    try {
      res = await this.client.complete({
        // The entity list is identical for every file of a run → one cache breakpoint after it makes the prefix reusable.
        system: [{ text: SYSTEM_PROMPT }, ...(input.known ? [{ text: formatKnownEntities(input.known), cache: true }] : [])],
        messages: [{ role: "user", content: buildUserMessage(input) }],
        json: RESULT_SCHEMA as unknown as Record<string, unknown>,
        maxTokens,
        effort: this.opts.effort ?? "low",
      });
    } catch (err) {
      throw describeEnrichError(err, input);
    }
    this.usage.calls++;
    this.addUsage(res.usage);
    if (res.stopReason === "refusal") {
      return { findings: [], checkpoints: [], risks: [`LLM declined to analyse this file (${res.stopDetail ?? "refusal"})`] };
    }
    if (res.stopReason === "max_tokens") throw new Error(`${input.path}: LLM output truncated at max_tokens=${maxTokens}`);
    if (res.json === undefined) throw new Error(`${input.path}: LLM returned non-JSON output: ${res.text.slice(0, 200)}`);
    return normalizeEnrichResult(res.json);
  }

  private addUsage(u: Usage): void {
    this.usage.inputTokens += u.input;
    this.usage.outputTokens += u.output;
    this.usage.cacheReadTokens += u.cacheRead ?? 0;
    this.usage.cacheWriteTokens += u.cacheWrite ?? 0;
    if (u.cost !== undefined) this.usage.cost = (this.usage.cost ?? 0) + u.cost;
  }
}

/** Most specific first; the message names the fix (key, model, concurrency) instead of the raw provider text alone. */
export const NO_CREDENTIALS_MESSAGE = "ANTHROPIC_API_KEY is not set — export it (or ANTHROPIC_AUTH_TOKEN, or run `ant auth login`), or bind the enrich role to a harness provider (`atlas providers set --role enrich --provider opencode`); `--dry-run` works without a key";

function describeEnrichError(err: unknown, input: EnrichInput): Error {
  if (err instanceof LlmError) {
    if (err.kind === "no-credentials") return new Error(/anthropic/i.test(err.message) ? NO_CREDENTIALS_MESSAGE : err.message);
    if (err.kind === "rate-limit") return new Error(`${input.path}: ${err.message} (--concurrency)`);
    // auth / forbidden / model-not-found keep their wording — enrichGraph recognises them as fatal for the whole run.
    return err.fatal ? err : new Error(`${input.path}: ${err.message}`);
  }
  if (err instanceof Error && /Could not resolve authentication method/i.test(err.message)) return new Error(NO_CREDENTIALS_MESSAGE);
  return err instanceof Error ? err : new Error(String(err));
}

// ---------- Anthropic-only compatibility wrapper (S3 API; CLI now uses createClient("enrich")) ----------

export interface AnthropicEnricherOptions extends ClientEnricherOptions {
  model?: string;
  /** Defaults to ANTHROPIC_API_KEY (the SDK also accepts ANTHROPIC_AUTH_TOKEN / an `ant auth login` profile). */
  apiKey?: string;
  maxRetries?: number;
  /** Injected SDK client (tests). When absent the client is created lazily on the first analyze() — never on construction. */
  client?: Anthropic;
}

/** `new AnthropicEnricher({ model })` as before — a `ClientEnricher` over llm-providers' `AnthropicClient`. */
export class AnthropicEnricher extends ClientEnricher {
  constructor(options: AnthropicEnricherOptions = {}) {
    const model = options.model ?? (process.env.ATLAS_MODEL || DEFAULT_MODEL);
    super(new AnthropicClient({ model, ...(options.apiKey ? { apiKey: options.apiKey } : {}), ...(options.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}), ...(options.client ? { sdk: options.client } : {}) }), options);
  }
}
