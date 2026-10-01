import { findExecutable, resolveCredential, type CredentialEnv } from "./credentials.js";
import type { FetchLike } from "./clients/openai-compatible.js";
import type { HarnessExec } from "./clients/harness.js";
import { LlmError } from "./clients/types.js";
import type { ResolvedProvider } from "./resolve.js";
import { ANTHROPIC_BASE_URL } from "./settings.js";

export interface ListModelsOptions extends CredentialEnv {
  fetch?: FetchLike;
  exec?: HarnessExec;
  executable?: string;
  timeoutMs?: number;
}

export interface ModelList {
  provider: string;
  models: string[];
  /** Where the list came from: API, `opencode models`, or a static list (claude-code has no listing command). */
  source: "api" | "harness" | "static";
  warning?: string;
}

/** Claude Code accepts aliases and full ids; there is no `claude models`, so this is the documented set. */
export const CLAUDE_CODE_MODELS = ["sonnet", "opus", "haiku", "claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-1", "claude-haiku-4-5"];

/**
 * Model ids for a provider: Anthropic `GET /v1/models`, OpenAI-compatible `GET /models`, opencode `opencode models`,
 * claude-code static. Harness listings include every provider OpenCode knows (`provider/model`).
 */
export async function listModels(provider: ResolvedProvider, options: ListModelsOptions = {}): Promise<ModelList> {
  const fetchImpl: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const ctx: CredentialEnv = { ...(options.env ? { env: options.env } : {}), ...(options.home ? { home: options.home } : {}), ...(options.which ? { which: options.which } : {}) };
  if (provider.type === "harness") {
    const harness = provider.credential.kind === "harness" ? provider.credential.harness : "opencode";
    if (harness === "claude-code") return { provider: provider.id, models: CLAUDE_CODE_MODELS, source: "static" };
    if (harness === "copilot") return { provider: provider.id, models: [], source: "static", warning: "copilot is a runner-only harness" };
    const env = options.env ?? process.env;
    const bin = options.executable ?? env.AGENT_EVAL_OPENCODE_BIN ?? findExecutable("opencode", env);
    if (!bin) throw new LlmError("no-credentials", "opencode binary not found on PATH");
    const exec = options.exec ?? (await import("./clients/harness.js")).defaultHarnessExec;
    const res = await exec(bin, ["models"], "", { cwd: process.cwd(), timeoutMs: options.timeoutMs ?? 60_000, env });
    if (res.code !== 0) throw new LlmError("harness", `opencode models exited ${String(res.code)}: ${res.stderr.slice(0, 300)}`);
    const models = res.stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^[a-z0-9][\w.-]*\/\S+$/i.test(l));
    return { provider: provider.id, models, source: "harness" };
  }
  const cred = resolveCredential(provider.credential, provider, ctx);
  if (!cred.key) throw new LlmError("no-credentials", `${provider.id}: no credential — ${cred.detail}`);
  if (provider.type === "anthropic") {
    const base = (provider.baseUrl ?? ANTHROPIC_BASE_URL).replace(/\/+$/, "");
    const models: string[] = [];
    let after: string | undefined;
    for (let page = 0; page < 10; page++) {
      const url = `${base}/v1/models?limit=100${after ? `&after_id=${encodeURIComponent(after)}` : ""}`;
      const res = await fetchImpl(url, { method: "GET", headers: { "x-api-key": cred.key, "anthropic-version": "2023-06-01", ...(provider.headers ?? {}) } });
      const text = await res.text();
      if (!res.ok) throw new LlmError(res.status === 401 ? "auth" : "api", `${provider.id}: GET /v1/models → ${res.status} ${text.slice(0, 200)}`, res.status);
      const data = JSON.parse(text) as { data?: { id: string }[]; has_more?: boolean; last_id?: string };
      for (const m of data.data ?? []) models.push(m.id);
      if (!data.has_more || !data.last_id) break;
      after = data.last_id;
    }
    return { provider: provider.id, models: models.sort(), source: "api" };
  }
  const base = (provider.baseUrl ?? "").replace(/\/+$/, "");
  if (!base) throw new LlmError("bad-request", `${provider.id}: baseUrl is not set`);
  const res = await fetchImpl(`${base}/models`, { method: "GET", headers: { Authorization: `Bearer ${cred.key}`, ...(provider.headers ?? {}) } });
  const text = await res.text();
  if (!res.ok) throw new LlmError(res.status === 401 ? "auth" : "api", `${provider.id}: GET /models → ${res.status} ${text.slice(0, 200)}`, res.status);
  const data = JSON.parse(text) as { data?: { id: string }[] } | { id: string }[];
  const rows = Array.isArray(data) ? data : (data.data ?? []);
  return { provider: provider.id, models: rows.map((m) => m.id).filter(Boolean).sort(), source: "api" };
}
