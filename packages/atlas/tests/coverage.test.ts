import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { AtlasGraph, CoverageReport, RuntimeOverlay } from "../src/core/model.js";
import { coverageReport, formatCoverage } from "../src/core/coverage.js";
import { applyOverlay } from "../src/core/overlay.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const load = <T>(name: string): T => JSON.parse(readFileSync(path.join(here, "fixtures", name), "utf8")) as T;
const graph = load<AtlasGraph>("graph.small.json");
const runtime = load<RuntimeOverlay>("runtime.small.json");
const overlaid = applyOverlay(graph, runtime);

describe("coverageReport", () => {
  const report = coverageReport(overlaid);

  it("totals: 2 of 5 agent/command/skill nodes covered, 1 failing, 1 never-invoked, 1 undeclared, 1 unmatched", () => {
    expect(report.hasOverlay).toBe(true);
    expect(report.source).toBe("agent-eval");
    expect(report.window).toEqual(runtime.window);
    expect(report.kinds).toEqual(["agent", "command", "skill"]);
    expect(report.totals).toEqual({ key: "total", total: 5, covered: 2, percent: 40, failing: 1, neverInvoked: 1 });
    expect(report.undeclaredCalls).toEqual([expect.objectContaining({ from: "agent:test-wizard", to: "skill:gauge-spec-guard", kind: "uses-skill" })]);
    expect(report.neverInvoked).toEqual([expect.objectContaining({ from: "skill:gauge-spec-guard", to: "script:.opencode/skills/gauge-spec-guard/scripts/check-spec.js", kind: "runs-script" })]);
    expect(report.neverInvoked[0]!.message).toContain("ran 17×");
    expect(report.unmatched).toEqual([{ name: "spec-validator", kind: "agent", invocations: 3 }]);
  });

  it("breaks down by group (sorted) and by kind (in coverage-kind order)", () => {
    expect(report.byGroup).toEqual([
      { key: "test-summoner", total: 2, covered: 0, percent: 0, failing: 0, neverInvoked: 0 },
      { key: "test-wizard", total: 3, covered: 2, percent: 66.7, failing: 1, neverInvoked: 1 },
    ]);
    expect(report.byKind).toEqual([
      { key: "agent", total: 3, covered: 2, percent: 66.7, failing: 1, neverInvoked: 0 },
      { key: "command", total: 1, covered: 0, percent: 0, failing: 0, neverInvoked: 0 },
      { key: "skill", total: 1, covered: 0, percent: 0, failing: 0, neverInvoked: 1 },
    ]);
  });

  it("lists uncovered nodes with path, most-invoked first, and failing nodes with spec + last run", () => {
    expect(report.uncovered.map((u) => u.id)).toEqual(["skill:gauge-spec-guard", "agent:test-summoner", "command:summon"]);
    expect(report.uncovered[0]).toEqual({ id: "skill:gauge-spec-guard", kind: "skill", name: "gauge-spec-guard", path: ".opencode/skills/gauge-spec-guard/SKILL.md", group: "test-wizard", invocations: 17 });
    expect(report.failing).toEqual([
      expect.objectContaining({ id: "agent:test-wizard/test-wizard-composer", specs: ["evals/test-wizard-composer.eval.yaml"], lastRun: expect.objectContaining({ status: "fail", passRate: 0.8 }) }),
    ]);
  });

  it("puts ungrouped nodes in a '(ungrouped)' row and honours a kinds override", () => {
    const g: AtlasGraph = { ...overlaid, nodes: overlaid.nodes.map((n) => {
      if (n.id !== "command:summon") return n;
      const { group: _g, ...rest } = n;
      return rest;
    }) };
    const r = coverageReport(g);
    expect(r.byGroup.map((x) => x.key)).toEqual(["(ungrouped)", "test-summoner", "test-wizard"]);
    const agentsOnly = coverageReport(overlaid, { kinds: ["agent"] });
    expect(agentsOnly.totals).toMatchObject({ total: 3, covered: 2 });
    expect(agentsOnly.byKind.map((x) => x.key)).toEqual(["agent"]);
  });

  it("reports a graph without overlay as 0% with hasOverlay false — never as 'all good'", () => {
    const r = coverageReport(graph);
    expect(r.hasOverlay).toBe(false);
    expect(r.totals).toEqual({ key: "total", total: 5, covered: 0, percent: 0, failing: 0, neverInvoked: 0 });
    expect(r.uncovered).toHaveLength(5);
    expect(r.window).toBeUndefined();
    for (const f of ["table", "md"] as const) expect(formatCoverage(r, f)).toContain("NO RUNTIME OVERLAY");
  });
});

