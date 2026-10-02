import os from "node:os";
import path from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createClient } from "../src/client-factory.js";
import { LlmError } from "../src/clients/types.js";
import { resolveSettings } from "../src/resolve.js";

describe("atlas default provider is the OpenCode harness (D-13)", () => {
  let tmp: string;
  beforeEach(() => { tmp = mkdtempSync(path.join(os.tmpdir(), "llm-default-")); });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));
  const ctx = () => ({ env: { XDG_CONFIG_HOME: path.join(tmp, "cfg") }, home: tmp, which: () => undefined });

  it("enrich and group-suggest need no API key; without OpenCode login the error says what to run, never asks for ANTHROPIC_API_KEY", () => {
    const r = resolveSettings({ tool: "atlas", projectRoot: tmp, ...ctx() });
    expect(r.roles.enrich.provider).toBe("opencode");
    expect(r.roles["group-suggest"].provider).toBe("opencode");
    let error: unknown;
    try { createClient("enrich", r, ctx()); } catch (e) { error = e; }
    expect(error).toBeInstanceOf(LlmError);
    expect((error as LlmError).kind).toBe("no-credentials");
    expect((error as LlmError).message).toMatch(/opencode auth login/);
    expect((error as LlmError).message).not.toMatch(/ANTHROPIC_API_KEY/);
  });

  it("Anthropic is one switch away: ATLAS_LLM_PROVIDER, or a role binding in atlas.llm.yaml", () => {
    const viaEnv = resolveSettings({ tool: "atlas", projectRoot: tmp, ...ctx(), env: { ...ctx().env, ATLAS_LLM_PROVIDER: "anthropic" } });
    expect(viaEnv.roles.enrich).toMatchObject({ provider: "anthropic", model: "claude-sonnet-5-5" });
    const viaFlag = resolveSettings({ tool: "atlas", projectRoot: tmp, ...ctx(), cli: { roles: { enrich: { provider: "anthropic" } } } });
    expect(viaFlag.roles.enrich).toMatchObject({ provider: "anthropic", model: "claude-sonnet-5-5", origin: { layer: "cli" } });
  });
});
