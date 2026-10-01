import type Anthropic from "@anthropic-ai/sdk";
import { AnthropicClient } from "./clients/anthropic.js";
import { HarnessClient, type HarnessExec } from "./clients/harness.js";
import { OpenAICompatibleClient, type FetchLike } from "./clients/openai-compatible.js";
import { LlmError, type CompleteRequest, type CompleteResult, type LlmClient } from "./clients/types.js";
import { resolveCredential, type CredentialEnv } from "./credentials.js";
import { findProvider, type ResolvedProvider, type ResolvedSettings } from "./resolve.js";
import type { Role } from "./settings.js";
import { UsageRecorder, type RecordUsageOptions, type UsageRecord } from "./usage.js";

export interface CreateClientOptions extends CredentialEnv {
  /** Override the bound model. */
  model?: string;
  /** Test injection. */
  fetch?: FetchLike;
  exec?: HarnessExec;
  sdk?: Anthropic;
  /** Harness working directory (default: scratch dir). */
  cwd?: string;
  timeoutMs?: number;
  /** When set, every `complete()` is appended to the usage log with this caller/role. */
  usage?: { caller: string; role?: Role | string; project?: string; options?: RecordUsageOptions };
}

/** Builds the concrete client for a provider + model. Throws `LlmError("no-credentials")` when the key is missing. */
export function createClientFor(provider: ResolvedProvider, model: string, options: CreateClientOptions = {}): LlmClient {
  const ctx: CredentialEnv = { ...(options.env ? { env: options.env } : {}), ...(options.home ? { home: options.home } : {}), ...(options.which ? { which: options.which } : {}) };
  const cred = resolveCredential(provider.credential, provider, ctx);
  switch (provider.type) {
    case "harness": {
      if (provider.credential.kind !== "harness") throw new LlmError("bad-request", `${provider.id}: harness provider needs a harness credential`);
      if (!cred.available) throw new LlmError("no-credentials", `${provider.id}: ${cred.detail}`);
      return new HarnessClient({ provider: provider.id, harness: provider.credential.harness, model, ...(options.exec ? { exec: options.exec } : {}), ...(options.cwd ? { cwd: options.cwd } : {}), ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}), ...(options.env ? { env: options.env } : {}) });
    }
    case "anthropic": {
      if (!cred.key && !options.sdk) throw new LlmError("no-credentials", `${provider.id}: ${cred.detail}`);
      if (!model) throw new LlmError("model-not-found", `${provider.id}: no model configured (set roles.<role>.model or defaultModel)`);
      return new AnthropicClient({ provider: provider.id, model, ...(cred.key ? { apiKey: cred.key } : {}), ...(provider.baseUrl ? { baseUrl: provider.baseUrl } : {}), ...(provider.headers ? { headers: provider.headers } : {}), ...(provider.pricing ? { pricing: provider.pricing } : {}), ...(options.sdk ? { sdk: options.sdk } : {}) });
    }
    case "openrouter":
    case "opencode-zen":
    case "openai-compatible": {
      if (!cred.key) throw new LlmError("no-credentials", `${provider.id}: ${cred.detail}`);
      if (!model) throw new LlmError("model-not-found", `${provider.id}: no model configured (set roles.<role>.model or defaultModel)`);
      if (!provider.baseUrl) throw new LlmError("bad-request", `${provider.id}: baseUrl is not set`);
      return new OpenAICompatibleClient({ provider: provider.id, type: provider.type, model, baseUrl: provider.baseUrl, apiKey: cred.key, ...(provider.headers ? { headers: provider.headers } : {}), ...(provider.pricing ? { pricing: provider.pricing } : {}), ...(options.fetch ? { fetch: options.fetch } : {}), ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}) });
    }
  }
}

