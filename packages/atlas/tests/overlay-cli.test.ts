import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AtlasGraph, CoverageReport } from "../src/core/model.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const graphFixture = path.join(here, "fixtures", "graph.small.json");
const runtimeFixture = path.join(here, "fixtures", "runtime.small.json");
const projectFixture = path.join(root, "fixtures", "gauge-wizard");

/** Runs `atlas <cmd> …` through tsx exactly like `pnpm atlas …` (no shell — Windows-safe). */
function atlas(...args: string[]) {
  const res = spawnSync(process.execPath, ["--import", "tsx", path.join(root, "src", "cli", "index.ts"), ...args], {
    cwd: root,
    shell: false,
    encoding: "utf8",
    env: { ...process.env, NODE_NO_WARNINGS: "1" },
  });
  return { code: res.status, stdout: res.stdout, stderr: res.stderr };
}

let tmp: string;
let graphCopy: string;
beforeAll(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "atlas-overlay-"));
  graphCopy = path.join(tmp, "g.json");
  copyFileSync(graphFixture, graphCopy);
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe("atlas overlay (CLI)", () => {
  it("writes the enriched graph to --out and prints a summary; input untouched", () => {
    const out = path.join(tmp, "g.rt.json");
    const r = atlas("overlay", graphCopy, runtimeFixture, "--out", out);
    expect(r.stderr).toBe("");
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(`written:  ${out}`);
    expect(r.stdout).toContain("runtime:  agent-eval, 42 runs on main (2026-01-01 → 2026-02-01)");
    expect(r.stdout).toContain("coverage: 2 / 5 (40%) of agent+command+skill (+1 stub) (+1 indirect)  agent=2/3+1s  skill=0/1  command=0/1+1i");
    expect(r.stdout).toContain("failing evals:          1   ← agent:test-wizard/test-wizard-composer");
    expect(r.stdout).toContain("uncovered:              1   ← skill:gauge-spec-guard");
    expect(r.stdout).toContain("stub only:              1   ← agent:test-summoner   (smoke stub, not a real scenario — not counted as covered)");
    expect(r.stdout).toContain("indirect only:          1   ← command:summon   (expected by another spec, no spec of its own)");
    expect(r.stdout).toContain("undeclared calls:       1   ← agent:test-wizard → skill:gauge-spec-guard");
    expect(r.stdout).toContain("declared never invoked: 1 (2 without data)");
    expect(r.stdout).toContain("unmatched names:        1   ← spec-validator");
    const g = JSON.parse(readFileSync(out, "utf8")) as AtlasGraph;
    expect(g.meta.runtime?.coverage).toMatchObject({ covered: 2, total: 5 });
    expect(g.edges.some((e) => e.source === "runtime")).toBe(true);
    expect(JSON.parse(readFileSync(graphCopy, "utf8"))).toEqual(JSON.parse(readFileSync(graphFixture, "utf8")));
  });

  it("overwrites <graph.json> in place when --out is omitted, and is idempotent", () => {
    const inplace = path.join(tmp, "inplace.json");
    copyFileSync(graphFixture, inplace);
    expect(atlas("overlay", inplace, runtimeFixture).code).toBe(0);
    const once = readFileSync(inplace, "utf8");
    expect((JSON.parse(once) as AtlasGraph).meta.runtime).toBeDefined();
    expect(atlas("overlay", inplace, runtimeFixture).code).toBe(0);
    expect(readFileSync(inplace, "utf8")).toBe(once);
  });

  it("--json prints the enriched graph; --kinds narrows coverage", () => {
    const r = atlas("overlay", graphCopy, runtimeFixture, "--out", path.join(tmp, "agents.json"), "--json", "--kinds", "agent");
    expect(r.code).toBe(0);
    const g = JSON.parse(r.stdout) as AtlasGraph;
    expect(g.meta.runtime?.coverage).toMatchObject({ covered: 2, total: 3, kinds: ["agent"] });
  });

  it("fails loudly on a missing / malformed runtime file or a bad --kinds", () => {
    const missing = atlas("overlay", graphCopy, path.join(tmp, "nope.json"));
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain("no such file");

    const bad = path.join(tmp, "bad-runtime.json");
    writeFileSync(bad, JSON.stringify({ version: 1, nodes: {} }), "utf8");
    const malformed = atlas("overlay", graphCopy, bad);
    expect(malformed.code).toBe(2);
    expect(malformed.stderr).toContain("window.runs");

    const kinds = atlas("overlay", graphCopy, runtimeFixture, "--out", path.join(tmp, "x.json"), "--kinds", "agent,agnet");
    expect(kinds.code).toBe(2);
    expect(kinds.stderr).toContain("unknown node kind(s) agnet");
    expect(existsSync(path.join(tmp, "x.json"))).toBe(false);
  });
});

