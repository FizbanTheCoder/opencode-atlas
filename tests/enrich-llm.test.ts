import Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnthropicEnricher, DEFAULT_MODEL, NO_CREDENTIALS_MESSAGE, normalizeEnrichResult, type EnrichInput } from "../src/enrich/llm.js";
import { PROMPT_VERSION, RESULT_SCHEMA, buildUserMessage, formatKnownEntities } from "../src/enrich/prompt.js";

const input: EnrichInput = {
  nodeId: "agent:worker-a",
  kind: "agent",
  path: ".opencode/agents/worker-a.md",
  content: "You implement one task.\nWhen you finish, pass the diff to the reviewer.\n",
  known: { agents: [{ name: "reviewer" }, { name: "test-wizard/test-wizard-tagger", short: "test-wizard-tagger" }], skills: ["helper-tools"], commands: ["deploy"], stateFiles: [".opencode/state/plan.json"] },
};

/** Fake SDK client: records the request and returns a canned Message. No network. */
function fakeClient(reply: Partial<Anthropic.Message> | Error) {
  const create = vi.fn(async (_params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> => {
    if (reply instanceof Error) throw reply;
    return {
      id: "msg_test",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-5-5",
      content: [],
      stop_reason: "end_turn",
      stop_sequence: null,
      stop_details: null,
      usage: { input_tokens: 120, output_tokens: 40, cache_creation_input_tokens: 100, cache_read_input_tokens: 0, cache_creation: null, server_tool_use: null, service_tier: null },
      ...reply,
    } as Anthropic.Message;
  });
  return { client: { messages: { create } } as unknown as Anthropic, create };
}

afterEach(() => vi.unstubAllEnvs());

describe("normalizeEnrichResult", () => {
  it("drops malformed findings, clamps confidence, trims strings", () => {
    const r = normalizeEnrichResult({
      summary: "  Does things. ",
      group: "",
      groupConfidence: 0.9,
      findings: [
        { target: "reviewer", kind: "delegates-to", evidence: " quote ", confidence: 7 },
        { target: "reviewer", kind: "teleports-to", evidence: "q", confidence: 0.5 },
        { target: "", kind: "mentions", evidence: "q", confidence: 0.5 },
        "garbage",
        { target: "x", kind: "reads", confidence: "high" },
      ],
      checkpoints: ["ask", 3, ""],
      risks: null,
    });
    expect(r).toEqual({ summary: "Does things.", findings: [{ target: "reviewer", kind: "delegates-to", evidence: "quote", confidence: 1 }, { target: "x", kind: "reads", evidence: "", confidence: 0.5 }], checkpoints: ["ask"], risks: [] });
    expect(normalizeEnrichResult(null)).toEqual({ findings: [], checkpoints: [], risks: [] });
    expect(normalizeEnrichResult({ group: "gauge" })).toMatchObject({ group: "gauge", groupConfidence: 0.5 });
  });
});

describe("AnthropicEnricher", () => {
  it("sends a JSON-schema structured output request with the known entities in a cached system block and parses the reply", async () => {
    const { client, create } = fakeClient({ content: [{ type: "text", text: JSON.stringify({ summary: "Implements one task.", group: "", groupConfidence: 0, findings: [{ target: "reviewer", kind: "delegates-to", evidence: "pass the diff to the reviewer", confidence: 0.9 }], checkpoints: [], risks: [] }), citations: null }] });
    const e = new AnthropicEnricher({ model: "claude-sonnet-5-5", client });
    expect(e.promptVersion).toBe(PROMPT_VERSION);
    const result = await e.analyze(input);
    expect(result).toEqual({ summary: "Implements one task.", findings: [{ target: "reviewer", kind: "delegates-to", evidence: "pass the diff to the reviewer", confidence: 0.9 }], checkpoints: [], risks: [] });

    const req = create.mock.calls[0]![0];
    expect(req.model).toBe("claude-sonnet-5-5");
    expect(req.output_config).toEqual({ format: { type: "json_schema", schema: RESULT_SCHEMA }, effort: "low" });
    expect(req.max_tokens).toBeGreaterThanOrEqual(4096);
    const system = req.system as Anthropic.TextBlockParam[];
    expect(system[1]!.text).toBe(formatKnownEntities(input.known!));
    expect(system[1]!.text).toContain("test-wizard/test-wizard-tagger (short alias: test-wizard-tagger)");
    expect(system[1]!.cache_control).toEqual({ type: "ephemeral" });
    expect(req.messages).toEqual([{ role: "user", content: buildUserMessage(input) }]);
    expect((req.messages[0]!.content as string)).toContain(input.content);
    expect(e.usage).toEqual({ calls: 1, inputTokens: 120, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 100 });
  });

  it("omits effort for haiku models", async () => {
    const { client, create } = fakeClient({ content: [{ type: "text", text: "{}", citations: null }] });
    await new AnthropicEnricher({ model: "claude-haiku-4-5", client }).analyze(input);
    expect(create.mock.calls[0]![0].output_config).toEqual({ format: { type: "json_schema", schema: RESULT_SCHEMA } });
  });

  it("maps a refusal to an empty result with a risk note, and max_tokens / non-JSON to errors", async () => {
    const refused = new AnthropicEnricher({ client: fakeClient({ stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber", explanation: "" } as Anthropic.RefusalStopDetails }).client });
    expect(await refused.analyze(input)).toEqual({ findings: [], checkpoints: [], risks: ["LLM declined to analyse this file (cyber)"] });
    const truncated = new AnthropicEnricher({ client: fakeClient({ stop_reason: "max_tokens", content: [{ type: "text", text: "{", citations: null }] }).client, maxTokens: 500 });
    await expect(truncated.analyze(input)).rejects.toThrow(/truncated at max_tokens=500/);
    const junk = new AnthropicEnricher({ client: fakeClient({ content: [{ type: "text", text: "not json", citations: null }] }).client });
    await expect(junk.analyze(input)).rejects.toThrow(/non-JSON/);
  });

  it("translates SDK errors into actionable messages", async () => {
    const auth = new Anthropic.AuthenticationError(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, "invalid x-api-key", new Headers());
    await expect(new AnthropicEnricher({ client: fakeClient(auth).client }).analyze(input)).rejects.toThrow(/credentials \(401\).*ANTHROPIC_API_KEY/);
    const rate = new Anthropic.RateLimitError(429, {}, "slow down", new Headers());
    await expect(new AnthropicEnricher({ client: fakeClient(rate).client }).analyze(input)).rejects.toThrow(/rate limited \(429\).*--concurrency/);
    const notFound = new Anthropic.NotFoundError(404, {}, "model: nope", new Headers());
    await expect(new AnthropicEnricher({ client: fakeClient(notFound).client }).analyze(input)).rejects.toThrow(/model not found \(404\)/);
  });

  it("without credentials: construction succeeds; the SDK's auth-resolution error becomes a clear message on the first analyze()", async () => {
    vi.stubEnv("ATLAS_MODEL", "");
    expect(new AnthropicEnricher().model).toBe(DEFAULT_MODEL);
    // what the SDK throws (before any network I/O) when neither env vars nor an `ant auth login` profile exist
    const sdkError = new Error("Could not resolve authentication method. Expected one of apiKey, authToken, credentials, config, or profile to be set.");
    await expect(new AnthropicEnricher({ client: fakeClient(sdkError).client }).analyze(input)).rejects.toThrow(NO_CREDENTIALS_MESSAGE);
  });

  it("ATLAS_MODEL overrides the default, --model overrides ATLAS_MODEL", () => {
    vi.stubEnv("ATLAS_MODEL", "claude-opus-5-5");
    expect(new AnthropicEnricher().model).toBe("claude-opus-5-5");
    expect(new AnthropicEnricher({ model: "claude-haiku-4-5" }).model).toBe("claude-haiku-4-5");
  });
});
