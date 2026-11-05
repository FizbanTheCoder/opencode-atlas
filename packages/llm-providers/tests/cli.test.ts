import os from "node:os";
import path from "node:path";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachProvidersCli, formatProviderList, parseCredentialSpec, publicView } from "../src/cli.js";
import { resolveSettings } from "../src/resolve.js";
import { recordUsage } from "../src/usage.js";

let tmp: string;
let project: string;
const saved: Record<string, string | undefined> = {};
const setEnv = (vars: Record<string, string>) => {
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
};

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "llm-cli-"));
  project = path.join(tmp, "proj");
  mkdirSync(project);
  setEnv({ XDG_CONFIG_HOME: path.join(tmp, "cfg"), LLM_USAGE_LOG: path.join(tmp, "usage.jsonl"), ANTHROPIC_API_KEY: "", OPENROUTER_API_KEY: "", ATLAS_LLM_PROVIDER: "", ATLAS_LLM_MODEL: "", ATLAS_MODEL: "" });
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(tmp, { recursive: true, force: true });
  process.exitCode = undefined;
});

function cli() {
  const log = vi.fn<(l: string) => void>();
  const error = vi.fn<(l: string) => void>();
  const program = new Command().exitOverride();
  attachProvidersCli(program, { tool: "atlas", projectRoot: () => project, log, error });
  const run = async (...args: string[]) => {
    await program.parseAsync(["node", "atlas", "providers", ...args]);
    return { out: log.mock.calls.map((c) => c[0]).join("\n"), err: error.mock.calls.map((c) => c[0]).join("\n") };
  };
  return { run, log, error };
}

