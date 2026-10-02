import os from "node:os";
import path from "node:path";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { doctor } from "../src/doctor.js";
import { removeProvider, setProvider, setRoleBinding, setUsageLog, settingsFileFor } from "../src/edit.js";
import { resolveSettings } from "../src/resolve.js";
import { parseSettings } from "../src/settings.js";

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "llm-edit-"));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe("edit (providers set)", () => {
  it("creates the project file, binds a role, keeps comments on later edits, drops the model when the provider changes", () => {
    const project = path.join(tmp, "proj");
    const target = { tool: "atlas" as const, scope: "project" as const, projectRoot: project };
    expect(settingsFileFor(target)).toBe(path.join(project, ".opencode-atlas", "atlas.llm.yaml"));
    const r1 = setRoleBinding(target, "enrich", { provider: "opencode", model: "opencode/gpt-5-nano" });
    expect(r1).toEqual({ file: settingsFileFor(target), role: "enrich", binding: { provider: "opencode", model: "opencode/gpt-5-nano" } });
    const text1 = readFileSync(r1.file, "utf8");
    expect(text1).toMatch(/^# LLM provider settings/);
    expect(parseSettings(text1)).toEqual({ version: 1, roles: { enrich: { provider: "opencode", model: "opencode/gpt-5-nano" } } });

    writeFileSync(r1.file, text1.replace("roles:", "# my comment\nroles:"));
    const r2 = setRoleBinding(target, "enrich", { maxTokens: 999 });
    expect(r2.binding).toEqual({ provider: "opencode", model: "opencode/gpt-5-nano", maxTokens: 999 });
    expect(readFileSync(r2.file, "utf8")).toContain("# my comment");

    const r3 = setRoleBinding(target, "enrich", { provider: "anthropic" });
    expect(r3.binding).toEqual({ provider: "anthropic", maxTokens: 999 });
    const r4 = setRoleBinding(target, "enrich", { model: "" });
    expect(r4.binding).toEqual({ provider: "anthropic", maxTokens: 999 });
    expect(() => setRoleBinding(target, "judge", { model: "x" })).toThrow(/provider is required/);

    const resolved = resolveSettings({ tool: "atlas", projectRoot: project, env: { XDG_CONFIG_HOME: path.join(tmp, "cfg") }, home: tmp, which: () => undefined });
    expect(resolved.roles.enrich).toMatchObject({ provider: "anthropic", maxTokens: 999, origin: { layer: "project", source: r1.file } });
  });

  it("user scope writes to ~/.config; setProvider replaces by id; removeProvider; setUsageLog", () => {
    const env = { XDG_CONFIG_HOME: path.join(tmp, "cfg") };
    const target = { tool: "agent-eval" as const, scope: "user" as const, env };
    const def = { id: "router", type: "openai-compatible" as const, baseUrl: "http://r/v1", credential: { kind: "env" as const, name: "R_KEY" }, defaultModel: "a" };
    const r = setProvider(target, def);
    expect(r.file).toBe(path.join(tmp, "cfg", "agent-eval", "agent-eval.llm.yaml"));
    setProvider(target, { ...def, defaultModel: "b" });
    setProvider(target, { ...def, id: "other" });
    expect(parseSettings(readFileSync(r.file, "utf8")).providers).toEqual([{ ...def, defaultModel: "b" }, { ...def, id: "other" }]);
    expect(removeProvider(target, "other")).toEqual({ file: r.file, removed: true });
    expect(removeProvider(target, "ghost")).toEqual({ file: r.file, removed: false });
    expect(parseSettings(readFileSync(r.file, "utf8")).providers).toHaveLength(1);
    setUsageLog(target, "~/u.jsonl");
    expect(parseSettings(readFileSync(r.file, "utf8")).usage).toEqual({ logFile: "~/u.jsonl" });
    setUsageLog(target, undefined);
    expect(parseSettings(readFileSync(r.file, "utf8")).usage).toBeUndefined();
    expect(() => setProvider(target, { ...def, type: "harness" })).toThrow(/needs credential.kind "harness"/);
  });

  it("refuses to write into a broken file", () => {
    const file = path.join(tmp, "broken.yaml");
    writeFileSync(file, "providers: [\n");
    expect(() => setRoleBinding({ tool: "atlas", scope: "project", file }, "enrich", { provider: "x" })).toThrow(/broken\.yaml/);
    expect(readFileSync(file, "utf8")).toBe("providers: [\n");
  });
});

describe("doctor", () => {
  const base = (projectRoot: string, env: Record<string, string> = {}) => resolveSettings({ tool: "atlas", projectRoot, env: { XDG_CONFIG_HOME: path.join(tmp, "cfg"), ...env }, home: tmp, which: () => undefined });

  it("flags a bound provider without credentials, inline keys, key files inside the repo, raw keys in output files", () => {
    const project = path.join(tmp, "proj");
    mkdirSync(path.join(project, ".opencode-atlas"), { recursive: true });
    writeFileSync(path.join(project, "key.txt"), "sk-live-0123456789abcdefgh");
    writeFileSync(
      path.join(project, ".opencode-atlas", "atlas.llm.yaml"),
      ["providers:", "  - { id: inl, type: anthropic, credential: { kind: inline, value: sk-ant-0123456789abcdefgh } }", "  - { id: filed, type: anthropic, credential: { kind: file, path: key.txt } }", "roles:", "  enrich: { provider: inl }", "  group-suggest: { provider: ghost }", ""].join("\n"),
    );
    const out = path.join(project, "graph.json");
    writeFileSync(out, JSON.stringify({ meta: { apiKey: "sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ" } }));
    const findings = doctor(base(project), { scanFiles: [out, path.join(project, "missing.json")] });
    const msgs = findings.map((f) => `${f.level}:${f.message}`);
    expect(msgs).toContainEqual(expect.stringMatching(/^warn:inline API key in settings \(project/));
    expect(msgs).toContainEqual(expect.stringMatching(/^error:inline key in the PROJECT settings file/));
    expect(msgs).toContainEqual(expect.stringMatching(/^error:key file .*key\.txt is inside the project and not gitignored/));
    expect(msgs).toContainEqual(expect.stringMatching(/^error:bound to unknown provider "ghost"/));
    expect(msgs).toContainEqual(expect.stringMatching(/^error:.*graph\.json contains something that looks like an API key/));
    expect(msgs).toContainEqual(expect.stringMatching(/^warn:role group-suggest: provider "ghost" is not defined/));
    expect(findings.find((f) => f.provider === "inl" && f.level === "ok")).toBeTruthy();
    expect(JSON.stringify(findings)).not.toContain("0123456789abcdefgh");
  });

  it("gitignored key file is fine; missing env key for a bound provider is an error; clean setup says so", () => {
    const project = path.join(tmp, "proj2");
    mkdirSync(path.join(project, ".opencode-atlas"), { recursive: true });
    writeFileSync(path.join(project, ".gitignore"), "*.key\n");
    // mode 600: on POSIX a world-readable key file is (correctly) a warning, which would mask the "ok" we assert below
    writeFileSync(path.join(project, "a.key"), "sk-live-0123456789abcdefgh", { mode: 0o600 });
    writeFileSync(path.join(project, ".opencode-atlas", "atlas.llm.yaml"), "providers:\n  - { id: anthropic, type: anthropic, credential: { kind: file, path: a.key } }\n");
    // bind the roles to Anthropic explicitly: the built-in default is the OpenCode harness (D-13), whose availability depends on the machine
    const anthropicRoles = { ATLAS_LLM_PROVIDER: "anthropic" };
    const ok = doctor(base(project, anthropicRoles));
    expect(ok.filter((f) => f.level === "error")).toEqual([]);
    expect(ok.find((f) => f.provider === "anthropic")?.level).toBe("ok");

    const clean = path.join(tmp, "proj3");
    mkdirSync(clean);
    const missing = doctor(base(clean, anthropicRoles));
    expect(missing.filter((f) => f.level === "error").map((f) => f.message)).toEqual([expect.stringMatching(/^used by enrich, group-suggest but no credential: \$ANTHROPIC_API_KEY \(not set\)/)]);
    const fine = doctor(base(clean, { ...anthropicRoles, ANTHROPIC_API_KEY: "sk-ant-0123456789abcdefgh" }));
    expect(fine.map((f) => f.level)).toEqual(["ok", "ok"]);
    expect(fine.at(-1)?.message).toBe("no problems found");
  });
});