/** Client for a role of the resolved settings (`createClient("enrich")` in atlas, `createClient("judge")` in agent-eval). */
export function createClient(role: Role, resolved: ResolvedSettings, options: CreateClientOptions = {}): LlmClient {
  const binding = resolved.roles[role];
  if (!binding) throw new LlmError("bad-request", `${resolved.tool} has no role "${role}"`);
  const provider = findProvider(resolved, binding.provider);
  const model = options.model ?? binding.model;
  const client = createClientFor(provider, model, options);
  const withDefaults = binding.maxTokens !== undefined || binding.temperature !== undefined ? withRequestDefaults(client, binding) : client;
  if (!options.usage) return withDefaults;
  const recorder = new UsageRecorder({ tool: resolved.tool, role: options.usage.role ?? role, caller: options.usage.caller, ...(options.usage.project ? { project: options.usage.project } : {}) }, { logFile: resolved.usage.logFile, ...(options.usage.options ?? {}) });
  return withUsageLog(withDefaults, recorder);
}

function withRequestDefaults(client: LlmClient, binding: { maxTokens?: number; temperature?: number }): LlmClient {
  return {
    provider: client.provider,
    model: client.model,
    type: client.type,
    complete: (req: CompleteRequest) => client.complete({ ...(binding.maxTokens !== undefined ? { maxTokens: binding.maxTokens } : {}), ...(binding.temperature !== undefined ? { temperature: binding.temperature } : {}), ...req }),
  };
}

export interface LoggedLlmClient extends LlmClient {
  readonly recorder: UsageRecorder;
}

/** Wraps a client so each completion is appended to the usage log (and summed in `recorder.total`). */
export function withUsageLog(client: LlmClient, recorder: UsageRecorder): LoggedLlmClient {
  return {
    provider: client.provider,
    model: client.model,
    type: client.type,
    recorder,
    async complete(req: CompleteRequest): Promise<CompleteResult> {
      const result = await client.complete(req);
      const costSource: UsageRecord["costSource"] | undefined = result.usage.cost === undefined ? undefined : client.type === "anthropic" ? "pricing" : "provider";
      recorder.record({ provider: result.provider, model: result.model, usage: result.usage, durationMs: result.durationMs, ...(costSource ? { costSource } : {}) });
      return result;
    },
  };
}

export interface ProviderTestResult {
  provider: string;
  model: string;
  ok: boolean;
  latencyMs: number;
  text?: string;
  usage?: CompleteResult["usage"];
  error?: string;
  errorKind?: LlmError["kind"];
}

/** One cheap "ping" completion (`providers test`, dashboard Test button). Logged with caller `providers test`. */
export async function testProvider(resolved: ResolvedSettings, providerId: string, options: CreateClientOptions & { caller?: string } = {}): Promise<ProviderTestResult> {
  const provider = findProvider(resolved, providerId);
  const model = options.model ?? provider.defaultModel ?? "";
  const started = Date.now();
  try {
    const client = createClientFor(provider, model, options);
    const recorder = new UsageRecorder({ tool: resolved.tool, role: "test", caller: options.caller ?? "providers test" }, { logFile: resolved.usage.logFile, ...(options.usage?.options ?? {}) });
    const logged = withUsageLog(client, recorder);
    const res = await logged.complete({ messages: [{ role: "user", content: "Reply with exactly one word: pong" }], maxTokens: 16, temperature: 0 });
    const ok = res.stopReason === "end_turn" && res.text.length > 0;
    return { provider: provider.id, model: res.model, ok, latencyMs: Date.now() - started, text: res.text.slice(0, 100), usage: res.usage, ...(ok ? {} : { error: `stop ${res.stopReason}${res.stopDetail ? `: ${res.stopDetail}` : ""}` }) };
  } catch (err) {
    const e = err instanceof LlmError ? err : undefined;
    return { provider: provider.id, model, ok: false, latencyMs: Date.now() - started, error: err instanceof Error ? err.message : String(err), ...(e ? { errorKind: e.kind } : {}) };
  }
}