describe("atlas coverage (CLI)", () => {
  let overlaid: string;
  beforeAll(() => {
    overlaid = path.join(tmp, "cov.rt.json");
    expect(atlas("overlay", graphCopy, runtimeFixture, "--out", overlaid).code).toBe(0);
  });

  it("prints a table for an overlaid graph and exits 1 because an eval is failing", () => {
    const r = atlas("coverage", overlaid);
    expect(r.stderr).toBe("");
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("coverage:  2 / 5 (40%) (+1 stub) (+1 indirect)   uncovered: 1   failing: 1");
    expect(r.stdout).toMatch(/^test-wizard\s+3\s+2\s+0\s+0\s+1\s+66\.7%\s+1\s+1$/m);
    expect(r.stdout).toContain("FAILING EVALS (1):");
    expect(r.stdout).toContain("UNCOVERED (1):");
    expect(r.stdout).toContain("STUB ONLY — smoke stub, not a real scenario; not counted as covered (1):");
    expect(r.stdout).toContain("INDIRECT ONLY — expected by another spec, no spec of its own (1):");
  });

  it("--no-exit-code turns the gate off; --by kind and --format md/json work", () => {
    expect(atlas("coverage", overlaid, "--no-exit-code").code).toBe(0);
    const kind = atlas("coverage", overlaid, "--by", "kind", "--no-exit-code");
    expect(kind.stdout).toMatch(/^kind\s+total/m);
    const md = atlas("coverage", overlaid, "--format", "md", "--no-exit-code");
    expect(md.stdout.startsWith("## Eval coverage — 2 / 5 (40%)")).toBe(true);
    expect(md.stdout).toContain("| test-wizard | 3 | 2 | 0 | 0 | 1 | 66.7% | 1 | 1 |");
    const json = atlas("coverage", overlaid, "--format", "json", "--no-exit-code");
    const report = JSON.parse(json.stdout) as CoverageReport;
    expect(report.hasOverlay).toBe(true);
    expect(report.totals.covered).toBe(2);
  });

  it("applies --runtime on the fly to a plain graph.json and can write the report with --out", () => {
    const out = path.join(tmp, "coverage.md");
    const r = atlas("coverage", graphCopy, "--runtime", runtimeFixture, "--format", "md", "--out", out);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain(`written:  ${out}`);
    expect(r.stdout).toContain("coverage: 2 / 5 own (+1 stub) (+1 indirect)   uncovered: 1   failing: 1");
    expect(readFileSync(out, "utf8")).toContain("### ❌ Failing evals (1)");
  });

  it("warns on stderr and reports 0% when the graph has no overlay", () => {
    const r = atlas("coverage", graphCopy);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("NO RUNTIME OVERLAY");
    expect(r.stdout).toContain("coverage:  0 / 5 (0%)");
    expect(r.stderr).toContain("no runtime overlay");
    // json stays machine-readable: no stderr chatter
    expect(atlas("coverage", graphCopy, "--format", "json").stderr).toBe("");
  });

  it("scans a project directory when <target> is a dir", () => {
    const r = atlas("coverage", projectFixture, "--format", "json");
    expect(r.code).toBe(0);
    const report = JSON.parse(r.stdout) as CoverageReport;
    expect(report.hasOverlay).toBe(false);
    expect(report.totals.total).toBeGreaterThan(0);
    expect(report.uncovered.length).toBe(report.totals.total);
  });

  it("rejects unknown --format / --by", () => {
    expect(atlas("coverage", overlaid, "--format", "xml").stderr).toContain('unknown format "xml"');
    expect(atlas("coverage", overlaid, "--by", "owner").stderr).toContain('unknown dimension "owner"');
  });
});
