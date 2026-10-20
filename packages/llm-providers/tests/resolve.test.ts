import os from "node:os";
import path from "node:path";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveSettings } from "../src/resolve.js";

let tmp: string;
let home: string;
let project: string;
const noBin = () => undefined;

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "llm-resolve-"));
  home = path.join(tmp, "home");
  project = path.join(tmp, "proj");
  mkdirSync(home, { recursive: true });
  mkdirSync(project, { recursive: true });
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const env = (extra: Record<string, string> = {}) => ({ XDG_CONFIG_HOME: path.join(home, ".config"), ...extra });
const write = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
};

describe("resolveSettings layers", () => {
  it("defaults only: every tool role is bound, origins are 'default', files reported as missing", () => {
    const r = resolveSettings({ tool: "atlas", projectRoot: project, env: env(), home, which: noBin });
    expect(r.files.user.exists).toBe(false);
    expect(r.files.project.exists).toBe(false);
    expect(r.files.user.path).toBe(path.join(home, ".config", "opencode-atlas", "atlas.llm.yaml"));
    expect(r.files.project.path).toBe(path.join(project, ".opencode-atlas", "atlas.llm.yaml"));
    expect(Object.keys(r.roles)).toEqual(["enrich", "group-suggest"]);
    // D-13: OpenCode harness by default (its own tokens, model chosen by OpenCode); Anthropic is one flag away
    expect(r.roles.enrich).toMatchObject({ provider: "opencode", model: "", origin: { layer: "default" } });
    expect(r.roles["group-suggest"]).toMatchObject({ provider: "opencode", origin: { layer: "default" } });
    expect(r.providers.map((p) => p.id)).toEqual(["opencode", "claude-code", "anthropic", "openrouter", "opencode-zen"]);
    expect(r.providers.find((p) => p.id === "anthropic")!.status).toMatchObject({ available: false, detail: "$ANTHROPIC_API_KEY (not set)" });
    expect(r.usage.logFile).toBe(path.join(home, ".config", "opencode-atlas", "usage.jsonl"));
    expect(r.warnings).toEqual([]);
  });

  it("user < project < env < cli, each remembered as origin; a provider switch drops the stale model", () => {
    write(path.join(home, ".config", "opencode-atlas", "atlas.llm.yaml"), `
providers:
  - { id: anthropic, type: anthropic, credential: { kind: env, name: MY_ANTHROPIC }, defaultModel: claude-opus-5-5 }
roles:
  enrich: { provider: anthropic, model: claude-haiku-4-5 }
  group-suggest: { provider: openrouter }
usage: { logFile: ~/usage-user.jsonl }
`);
    write(path.join(project, ".opencode-atlas", "atlas.llm.yaml"), `
roles:
  enrich: { provider: opencode }
`);
    const base = { tool: "atlas" as const, projectRoot: project, home, which: noBin };

    const userOnly = resolveSettings({ ...base, env: env(), projectFile: path.join(tmp, "nope.yaml") });
    expect(userOnly.providers.find((p) => p.id === "anthropic")).toMatchObject({ credential: { kind: "env", name: "MY_ANTHROPIC" }, defaultModel: "claude-opus-5-5", origin: { layer: "user" } });
    expect(userOnly.roles.enrich).toMatchObject({ provider: "anthropic", model: "claude-haiku-4-5", origin: { layer: "user", source: userOnly.files.user.path } });
    expect(userOnly.roles["group-suggest"]).toMatchObject({ provider: "openrouter", model: "anthropic/claude-sonnet-4.5", modelOrigin: { layer: "default", source: "provider openrouter default" } });
    expect(userOnly.usage).toEqual({ logFile: path.join(home, "usage-user.jsonl"), origin: { layer: "user", source: userOnly.files.user.path } });

    const withProject = resolveSettings({ ...base, env: env() });
    expect(withProject.roles.enrich).toMatchObject({ provider: "opencode", model: "", origin: { layer: "project" } });

    const withEnv = resolveSettings({ ...base, env: env({ ATLAS_LLM_ENRICH_MODEL: "opencode/gpt-5-nano", ATLAS_LLM_ANTHROPIC_API_KEY: "sk-ant-envkey-00000000abcd" }) });
    expect(withEnv.roles.enrich).toMatchObject({ provider: "opencode", model: "opencode/gpt-5-nano", origin: { layer: "env", source: "ATLAS_LLM_ENRICH_MODEL" } });
    const anth = withEnv.providers.find((p) => p.id === "anthropic")!;
    expect(anth.credential).toEqual({ kind: "env", name: "ATLAS_LLM_ANTHROPIC_API_KEY" });
    expect(anth.credentialOrigin).toEqual({ layer: "env", source: "ATLAS_LLM_ANTHROPIC_API_KEY" });
    expect(anth.status).toMatchObject({ available: true, masked: "sk-…abcd" });

    const globalEnv = resolveSettings({ ...base, env: env({ ATLAS_LLM_PROVIDER: "claude-code" }) });
    expect(globalEnv.roles.enrich).toMatchObject({ provider: "claude-code", model: "sonnet", origin: { layer: "env", source: "ATLAS_LLM_PROVIDER" } });
    expect(globalEnv.roles["group-suggest"]).toMatchObject({ provider: "claude-code", model: "sonnet" });

    const cli = resolveSettings({ ...base, env: env({ ATLAS_LLM_PROVIDER: "claude-code" }), cli: { roles: { enrich: { provider: "anthropic", model: "claude-sonnet-5-5" } } } });
    expect(cli.roles.enrich).toMatchObject({ provider: "anthropic", model: "claude-sonnet-5-5", origin: { layer: "cli", source: "--provider --model" } });
    expect(cli.roles["group-suggest"].origin.layer).toBe("env");

    const cliProviderOnly = resolveSettings({ ...base, env: env(), cli: { roles: { enrich: { provider: "anthropic" } } } });
    expect(cliProviderOnly.roles.enrich).toMatchObject({ provider: "anthropic", model: "claude-opus-5-5", modelOrigin: { layer: "user", source: "provider anthropic default" } });
  });

  it("legacy ATLAS_MODEL (an Anthropic model id) keeps binding Anthropic when no provider was chosen; with a chosen provider it only sets that provider's model", () => {
    const r = resolveSettings({ tool: "atlas", projectRoot: project, env: env({ ATLAS_MODEL: "claude-opus-5-5" }), home, which: noBin });
    expect(r.roles.enrich).toMatchObject({ provider: "anthropic", model: "claude-opus-5-5", origin: { layer: "env", source: "ATLAS_MODEL" } });
    expect(r.roles["group-suggest"]).toMatchObject({ provider: "opencode" }); // only the enrich role was ever affected
    write(path.join(project, ".opencode-atlas", "atlas.llm.yaml"), "roles:\n  enrich: { provider: openrouter, model: x/y }\n");
    const chosen = resolveSettings({ tool: "atlas", projectRoot: project, env: env({ ATLAS_MODEL: "x/z" }), home, which: noBin });
    expect(chosen.roles.enrich).toMatchObject({ provider: "openrouter", model: "x/z", origin: { layer: "env", source: "ATLAS_MODEL" } });
  });

  it("extends imports providers (not roles) from a shared file; unknown providers and foreign roles produce warnings", () => {
    write(path.join(home, "shared.yaml"), `
providers:
  - { id: team-router, type: openai-compatible, baseUrl: http://router.local/v1, credential: { kind: env, name: TEAM_KEY }, defaultModel: m1 }
roles:
  judge: { provider: team-router }
`);
    write(path.join(home, ".config", "agent-eval", "agent-eval.llm.yaml"), `
extends: ../../shared.yaml
roles:
  judge: { provider: team-router }
  enrich: { provider: anthropic }
`);
    const r = resolveSettings({ tool: "agent-eval", projectRoot: project, env: env({ TEAM_KEY: "k".repeat(20) }), home, which: noBin });
    const imported = r.providers.find((p) => p.id === "team-router")!;
    expect(imported.origin).toEqual({ layer: "user", source: path.join(home, "shared.yaml") });
    expect(imported.status.available).toBe(true);
    expect(r.roles.judge).toMatchObject({ provider: "team-router", model: "m1" });
    expect(r.files.extended).toHaveLength(1);
    expect(r.warnings).toEqual(["role enrich is not used by agent-eval (roles: runner, judge, generate, optimize)"]);

    write(path.join(project, ".agent-eval", "agent-eval.llm.yaml"), "roles:\n  runner: { provider: ghost }\n");
    const r2 = resolveSettings({ tool: "agent-eval", projectRoot: project, env: env(), home, which: noBin });
    expect(r2.warnings).toContain(`role runner: provider "ghost" is not defined (project ${r2.files.project.path})`);
  });

  it("a broken file is reported, not fatal; the other layers still apply", () => {
    write(path.join(project, ".opencode-atlas", "atlas.llm.yaml"), "providers: [\n");
    const r = resolveSettings({ tool: "atlas", projectRoot: project, env: env(), home, which: noBin });
    expect(r.files.project.error).toMatch(/invalid YAML/);
    expect(r.warnings[0]).toMatch(/invalid YAML/);
    expect(r.roles.enrich.provider).toBe("opencode");
  });

  it("extra layers (agent-eval.config.yaml llm: section) sit on the project layer with their own source", () => {
    const r = resolveSettings({ tool: "agent-eval", projectRoot: project, env: env(), home, which: noBin, extraLayers: [{ layer: "project", source: "agent-eval.config.yaml#llm", settings: { roles: { runner: { provider: "opencode", model: "opencode/gpt-5.5" } } } }] });
    expect(r.roles.runner).toMatchObject({ model: "opencode/gpt-5.5", origin: { layer: "project", source: "agent-eval.config.yaml#llm" } });
  });

  it("the two tools never see each other's files", () => {
    write(path.join(project, ".opencode-atlas", "atlas.llm.yaml"), "roles:\n  enrich: { provider: openrouter, model: x/y }\n");
    write(path.join(project, ".agent-eval", "agent-eval.llm.yaml"), "roles:\n  judge: { provider: anthropic, model: claude-haiku-4-5 }\n");
    const atlas = resolveSettings({ tool: "atlas", projectRoot: project, env: env(), home, which: noBin });
    const evalR = resolveSettings({ tool: "agent-eval", projectRoot: project, env: env(), home, which: noBin });
    expect(atlas.roles.enrich.provider).toBe("openrouter");
    expect(evalR.roles.judge.provider).toBe("anthropic");
    expect(evalR.roles.runner.provider).toBe("opencode");
  });
});