describe("formatCoverage", () => {
  const report = coverageReport(overlaid);

  it("table: header lines, an aligned table per group by default, and every finding section", () => {
    const t = formatCoverage(report, "table");
    expect(t).toContain("window:    42 runs on main 2026-01-01 → 2026-02-01 (agent-eval)");
    expect(t).toContain("coverage:  2 / 5 (40%)   failing: 1   never-invoked: 1   undeclared calls: 1   unmatched: 1");
    expect(t).toContain("group          total  covered      %  failing  never-invoked");
    expect(t).toContain("test-wizard        3        2  66.7%        1              1");
    expect(t).toContain("FAILING EVALS (1):");
    expect(t).toContain("✗ agent:test-wizard/test-wizard-composer  .opencode/agents/test-wizard/test-wizard-composer.md  evals/test-wizard-composer.eval.yaml  status=fail passRate=80% run=run-0042");
    expect(t).toContain("UNCOVERED (3):");
    expect(t).toContain("- skill:gauge-spec-guard  .opencode/skills/gauge-spec-guard/SKILL.md  ran 17×");
    expect(t).toContain("DECLARED BUT NEVER INVOKED (1):");
    expect(t).toContain("UNDECLARED RUNTIME CALLS (1):");
    expect(t).toContain("  - agent:test-wizard --uses-skill--> skill:gauge-spec-guard");
    expect(t).toContain("UNMATCHED NAMES FROM RUNS (1):");
    expect(t).toContain("  - agent spec-validator (3×)");
    expect(t).not.toContain("NO RUNTIME OVERLAY");
  });

  it("table --by kind swaps the breakdown", () => {
    const t = formatCoverage(report, "table", "kind");
    expect(t).toContain("kind     total  covered      %  failing  never-invoked");
    expect(t).toContain("command      1        0     0%        0              0");
    expect(t).not.toMatch(/^test-summoner\s+2\s+0/m);
  });

  it("md: PR-ready markdown with a heading, a pipe table and sections", () => {
    const md = formatCoverage(report, "md");
    expect(md.startsWith("## Eval coverage — 2 / 5 (40%)\n")).toBe(true);
    expect(md).toContain("Window: 42 runs on main 2026-01-01 → 2026-02-01 (agent-eval). Kinds: agent, command, skill.");
    expect(md).toContain("**failing:** 1 · **never-invoked:** 1 · **undeclared calls:** 1 · **unmatched names:** 1");
    expect(md).toContain("| group | total | covered | % | failing | never-invoked |");
    expect(md).toContain("| test-wizard | 3 | 2 | 66.7% | 1 | 1 |");
    expect(md).toContain("### ❌ Failing evals (1)");
    expect(md).toContain("| `agent:test-wizard/test-wizard-composer` | `evals/test-wizard-composer.eval.yaml` | fail | 80% | run-0042 | `.opencode/agents/test-wizard/test-wizard-composer.md` |");
    expect(md).toContain("### Uncovered (3)");
    expect(md).toContain("| `skill:gauge-spec-guard` | skill | test-wizard | 17 | `.opencode/skills/gauge-spec-guard/SKILL.md` |");
    expect(md).toContain("### ⚠️ Declared but never invoked (1)");
    expect(md).toContain("### ⚠️ Undeclared runtime calls — hidden coupling (1)");
    expect(md).toContain("### ⚠️ Names seen in runs that match no node (1)");
    expect(formatCoverage(report, "md", "kind")).toContain("| kind | total | covered | % | failing | never-invoked |");
  });

  it("json: the CoverageReport itself, parseable", () => {
    const parsed = JSON.parse(formatCoverage(report, "json")) as CoverageReport;
    expect(parsed).toEqual(report);
  });

  it("md for a fully covered project says so instead of printing an empty table", () => {
    const rt: RuntimeOverlay = {
      ...runtime,
      nodes: Object.fromEntries(["agent:test-wizard", "agent:test-wizard/test-wizard-composer", "agent:test-summoner", "command:summon", "skill:gauge-spec-guard"].map((id) => [id, { evals: { specs: ["evals/all.eval.yaml"] } }])),
      edges: {},
      unmatched: [],
    };
    const md = formatCoverage(coverageReport(applyOverlay(graph, rt)), "md");
    expect(md).toContain("## Eval coverage — 5 / 5 (100%)");
    expect(md).toContain("_none — every agent/command/skill has at least one eval spec_");
    expect(md).not.toContain("### ❌");
  });
});