describe("providers CLI (shared by atlas and agent-eval)", () => {
  it("list prints providers, roles and origins without any raw key; --json masks too", async () => {
    setEnv({ ANTHROPIC_API_KEY: "sk-ant-api03-SECRETSECRETSECRET1234" });
    const { out } = await cli().run("list");
    expect(out).toMatch(/atlas — LLM providers and roles/);
    expect(out).toMatch(/anthropic\s+anthropic\s+env \$ANTHROPIC_API_KEY sk-…1234\s+available\s+default\s+claude-sonnet-5-5/);
    expect(out).toMatch(/enrich\s+opencode\s+\(harness default\)\s+default/);
    expect(out).toMatch(/project file: .*atlas\.llm\.yaml  \(missing\)/);
    expect(out).not.toContain("SECRETSECRET");
    const { out: json } = await cli().run("list", "--json");
    expect(json).not.toContain("SECRETSECRET");
    const parsed = JSON.parse(json) as ReturnType<typeof publicView>;
    expect(parsed.providers.find((p) => p.id === "anthropic")).toMatchObject({ id: "anthropic", status: { masked: "sk-…1234" }, credentialLabel: "env $ANTHROPIC_API_KEY" });
  });

  it("set writes the project file and list shows the project origin; --scope user goes to ~/.config; unknown provider warns", async () => {
    const c = cli();
    const { out } = await c.run("set", "--role", "enrich", "--provider", "opencode", "--model", "opencode/gpt-5-nano");
    expect(out).toMatch(/enrich → opencode \/ opencode\/gpt-5-nano  written to .*\.opencode-atlas[\\/]atlas\.llm\.yaml/);
    const listed = await cli().run("list");
    expect(listed.out).toMatch(/enrich\s+opencode\s+opencode\/gpt-5-nano\s+project \(.*atlas\.llm\.yaml\)/);

    const u = await cli().run("set", "--scope", "user", "--role", "group-suggest", "--provider", "claude-code");
    expect(u.out).toContain(path.join(tmp, "cfg", "opencode-atlas", "atlas.llm.yaml"));
    const warned = cli();
    await warned.run("set", "--role", "enrich", "--provider", "ghost");
    expect(warned.error.mock.calls[0]![0]).toMatch(/provider "ghost" is not defined/);
    await expect(cli().run("set", "--role", "judge", "--provider", "x")).rejects.toThrow(/--role must be one of enrich, group-suggest/);
    await expect(cli().run("set", "--scope", "global", "--role", "enrich")).rejects.toThrow(/--scope/);
  });

  it("set --type defines a provider with a credential spec and can bind a role in one go", async () => {
    const { out } = await cli().run("set", "--type", "openai-compatible", "--provider", "lab", "--credential", "env:LAB_KEY", "--base-url", "http://lab/v1", "--default-model", "qwen", "--header", "X-Title=atlas", "--role", "enrich");
    expect(out).toMatch(/provider lab \(openai-compatible\) written to/);
    expect(out).toMatch(/enrich → lab \(provider default model\)/);
    const file = readFileSync(path.join(project, ".opencode-atlas", "atlas.llm.yaml"), "utf8");
    expect(file).toContain("id: lab");
    expect(file).toContain("X-Title: atlas");
    const r = resolveSettings({ tool: "atlas", projectRoot: project, which: () => undefined });
    expect(r.roles.enrich).toMatchObject({ provider: "lab", model: "qwen" });
    expect(parseCredentialSpec("harness:opencode")).toEqual({ kind: "harness", harness: "opencode" });
    expect(parseCredentialSpec("file:~/k")).toEqual({ kind: "file", path: "~/k" });
    expect(() => parseCredentialSpec("magic:x")).toThrow(/unknown kind/);
    expect(() => parseCredentialSpec("nocolon")).toThrow(/expected kind:value/);
  });

  it("doctor exits 1 on errors and prints levels", async () => {
    // roles bound to Anthropic without a key (the built-in default is the OpenCode harness since D-13, which depends on the machine)
    setEnv({ ATLAS_LLM_PROVIDER: "anthropic" });
    const { out } = await cli().run("doctor");
    expect(out).toMatch(/ERROR\s+\[anthropic\] used by enrich, group-suggest but no credential/);
    expect(process.exitCode).toBe(1);
  });

  it("usage summarises the log for this tool only (unless --all-tools)", async () => {
    const logFile = path.join(tmp, "usage.jsonl");
    recordUsage({ tool: "atlas", role: "enrich", provider: "anthropic", model: "m", caller: "atlas enrich", usage: { input: 100, output: 50, cost: 0.02 } }, { logFile });
    recordUsage({ tool: "agent-eval", role: "judge", provider: "opencode", model: "o/x", caller: "agent-eval run", usage: { input: 10, output: 5, cost: 0.001 } }, { logFile });
    const { out } = await cli().run("usage");
    expect(out).toMatch(/usage \(7 days, .*usage\.jsonl\): 1 calls, in 100 \/ out 50 tokens, \$0\.0200/);
    const { out: all } = await cli().run("usage", "--all-tools", "--days", "1");
    expect(all).toMatch(/2 calls, in 110 \/ out 55 tokens, \$0\.0210/);
    const { out: json } = await cli().run("usage", "--json");
    expect(JSON.parse(json)).toMatchObject({ total: { calls: 1 } });
  });

  it("test without credentials reports FAIL per provider and exits 1 — no network", async () => {
    const c = cli();
    const { err } = await c.run("test", "anthropic");
    expect(err).toMatch(/anthropic\s+FAIL\s+claude-sonnet-5-5\s+anthropic: \$ANTHROPIC_API_KEY \(not set\)/);
    expect(process.exitCode).toBe(1);
  });

  it("formatProviderList says that no settings file is needed when none exists (#58)", () => {
    const r = resolveSettings({ tool: "atlas", projectRoot: project, env: { XDG_CONFIG_HOME: path.join(tmp, "cfg") }, home: tmp, which: () => undefined });
    const text = formatProviderList(r);
    expect(text).toMatch(/nothing configured — roles use the built-in defaults \(OpenCode harness\)/);
    expect(text).toMatch(/atlas providers set --role enrich --provider anthropic --scope user/);
  });

  it("formatProviderList shows env-sourced keys and cli-origin roles", () => {
    const r = resolveSettings({ tool: "agent-eval", projectRoot: project, env: { XDG_CONFIG_HOME: path.join(tmp, "cfg"), AGENT_EVAL_LLM_OPENROUTER_API_KEY: "sk-or-v1-0123456789abcdef" }, home: tmp, which: () => undefined, cli: { roles: { judge: { provider: "openrouter" } } } });
    const text = formatProviderList(r);
    expect(text).toMatch(/openrouter\s+openrouter\s+env \$AGENT_EVAL_LLM_OPENROUTER_API_KEY sk-…cdef\s+available\s+default/);
    expect(text).toMatch(/\(key from AGENT_EVAL_LLM_OPENROUTER_API_KEY\)/);
    expect(text).toMatch(/judge\s+openrouter\s+anthropic\/claude-sonnet-4\.5\s+cli \(--provider\); model: default \(provider openrouter default\)/);
    expect(text).toMatch(/runner\s+opencode\s+\(harness default\)\s+default/);
  });
});
