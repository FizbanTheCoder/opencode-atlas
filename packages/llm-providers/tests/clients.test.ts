import path from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { AnthropicClient, describeAnthropicError } from "../src/clients/anthropic.js";
import { HarnessClient, parseClaudeResult, parseOpenCodeRun, type HarnessExec } from "../src/clients/harness.js";
import { OpenAICompatibleClient, type FetchLike } from "../src/clients/openai-compatible.js";
import { LlmError, extractJson } from "../src/clients/types.js";
import { createClient, createClientFor, testProvider, withUsageLog } from "../src/client-factory.js";
import { resolveSettings } from "../src/resolve.js";
import { UsageRecorder } from "../src/usage.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => readFileSync(path.join(here, "fixtures", name), "utf8");
const schema = { type: "object", properties: { answer: { type: "string" } }, required: ["answer"] };

function fakeSdk(reply: Partial<Anthropic.Message> | Error) {
  const create = vi.fn(async (_params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> => {
    if (reply instanceof Error) throw reply;
    return {
      id: "msg_test",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-5-5",
      content: [{ type: "text", text: '{"answer":"42"}', citations: null }],
      stop_reason: "end_turn",
      stop_sequence: null,
      stop_details: null,
      usage: { input_tokens: 120, output_tokens: 40, cache_creation_input_tokens: 100, cache_read_input_tokens: 0, cache_creation: null, server_tool_use: null, service_tier: null },
      ...reply,
    } as Anthropic.Message;
  });
  return { sdk: { messages: { create } } as unknown as Anthropic, create };
}

describe("AnthropicClient", () => {
  it("sends system blocks (cache breakpoint), structured output + effort; parses json and usage", async () => {
    const { sdk, create } = fakeSdk({});
    const c = new AnthropicClient({ model: "claude-sonnet-5-5", sdk, pricing: { "claude-sonnet-5-5": { input: 3, output: 15 } } });
    const r = await c.complete({ system: [{ text: "sys" }, { text: "entities", cache: true }], messages: [{ role: "user", content: "q" }], json: schema, effort: "low", maxTokens: 500 });
    expect(r).toMatchObject({ text: '{"answer":"42"}', json: { answer: "42" }, stopReason: "end_turn", provider: "anthropic", model: "claude-sonnet-5-5" });
    expect(r.usage).toEqual({ input: 120, output: 40, cacheRead: 0, cacheWrite: 100, cost: expect.closeTo((120 * 3 + 40 * 15 + 100 * 3.75) / 1e6, 8) });
    const req = create.mock.calls[0]![0] as Anthropic.MessageCreateParamsNonStreaming;
    expect(req.system).toEqual([{ type: "text", text: "sys" }, { type: "text", text: "entities", cache_control: { type: "ephemeral" } }]);
    expect(req.output_config).toEqual({ format: { type: "json_schema", schema }, effort: "low" });
    expect(req.max_tokens).toBe(500);
    expect(req.messages).toEqual([{ role: "user", content: "q" }]);
  });

  it("omits effort for haiku and output_config when nothing structured is requested; no cost without pricing", async () => {
    const { sdk, create } = fakeSdk({});
    const r = await new AnthropicClient({ model: "claude-haiku-4-5", sdk }).complete({ messages: [{ role: "user", content: "q" }], effort: "low" });
    expect((create.mock.calls[0]![0] as Anthropic.MessageCreateParamsNonStreaming).output_config).toBeUndefined();
    expect(r.usage.cost).toBeUndefined();
    expect(r.json).toBeUndefined();
  });

  it("refusal / max_tokens become stop reasons, not exceptions", async () => {
    const refused = await new AnthropicClient({ model: "m", sdk: fakeSdk({ stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber", explanation: "" } as Anthropic.RefusalStopDetails }).sdk }).complete({ messages: [{ role: "user", content: "q" }] });
    expect(refused).toMatchObject({ stopReason: "refusal", stopDetail: "cyber" });
    const truncated = await new AnthropicClient({ model: "m", sdk: fakeSdk({ stop_reason: "max_tokens" }).sdk }).complete({ messages: [{ role: "user", content: "q" }], maxTokens: 10 });
    expect(truncated).toMatchObject({ stopReason: "max_tokens", stopDetail: "output truncated at max_tokens=10" });
  });

  it("maps SDK errors to LlmError kinds (auth/model fatal, rate limit not)", async () => {
    const auth = new Anthropic.AuthenticationError(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, "invalid x-api-key", new Headers());
    await expect(new AnthropicClient({ model: "m", sdk: fakeSdk(auth).sdk }).complete({ messages: [] })).rejects.toMatchObject({ kind: "auth", fatal: true, status: 401 });
    const rate = describeAnthropicError(new Anthropic.RateLimitError(429, {}, "slow", new Headers())) as LlmError;
    expect(rate).toMatchObject({ kind: "rate-limit", fatal: false });
    const nf = describeAnthropicError(new Anthropic.NotFoundError(404, {}, "model: nope", new Headers())) as LlmError;
    expect(nf.kind).toBe("model-not-found");
    const noCreds = describeAnthropicError(new Error("Could not resolve authentication method. Expected one of apiKey, authToken, credentials, config, or profile to be set.")) as LlmError;
    expect(noCreds).toMatchObject({ kind: "no-credentials" });
    expect(noCreds.message).toMatch(/ANTHROPIC_API_KEY/);
  });
});

function fakeFetch(status: number, body: unknown) {
  const calls: { url: string; init: Parameters<FetchLike>[1] }[] = [];
  const f: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) };
  };
  return { fetch: f, calls };
}

describe("OpenAICompatibleClient", () => {
  it("OpenRouter: bearer + custom headers, usage.include, response_format json_schema, cost from usage", async () => {
    const { fetch, calls } = fakeFetch(200, { choices: [{ message: { content: '```json\n{"answer":"42"}\n```' }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.00042, prompt_tokens_details: { cached_tokens: 4 } } });
    const c = new OpenAICompatibleClient({ provider: "openrouter", type: "openrouter", model: "anthropic/claude-sonnet-4.5", baseUrl: "https://openrouter.ai/api/v1/", apiKey: "sk-or-0123456789abcdef", headers: { "X-Title": "atlas" }, fetch });
    const r = await c.complete({ system: "sys", messages: [{ role: "user", content: "q" }], json: schema, maxTokens: 100, temperature: 0 });
    expect(r).toMatchObject({ text: '```json\n{"answer":"42"}\n```', json: { answer: "42" }, usage: { input: 10, output: 5, cacheRead: 4, cost: 0.00042 }, stopReason: "end_turn", provider: "openrouter" });
    expect(calls[0]!.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(calls[0]!.init.headers).toMatchObject({ Authorization: "Bearer sk-or-0123456789abcdef", "X-Title": "atlas", "Content-Type": "application/json" });
    const body = JSON.parse(calls[0]!.init.body!) as Record<string, unknown>;
    expect(body).toMatchObject({ model: "anthropic/claude-sonnet-4.5", max_tokens: 100, temperature: 0, usage: { include: true }, response_format: { type: "json_schema", json_schema: { name: "result", schema } } });
    expect(body.messages).toEqual([{ role: "system", content: "sys" }, { role: "user", content: "q" }]);
  });

  it("structuredOutputs: false puts the schema into the prompt; pricing computes cost when the API gives none", async () => {
    const { fetch, calls } = fakeFetch(200, { choices: [{ message: { content: 'Sure: {"answer":"x"}' } }], usage: { prompt_tokens: 1000, completion_tokens: 1000 } });
    const c = new OpenAICompatibleClient({ provider: "local", model: "m", baseUrl: "http://localhost:11434/v1", fetch, structuredOutputs: false, pricing: { "*": { input: 1, output: 2 } } });
    const r = await c.complete({ messages: [{ role: "user", content: "q" }], json: schema });
    const body = JSON.parse(calls[0]!.init.body!) as { messages: { content: string }[]; response_format?: unknown };
    expect(body.response_format).toBeUndefined();
    expect(body.messages[0]!.content).toMatch(/matches this JSON schema/);
    expect(calls[0]!.init.headers).not.toHaveProperty("Authorization");
    expect(r.json).toEqual({ answer: "x" });
    expect(r.usage.cost).toBeCloseTo(0.003, 8);
  });

  it("HTTP errors → LlmError with status-based kinds; length → max_tokens; non-JSON → api", async () => {
    const mk = (status: number, body: unknown) => new OpenAICompatibleClient({ provider: "p", model: "m", baseUrl: "http://x/v1", apiKey: "k", fetch: fakeFetch(status, body).fetch });
    await expect(mk(401, { error: { message: "bad key" } }).complete({ messages: [] })).rejects.toMatchObject({ kind: "auth", status: 401, message: expect.stringContaining("bad key") });
    await expect(mk(404, "nope").complete({ messages: [] })).rejects.toMatchObject({ kind: "model-not-found" });
    await expect(mk(429, {}).complete({ messages: [] })).rejects.toMatchObject({ kind: "rate-limit", fatal: false });
    await expect(mk(500, "boom").complete({ messages: [] })).rejects.toMatchObject({ kind: "api", status: 500 });
    await expect(mk(200, "<html>").complete({ messages: [] })).rejects.toMatchObject({ kind: "api" });
    expect(await mk(200, { choices: [{ message: { content: "partial" }, finish_reason: "length" }] }).complete({ messages: [], maxTokens: 5 })).toMatchObject({ stopReason: "max_tokens", stopDetail: "output truncated at max_tokens=5" });
    const net = new OpenAICompatibleClient({ provider: "p", model: "m", baseUrl: "http://x/v1", fetch: async () => { throw new Error("ECONNREFUSED"); } });
    await expect(net.complete({ messages: [] })).rejects.toMatchObject({ kind: "network", message: expect.stringContaining("ECONNREFUSED") });
  });
});

describe("HarnessClient", () => {
  it("parses a recorded `opencode run --format json` stream: last message text, Σ tokens, cost", () => {
    const p = parseOpenCodeRun(fixture("opencode-run.jsonl"));
    expect(p).toEqual({ text: "pong", usage: { input: 13836, output: 24, cacheRead: 0, cacheWrite: 0, cost: 0.000727 } });
  });

  it("multi-step stream: only the final assistant message is the answer, usage is summed; error events are surfaced", () => {
    const lines = [
      { type: "text", part: { type: "text", messageID: "m1", text: "Using a skill first." } },
      { type: "tool_use", part: { type: "tool", tool: "skill" } },
      { type: "step_finish", part: { type: "step-finish", reason: "tool-calls", tokens: { input: 100, output: 10, cache: { read: 0, write: 0 } }, cost: 0.001 } },
      { type: "text", part: { type: "text", messageID: "m2", text: "Here you go:" } },
      { type: "text", part: { type: "text", messageID: "m2", text: '{"answer":"42"}' } },
      { type: "step_finish", part: { type: "step-finish", reason: "stop", tokens: { input: 50, output: 20, cache: { read: 80, write: 0 } }, cost: 0.0005 } },
    ];
    const p = parseOpenCodeRun(lines.map((l) => JSON.stringify(l)).join("\n"));
    expect(p.text).toBe('Here you go:\n{"answer":"42"}');
    expect(p.usage).toEqual({ input: 150, output: 30, cacheRead: 80, cacheWrite: 0, cost: 0.0015 });
    const err = parseOpenCodeRun(JSON.stringify({ type: "error", error: { name: "ProviderAuthError", data: { message: "not logged in" } } }));
    expect(err).toMatchObject({ text: "", error: "ProviderAuthError: not logged in" });
    expect(err.usage.cost).toBeUndefined();
  });

  it("parses a recorded `claude -p --output-format json` result", () => {
    const p = parseClaudeResult(fixture("claude-p.json"));
    expect(p).toEqual({ text: "pong", usage: { input: 10, output: 46, cacheRead: 18091, cacheWrite: 8913, cost: 0.019875100000000003 }, model: "claude-haiku-4-5-20251001" });
    expect(parseClaudeResult('{"type":"result","subtype":"error_during_execution","is_error":true,"result":"Not logged in"}')).toMatchObject({ error: "Not logged in" });
    expect(parseClaudeResult("garbage").error).toMatch(/unparseable/);
  });

  it("opencode: argv (run --format json --model, cwd instead of --dir), prompt on stdin with system + schema; result from the fixture", async () => {
    const exec = vi.fn<HarnessExec>(async () => ({ code: 0, stdout: fixture("opencode-run.jsonl"), stderr: "", timedOut: false }));
    const c = new HarnessClient({ harness: "opencode", model: "opencode/gpt-5-nano", executable: "/bin/opencode", cwd: "/scratch", exec, env: {} });
    const r = await c.complete({ system: "be terse", messages: [{ role: "user", content: "say pong" }], json: schema });
    expect(exec).toHaveBeenCalledTimes(1);
    const [file, args, stdin, opts] = exec.mock.calls[0]!;
    expect(file).toBe("/bin/opencode");
    expect(args).toEqual(["run", "--format", "json", "--model", "opencode/gpt-5-nano"]);
    expect(stdin).toMatch(/Do not use any tools/);
    expect(stdin).toMatch(/<system>\nbe terse\n<\/system>/);
    expect(stdin).toMatch(/say pong/);
    expect(stdin).toMatch(/JSON schema/);
    expect(opts.cwd).toBe("/scratch");
    expect(r).toMatchObject({ text: "pong", provider: "opencode", model: "opencode/gpt-5-nano", stopReason: "end_turn", usage: { input: 13836, output: 24, cost: 0.000727 } });
    expect(r.json).toBeUndefined(); // "pong" is not JSON — caller decides
  });

  it("opencode v2: effort becomes model#variant (no --variant)", async () => {
    const exec = vi.fn<HarnessExec>(async () => ({ code: 0, stdout: fixture("opencode-run.jsonl"), stderr: "", timedOut: false }));
    const c = new HarnessClient({ harness: "opencode", model: "opencode/gpt-5-nano", executable: "/bin/opencode", cwd: "/scratch", exec, env: { AGENT_EVAL_OPENCODE_MAJOR: "2" } });
    await c.complete({ messages: [{ role: "user", content: "hi" }], effort: "high" });
    expect(exec.mock.calls[0]![1]).toEqual(["run", "--format", "json", "--model", "opencode/gpt-5-nano#high"]);
  });

  it("claude-code: `-p --output-format json --model`, nested-session env vars stripped; failures become LlmError", async () => {
    const exec = vi.fn<HarnessExec>(async () => ({ code: 0, stdout: fixture("claude-p.json"), stderr: "", timedOut: false }));
    const c = new HarnessClient({ harness: "claude-code", model: "haiku", executable: "/bin/claude", exec, env: { CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "cli", PATH: "/bin" } });
    const r = await c.complete({ messages: [{ role: "user", content: "say pong" }] });
    const [, args, , opts] = exec.mock.calls[0]!;
    expect(args).toEqual(["-p", "--output-format", "json", "--model", "haiku"]);
    expect(opts.env).toEqual({ PATH: "/bin" });
    expect(r).toMatchObject({ text: "pong", model: "claude-haiku-4-5-20251001", usage: { cost: 0.019875100000000003 } });

    const failing = new HarnessClient({ harness: "claude-code", model: "", executable: "/bin/claude", exec: async () => ({ code: 1, stdout: "", stderr: "Not logged in · run claude login", timedOut: false }) });
    await expect(failing.complete({ messages: [] })).rejects.toMatchObject({ kind: "auth", message: expect.stringContaining("Not logged in") });
    const hung = new HarnessClient({ harness: "opencode", model: "", executable: "/bin/opencode", timeoutMs: 5, exec: async () => ({ code: null, stdout: "", stderr: "", timedOut: true }) });
    await expect(hung.complete({ messages: [] })).rejects.toMatchObject({ kind: "timeout" });
    expect(() => new HarnessClient({ harness: "copilot", model: "" })).toThrow(/runner/);
    expect(() => new HarnessClient({ harness: "opencode", model: "", env: { PATH: "" } }).complete({ messages: [] })).rejects.toMatchObject({ kind: "no-credentials" });
  });
});

describe("extractJson", () => {
  it("handles fences, prose and arrays", () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Sure! {"a":{"b":[1,2]}} done')).toEqual({ a: { b: [1, 2] } });
    expect(extractJson("[1,2]")).toEqual([1, 2]);
    expect(extractJson("nothing here")).toBeUndefined();
    expect(extractJson("")).toBeUndefined();
  });
});

describe("createClient / testProvider", () => {
  const env = { XDG_CONFIG_HOME: "/nonexistent", OPENROUTER_API_KEY: "sk-or-0123456789abcdef" };
  const ctx = { env, home: "/nonexistent", which: (b: string) => (b === "opencode" ? "/bin/opencode" : undefined) };
  const settings = () => resolveSettings({ tool: "atlas", projectRoot: process.cwd(), ...ctx, userFile: "/nonexistent/u.yaml", projectFile: "/nonexistent/p.yaml", cli: { roles: { enrich: { provider: "openrouter", model: "x/y" } } } });

  it("builds the client for the role's provider, applies maxTokens/temperature defaults and logs usage", async () => {
    const { fetch, calls } = fakeFetch(200, { choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 3, completion_tokens: 1, cost: 0.0001 } });
    const r = settings();
    r.roles.enrich.maxTokens = 77;
    const client = createClient("enrich", r, { ...ctx, fetch, usage: { caller: "test", options: { disabled: true } } });
    expect(client).toMatchObject({ provider: "openrouter", model: "x/y", type: "openrouter" });
    const res = await client.complete({ messages: [{ role: "user", content: "q" }] });
    expect(JSON.parse(calls[0]!.init.body!)).toMatchObject({ max_tokens: 77 });
    expect(res.usage.cost).toBe(0.0001);
    const rec = (client as unknown as { recorder: UsageRecorder }).recorder;
    expect(rec.calls).toBe(1);
    expect(rec.records[0]).toMatchObject({ tool: "atlas", role: "enrich", caller: "test", provider: "openrouter", model: "x/y", costSource: "provider", usage: { cost: 0.0001 } });
  });

  it("missing credential → LlmError no-credentials before any request; harness provider → HarnessClient", () => {
    const r = settings();
    expect(() => createClientFor(r.providers.find((p) => p.id === "anthropic")!, "m", ctx)).toThrow(/ANTHROPIC_API_KEY/);
    expect(() => createClientFor(r.providers.find((p) => p.id === "opencode")!, "opencode/x", ctx)).toThrow(/auth.json/); // binary found but no auth.json in the fake home
    expect(() => createClientFor(r.providers.find((p) => p.id === "claude-code")!, "sonnet", ctx)).toThrow(LlmError);
    const authHome = mkdtempSync(path.join(os.tmpdir(), "llm-auth-"));
    mkdirSync(path.join(authHome, ".local", "share", "opencode"), { recursive: true });
    writeFileSync(path.join(authHome, ".local", "share", "opencode", "auth.json"), JSON.stringify({ opencode: { type: "api", key: "sk-zen-0123456789abcdef" } }));
    const harness = createClientFor(r.providers.find((p) => p.id === "opencode")!, "opencode/x", { ...ctx, home: authHome });
    expect(harness).toMatchObject({ type: "harness", provider: "opencode", model: "opencode/x" });
    rmSync(authHome, { recursive: true, force: true });
  });

  it("testProvider reports ok/latency/usage or the error without throwing", async () => {
    const r = settings();
    const ok = await testProvider(r, "openrouter", { ...ctx, fetch: fakeFetch(200, { choices: [{ message: { content: "pong" } }], usage: { prompt_tokens: 3, completion_tokens: 1 } }).fetch, usage: { caller: "t", options: { disabled: true } } });
    expect(ok).toMatchObject({ ok: true, provider: "openrouter", model: "anthropic/claude-sonnet-4.5", text: "pong", usage: { input: 3, output: 1 } });
    const bad = await testProvider(r, "anthropic", { ...ctx, usage: { caller: "t", options: { disabled: true } } });
    expect(bad).toMatchObject({ ok: false, errorKind: "no-credentials" });
    const http = await testProvider(r, "openrouter", { ...ctx, fetch: fakeFetch(401, { error: { message: "nope" } }).fetch, usage: { caller: "t", options: { disabled: true } } });
    expect(http).toMatchObject({ ok: false, errorKind: "auth" });
  });

  it("withUsageLog sums totals across calls", async () => {
    const recorder = new UsageRecorder({ tool: "agent-eval", role: "judge", caller: "t" }, { disabled: true });
    const inner = { provider: "p", model: "m", type: "x", complete: async () => ({ text: "", usage: { input: 2, output: 3, cost: 0.5 }, provider: "p", model: "m", stopReason: "end_turn" as const, durationMs: 1 }) };
    const c = withUsageLog(inner, recorder);
    await c.complete({ messages: [] });
    await c.complete({ messages: [] });
    expect(recorder.total).toEqual({ input: 4, output: 6, cacheRead: 0, cacheWrite: 0, cost: 1 });
  });
});
