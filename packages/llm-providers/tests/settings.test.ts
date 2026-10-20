import path from "node:path";
import { describe, expect, it } from "vitest";
import { OPENROUTER_BASE_URL, SettingsValidationError, TOOL_SPECS, configHome, defaultUsageLogPath, expandHome, parseSettings, projectSettingsPath, serializeSettings, userSettingsPath, validateSettings } from "../src/settings.js";

describe("settings validation", () => {
  it("accepts a full file and normalises baseUrl", () => {
    const s = parseSettings(`
version: 1
extends: ~/.config/opencode-atlas/providers.yaml
providers:
  - id: my-router
    type: openai-compatible
    baseUrl: https://example.com/v1/
    credential: { kind: env, name: MY_KEY }
    defaultModel: foo/bar
    headers: { X-Title: atlas }
    pricing: { "foo/bar": { input: 3, output: 15 } }
roles:
  enrich: { provider: my-router, model: foo/baz, maxTokens: 2000, temperature: 0 }
usage: { logFile: ./usage.jsonl }
`);
    expect(s.extends).toBe("~/.config/opencode-atlas/providers.yaml");
    expect(s.providers?.[0]).toEqual({ id: "my-router", type: "openai-compatible", baseUrl: "https://example.com/v1", credential: { kind: "env", name: "MY_KEY" }, defaultModel: "foo/bar", headers: { "X-Title": "atlas" }, pricing: { "foo/bar": { input: 3, output: 15 } } });
    expect(s.roles?.enrich).toEqual({ provider: "my-router", model: "foo/baz", maxTokens: 2000, temperature: 0 });
    expect(s.usage).toEqual({ logFile: "./usage.jsonl" });
  });

  it("reports precise paths for mistakes", () => {
    expect(() => validateSettings({ version: 2 })).toThrow(/unsupported version 2/);
    expect(() => validateSettings({ providers: [{ id: "x", type: "nope", credential: { kind: "env", name: "A" } }] })).toThrow(/providers\[0\]\.type/);
    expect(() => validateSettings({ providers: [{ id: "x", type: "anthropic", credential: { kind: "env" } }] })).toThrow(/kind "env" needs "name"/);
    expect(() => validateSettings({ providers: [{ id: "x", type: "openai-compatible", credential: { kind: "env", name: "A" } }] })).toThrow(/needs baseUrl/);
    expect(() => validateSettings({ providers: [{ id: "x", type: "harness", credential: { kind: "env", name: "A" } }] })).toThrow(/needs credential.kind "harness"/);
    expect(() => validateSettings({ providers: [{ id: "a", type: "anthropic", credential: { kind: "env", name: "A" } }, { id: "a", type: "anthropic", credential: { kind: "env", name: "B" } }] })).toThrow(/duplicate id "a"/);
    expect(() => validateSettings({ roles: { banana: { provider: "x" } } })).toThrow(/roles\.banana: unknown role/);
    expect(() => validateSettings({ roles: { judge: { model: "x" } } })).toThrow(/roles\.judge\.provider is required/);
    expect(() => parseSettings("providers: [", "f.yaml")).toThrow(SettingsValidationError);
    expect(() => parseSettings("providers: [", "f.yaml")).toThrow(/^f\.yaml: invalid YAML/);
    expect(() => validateSettings({ providers: [{ id: "x", type: "anthropic", credential: { kind: "harness", harness: "vim" } }] })).toThrow(/harness must be one of/);
    expect(() => validateSettings({ providers: [{ id: "x", type: "anthropic", credential: { kind: "inline", value: "sk-…abcd" } }] })).toThrow(/looks masked or corrupted/);
    expect(() => validateSettings({ providers: [{ id: "x", type: "anthropic", credential: { kind: "inline", value: "sk-ok-0123456789" } }] })).not.toThrow();
  });

  it("empty / null documents are valid empty layers", () => {
    expect(parseSettings("")).toEqual({});
    expect(parseSettings("# just a comment\n")).toEqual({});
  });

  it("serialize → parse round trip", () => {
    const input = { providers: [{ id: "r", type: "openrouter" as const, baseUrl: OPENROUTER_BASE_URL, credential: { kind: "env" as const, name: "OPENROUTER_API_KEY" } }], roles: { judge: { provider: "r", model: "anthropic/claude-sonnet-4.5" } } };
    const text = serializeSettings(input);
    expect(text).toMatch(/^version: 1\n/);
    expect(parseSettings(text)).toEqual({ version: 1, ...input });
  });

  it("built-in defaults are valid and differ per tool", () => {
    for (const spec of Object.values(TOOL_SPECS)) expect(() => validateSettings(spec.defaults)).not.toThrow();
    expect(TOOL_SPECS.atlas.roles).toEqual(["enrich", "group-suggest"]);
    expect(TOOL_SPECS["agent-eval"].roles).toEqual(["runner", "judge", "generate", "optimize"]);
    expect(TOOL_SPECS.atlas.defaults.roles.enrich?.provider).toBe("opencode"); // D-13: no API key needed by default
    expect(TOOL_SPECS.atlas.defaults.roles["group-suggest"]?.provider).toBe("opencode");
    expect(TOOL_SPECS["agent-eval"].defaults.roles.judge?.provider).toBe("opencode");
  });

  it("paths: user file under ~/.config/<tool>, project file under the tool's dot-dir, XDG override, ~ expansion", () => {
    const env = { XDG_CONFIG_HOME: "/x/cfg" };
    expect(configHome(env)).toBe(path.resolve("/x/cfg"));
    expect(userSettingsPath("atlas", env)).toBe(path.join(path.resolve("/x/cfg"), "opencode-atlas", "atlas.llm.yaml"));
    expect(userSettingsPath("agent-eval", env)).toBe(path.join(path.resolve("/x/cfg"), "agent-eval", "agent-eval.llm.yaml"));
    expect(projectSettingsPath("atlas", "/p")).toBe(path.join(path.resolve("/p"), ".opencode-atlas", "atlas.llm.yaml"));
    expect(projectSettingsPath("agent-eval", "/p")).toBe(path.join(path.resolve("/p"), ".agent-eval", "agent-eval.llm.yaml"));
    expect(defaultUsageLogPath(env)).toBe(path.join(path.resolve("/x/cfg"), "opencode-atlas", "usage.jsonl"));
    expect(defaultUsageLogPath({ LLM_USAGE_LOG: "/tmp/u.jsonl" })).toBe(path.resolve("/tmp/u.jsonl"));
    expect(expandHome("~/a/b", "/home/u")).toBe(path.join("/home/u", "a/b"));
    expect(expandHome("/abs", "/home/u")).toBe("/abs");
  });
});
