import type { ModelPricing, ProviderType } from "../settings.js";
import { computeCost, type Usage } from "../usage.js";
import { LlmError, extractJson, jsonInstruction, systemText, type CompleteRequest, type CompleteResult, type LlmClient } from "./types.js";

export type FetchLike = (input: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export interface OpenAICompatibleOptions {
  provider: string;
  type?: ProviderType;
  model: string;
  baseUrl: string;
  apiKey?: string;
  headers?: Record<string, string>;
  pricing?: Record<string, ModelPricing>;
  /** Injected fetch (tests). */
  fetch?: FetchLike;
  /** Use `response_format: json_schema` (OpenAI, OpenRouter, vLLM). Set false for servers that reject it — the schema is then put in the prompt. */
  structuredOutputs?: boolean;
  defaultMaxTokens?: number;
  timeoutMs?: number;
}

interface ChatCompletion {
  choices?: { message?: { content?: string | null; refusal?: string | null }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number; prompt_tokens_details?: { cached_tokens?: number }; cache_read_input_tokens?: number };
  error?: { message?: string; code?: number | string };
}

/**
 * `POST {baseUrl}/chat/completions` — OpenRouter (`https://openrouter.ai/api/v1`), OpenCode Zen (`https://opencode.ai/zen/v1`),
 * vLLM/Ollama/LM Studio or anything else that speaks the OpenAI chat API. OpenRouter returns `usage.cost` when asked.
 */
export class OpenAICompatibleClient implements LlmClient {
  readonly type: string;
  readonly provider: string;
  readonly model: string;
  private readonly fetchImpl: FetchLike;

  constructor(private readonly opts: OpenAICompatibleOptions) {
    this.provider = opts.provider;
    this.model = opts.model;
    this.type = opts.type ?? "openai-compatible";
    this.fetchImpl = opts.fetch ?? ((url, init) => fetch(url, init));
  }

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    const structured = this.opts.structuredOutputs ?? true;
    const messages: { role: string; content: string }[] = [];
    const sys = systemText(req.system);
    if (sys) messages.push({ role: "system", content: sys });
    for (const m of req.messages) messages.push({ role: m.role, content: m.content });
    if (req.json && !structured) {
      const last = messages[messages.length - 1];
      if (last && last.role === "user") last.content += jsonInstruction(req.json);
      else messages.push({ role: "user", content: jsonInstruction(req.json).trim() });
    }
    const body: Record<string, unknown> = {
      model: this.model,
      messages,
      max_tokens: req.maxTokens ?? this.opts.defaultMaxTokens ?? 4096,
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      ...(req.json && structured ? { response_format: { type: "json_schema", json_schema: { name: "result", schema: req.json } } } : {}),
    };
    if (this.type === "openrouter") body.usage = { include: true };
    const headers: Record<string, string> = { "Content-Type": "application/json", ...(this.opts.headers ?? {}) };
    if (this.opts.apiKey) headers.Authorization = `Bearer ${this.opts.apiKey}`;
    const url = `${this.opts.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.opts.timeoutMs ?? 120_000);
    const onAbort = () => controller.abort();
    req.signal?.addEventListener("abort", onAbort);
    let status = 0;
    let raw = "";
    try {
      const res = await this.fetchImpl(url, { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal });
      status = res.status;
      raw = await res.text();
      if (!res.ok) throw httpError(this.provider, status, raw);
    } catch (err) {
      if (err instanceof LlmError) throw err;
      if (controller.signal.aborted) throw new LlmError(req.signal?.aborted ? "network" : "timeout", `${this.provider}: request ${req.signal?.aborted ? "aborted" : `timed out after ${this.opts.timeoutMs ?? 120_000}ms`}`);
      throw new LlmError("network", `${this.provider}: cannot reach ${url} — ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      clearTimeout(timer);
      req.signal?.removeEventListener("abort", onAbort);
    }
    let data: ChatCompletion;
    try {
      data = JSON.parse(raw) as ChatCompletion;
    } catch {
      throw new LlmError("api", `${this.provider}: non-JSON response (${status}) — ${raw.slice(0, 200)}`, status);
    }
    if (data.error?.message) throw new LlmError("api", `${this.provider}: ${data.error.message}`, status);
    const choice = data.choices?.[0];
    const text = (choice?.message?.content ?? "").trim();
    const usage: Usage = { input: data.usage?.prompt_tokens ?? 0, output: data.usage?.completion_tokens ?? 0 };
    const cached = data.usage?.prompt_tokens_details?.cached_tokens ?? data.usage?.cache_read_input_tokens;
    if (cached) usage.cacheRead = cached;
    if (typeof data.usage?.cost === "number") usage.cost = data.usage.cost;
    else {
      const cost = computeCost(usage, this.opts.pricing, this.model);
      if (cost !== undefined) usage.cost = cost;
    }
    const result: CompleteResult = { text, usage, provider: this.provider, model: this.model, stopReason: "end_turn", durationMs: Date.now() - started };
    if (choice?.message?.refusal) {
      result.stopReason = "refusal";
      result.stopDetail = choice.message.refusal;
    } else if (choice?.finish_reason === "length") {
      result.stopReason = "max_tokens";
      result.stopDetail = `output truncated at max_tokens=${String(body.max_tokens)}`;
    } else if (choice?.finish_reason === "content_filter") {
      result.stopReason = "refusal";
      result.stopDetail = "content_filter";
    }
    if (req.json && result.stopReason === "end_turn") result.json = extractJson(text);
    return result;
  }
}

function httpError(provider: string, status: number, raw: string): LlmError {
  let message = raw.slice(0, 300);
  try {
    const j = JSON.parse(raw) as { error?: { message?: string } | string; message?: string };
    message = (typeof j.error === "string" ? j.error : j.error?.message) ?? j.message ?? message;
  } catch {
    /* keep raw */
  }
  if (status === 401) return new LlmError("auth", `${provider}: rejected the credentials (401) — ${message}`, 401);
  if (status === 403) return new LlmError("forbidden", `${provider}: permission denied (403) — ${message}`, 403);
  if (status === 404) return new LlmError("model-not-found", `${provider}: not found (404) — check the model id / baseUrl: ${message}`, 404);
  if (status === 429) return new LlmError("rate-limit", `${provider}: rate limited (429) — ${message}`, 429);
  if (status === 400 || status === 422) return new LlmError("bad-request", `${provider}: bad request (${status}) — ${message}`, status);
  return new LlmError("api", `${provider}: HTTP ${status} — ${message}`, status);
}
