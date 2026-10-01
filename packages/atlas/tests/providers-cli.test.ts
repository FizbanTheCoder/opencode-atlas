import os from "node:os";
import path from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { register } from "../src/cli/commands/providers.js";

let tmp: string;
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "atlas-providers-"));
  for (const [k, v] of Object.entries({ XDG_CONFIG_HOME: path.join(tmp, "cfg"), ANTHROPIC_API_KEY: "", ATLAS_LLM_PROVIDER: "", ATLAS_LLM_MODEL: "", ATLAS_MODEL: "" })) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) (v === undefined ? delete process.env[k] : (process.env[k] = v));
  rmSync(tmp, { recursive: true, force: true });
});

describe("atlas providers", () => {
  it("registers the shared providers commands for the atlas tool (roles enrich, group-suggest)", async () => {
    const program = new Command().exitOverride();
    register(program);
    const providers = program.commands.find((c) => c.name() === "providers");
    expect(providers).toBeTruthy();
    expect(providers!.commands.map((c) => c.name()).sort()).toEqual(["doctor", "list", "models", "set", "test", "usage"]);
    expect(providers!.description()).toMatch(/enrich, group-suggest/);

    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await program.parseAsync(["node", "atlas", "providers", "list", "--project", tmp, "--json"]);
    const out = JSON.parse(log.mock.calls.map((c) => String(c[0])).join("\n")) as { tool: string; roles: Record<string, { provider: string }>; files: { project: { path: string } } };
    log.mockRestore();
    expect(out.tool).toBe("atlas");
    expect(Object.keys(out.roles)).toEqual(["enrich", "group-suggest"]);
    expect(out.files.project.path).toBe(path.join(tmp, ".opencode-atlas", "atlas.llm.yaml"));
  });
});
