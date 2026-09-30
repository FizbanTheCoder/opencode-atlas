import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const fixture = path.join(here, "fixtures", "graph.small.json");

/** Runs `atlas render …` through tsx exactly like `pnpm atlas render …` (no shell). */
function atlas(...args: string[]) {
  const res = spawnSync(process.execPath, ["--import", "tsx", path.join(root, "src", "cli", "index.ts"), "render", ...args], {
    cwd: root,
    shell: false,
    encoding: "utf8",
    env: { ...process.env, NODE_NO_WARNINGS: "1" },
  });
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}

let tmp: string;
beforeAll(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "atlas-render-"));
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe("atlas render (CLI)", () => {
  it("renders a graph.json to a d2 file and reports what it wrote", () => {
    const out = path.join(tmp, "small.d2");
    const r = atlas(fixture, "--format", "d2", "--out", out, "--no-svg");
    expect(r.stderr).toBe("");
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("format:   d2");
    expect(r.stdout).toContain("nodes:    12 / 12");
    expect(readFileSync(out, "utf8")).toContain("direction: right");
    expect(existsSync(path.join(tmp, "small.svg"))).toBe(false);
  });

  it("prints single-file formats to stdout when --out is omitted (with --fence for mermaid)", () => {
    const r = atlas(fixture, "--format", "mermaid", "--fence", "--no-llm");
    expect(r.code).toBe(0);
    expect(r.stdout.startsWith("```mermaid\n")).toBe(true);
    expect(r.stdout).toContain("flowchart LR");
    expect(r.stdout).not.toContain("-.->");
  });

  it("applies --groups / --kinds / --only-issues to the json format", () => {
    const out = path.join(tmp, "filtered.json");
    const r = atlas(fixture, "--format", "json", "--out", out, "--groups", "test-wizard", "--kinds", "agent,skill");
    expect(r.code).toBe(0);
    const g = JSON.parse(readFileSync(out, "utf8")) as { nodes: { id: string }[] };
    expect(g.nodes.map((n) => n.id).sort()).toEqual(["agent:test-wizard", "agent:test-wizard/test-wizard-composer", "skill:gauge-spec-guard"]);
  });

  it("writes an obsidian vault, refuses a non-empty directory and accepts --force", () => {
    const vault = path.join(tmp, "vault");
    const first = atlas(fixture, "--format", "obsidian", "--out", vault);
    expect(first.stderr).toBe("");
    expect(first.code).toBe(0);
    expect(readdirSync(vault).sort()).toEqual(["_atlas.md", "_ungrouped", "test-summoner", "test-wizard"]);

    const second = atlas(fixture, "--format", "obsidian", "--out", vault);
    expect(second.code).toBe(2);
    expect(second.stderr).toContain("is not empty");
    expect(second.stderr).toContain("--force");

    const forced = atlas(fixture, "--format", "obsidian", "--out", vault, "--force", "--groups", "test-wizard");
    expect(forced.code).toBe(0);
    expect(existsSync(path.join(vault, "test-wizard", "_index.md"))).toBe(true);
  });

  it("requires --out for directory formats", () => {
    const r = atlas(fixture, "--format", "obsidian");
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("--out <dir> is required");
  });

  it("rejects a *.json that is not an atlas graph and an unknown format", () => {
    const bogus = path.join(tmp, "bogus.json");
    writeFileSync(bogus, JSON.stringify({ version: 2, nodes: [] }), "utf8");
    const r = atlas(bogus, "--format", "d2", "--out", path.join(tmp, "x.d2"));
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("not an atlas graph");
    const u = atlas(fixture, "--format", "png", "--out", path.join(tmp, "x.png"));
    expect(u.code).toBe(2);
    expect(u.stderr).toContain('unknown render format "png"');
  });

  it("scans a project directory when the target is not a *.json", () => {
    const out = path.join(tmp, "synthetic.mmd");
    const r = atlas(path.join(root, "fixtures", "synthetic"), "--format", "mermaid", "--out", out);
    expect(r.stderr).toBe("");
    expect(r.code).toBe(0);
    expect(readFileSync(out, "utf8")).toContain("flowchart LR");
  });
});
