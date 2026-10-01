import Anthropic from "@anthropic-ai/sdk";
import type { ModelPricing } from "../settings.js";
import { computeCost, type Usage } from "../usage.js";
import { LlmError, systemBlocks, type CompleteRequest, type CompleteResult, type LlmClient } from "./types.js";

export interface AnthropicClientOptions {
  provider?: string;
  model: string;
  /** Resolved key. When absent the SDK's own resolution applies (ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN / `ant auth login`). */
  apiKey?: string;
  baseUrl?: string;
  headers?: Record<string, string>;
  maxRetries?: number;
  pricing?: Record<string, ModelPricing>;
  /** Injected SDK client (tests). Otherwise created lazily on the first call — never on construction. */
  sdk?: Anthropic;
  /** Default max_tokens when the request does not say (16000: enough for structured extraction). */
  defaultMaxTokens?: number;
}

/**
 * Anthropic Messages API with structured outputs (`output_config.format: json_schema`) and prompt caching on the
 * system blocks flagged `cache: true`. Moved here from atlas `enrich/llm.ts` (S3) so agent-eval's judge can use it too.
 */
export class AnthropicClient implements LlmClient {
  readonly type = "anthropic";
  readonly provider: string;
  readonly model: string;
  private sdk: Anthropic | undefined;

  constructor(private readonly opts: AnthropicClientOptions) {
    this.provider = opts.provider ?? "anthropic";
    this.model = opts.model;
    if (opts.sdk) this.sdk = opts.sdk;
  }

  private client(): Anthropic {
    if (this.sdk) return this.sdk;
    try {
      this.sdk = new Anthropic({
        ...(this.opts.apiKey ? { apiKey: this.opts.apiKey } : {}),
        ...(this.opts.baseUrl ? { baseURL: this.opts.baseUrl } : {}),
        ...(this.opts.headers ? { defaultHeaders: this.opts.headers } : {}),
        maxRetries: this.opts.maxRetries ?? 3,
      });
    } catch (err) {
      throw new LlmError("no-credentials", `cannot create Anthropic client: ${err instanceof Error ? err.message : String(err)}`);
    }
    return this.sdk;
  }

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    const client = this.client();
    const system: Anthropic.TextBlockParam[] = systemBlocks(req.system).map((b) => ({ type: "text", text: b.text, ...(b.cache ? { cache_control: { type: "ephemeral" as const } } : {}) }));
    const useEffort = !/haiku/i.test(this.model);
    const maxTokens = req.maxTokens ?? this.opts.defaultMaxTokens ?? 16000;
    const started = Date.now();
    let response: Anthropic.Message;
    try {
      response = await client.messages.create(
        {
          model: this.model,
          max_tokens: maxTokens,
          ...(system.length ? { system } : {}),
          messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
          ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
          ...(req.json || (useEffort && req.effort)
            ? {
                output_config: {
                  ...(req.json ? { format: { type: "json_schema" as const, schema: req.json } } : {}),
                  ...(useEffort && req.effort ? { effort: req.effort } : {}),
                },
              }
            : {}),
        },
        req.signal ? { signal: req.signal } : undefined,
      );
    } catch (err) {
      throw describeAnthropicError(err);
    }
    const usage: Usage = {
      input: response.usage.input_tokens,
      output: response.usage.output_tokens,
      cacheRead: response.usage.cache_read_input_tokens ?? 0,
      cacheWrite: response.usage.cache_creation_input_tokens ?? 0,
    };
    const cost = computeCost(usage, this.opts.pricing, this.model);
    if (cost !== undefined) usage.cost = cost;
    const text = response.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
    const result: CompleteResult = { text, usage, provider: this.provider, model: this.model, stopReason: "unknown", durationMs: Date.now() - started };
    if (response.stop_reason === "refusal") {
      result.stopReason = "refusal";
      result.stopDetail = response.stop_details?.category ?? "refusal";
      return result;
    }
    if (response.stop_reason === "max_tokens") {
      result.stopReason = "max_tokens";
      result.stopDetail = `output truncated at max_tokens=${maxTokens}`;
      return result;
    }
    result.stopReason = "end_turn";
    if (req.json) {
      try {
        result.json = JSON.parse(text);
      } catch {
        /* caller sees text + json undefined */
      }
    }
    return result;
  }
}

/** Most specific first; the message names the fix (key, model, concurrency) instead of the raw SDK text alone. */
export function describeAnthropicError(err: unknown): Error {
  if (err instanceof Error && !(err instanceof Anthropic.APIError) && /Could not resolve authentication method/i.test(err.message)) return new LlmError("no-credentials", "no Anthropic credentials — set ANTHROPIC_API_KEY (or ANTHROPIC_AUTH_TOKEN, or run `ant auth login`), or bind the role to a harness provider (`providers set`)");
  if (err instanceof Anthropic.AuthenticationError) return new LlmError("auth", "Anthropic API rejected the credentials (401) — check the configured key", 401);
  if (err instanceof Anthropic.PermissionDeniedError) return new LlmError("forbidden", `Anthropic API: permission denied (403) — ${err.message}`, 403);
  if (err instanceof Anthropic.NotFoundError) return new LlmError("model-not-found", `Anthropic API: model not found (404) — check the role's model: ${err.message}`, 404);
  if (err instanceof Anthropic.RateLimitError) return new LlmError("rate-limit", `rate limited (429) after retries — lower the concurrency: ${err.message}`, 429);
  if (err instanceof Anthropic.BadRequestError) return new LlmError("bad-request", `bad request (400) — ${err.message}`, 400);
  if (err instanceof Anthropic.APIConnectionError) return new LlmError("network", `cannot reach the Anthropic API — ${err.message}`);
  if (err instanceof Anthropic.APIError) return new LlmError("api", `Anthropic API error ${err.status ?? ""} — ${err.message}`, err.status);
  return err instanceof Error ? err : new Error(String(err));
}
