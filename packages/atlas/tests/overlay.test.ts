import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { AtlasGraph, EdgeRuntimeMeta, NodeEvalMeta, NodeRuntimeMeta, RuntimeOverlay } from "../src/core/model.js";
import { applyOverlay, assertRuntimeOverlay, hasOverlay, nodeEvalStatus, nodeInvocations, OVERLAY_RULES } from "../src/core/overlay.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const load = <T>(name: string): T => JSON.parse(readFileSync(path.join(here, "fixtures", name), "utf8")) as T;
const graph = load<AtlasGraph>("graph.small.json");
const runtime = load<RuntimeOverlay>("runtime.small.json");

const issuesOf = (g: AtlasGraph, rule: string) => g.issues.filter((i) => i.rule === rule);
const node = (g: AtlasGraph, id: string) => g.nodes.find((n) => n.id === id)!;
const edge = (g: AtlasGraph, from: string, to: string) => g.edges.find((e) => e.from === from && e.to === to);

describe("applyOverlay", () => {
  const out = applyOverlay(graph, runtime);

  it("is pure: input graph and overlay are untouched", () => {
    expect(graph).toEqual(load<AtlasGraph>("graph.small.json"));
    expect(runtime).toEqual(load<RuntimeOverlay>("runtime.small.json"));
    expect(hasOverlay(graph)).toBe(false);
    expect(hasOverlay(out)).toBe(true);
  });

  it("writes meta.runtime and meta.evals on nodes", () => {
    const wizard = node(out, "agent:test-wizard");
    expect(wizard.meta.runtime).toEqual({ invocations: 42, lastSeen: "2026-01-31T18:20:00.000Z", runIds: ["run-0041", "run-0042"] });
    expect((wizard.meta.evals as NodeEvalMeta).specs).toEqual(["evals/test-wizard.eval.yaml"]);
    expect((wizard.meta.evals as NodeEvalMeta).lastRun?.status).toBe("pass");
    // untouched node keeps its meta exactly
    expect(node(out, "command:summon").meta).toEqual({});
    expect(nodeInvocations(wizard)).toBe(42);
    expect(nodeInvocations(node(out, "command:summon"))).toBe(0);
  });

  it("attaches meta.runtime to declared edges that fired", () => {
    const e = edge(out, "agent:test-wizard", "agent:test-wizard/test-wizard-composer")!;
    expect(e.source).toBe("static");
    expect((e.meta?.runtime as EdgeRuntimeMeta).invocations).toBe(40);
    expect(e.meta?.declaredNeverInvoked).toBeUndefined();
  });

  it("runtime-undeclared-call: adds an orange runtime edge and a warning naming the hidden coupling", () => {
    const e = edge(out, "agent:test-wizard", "skill:gauge-spec-guard")!;
    expect(e).toMatchObject({ source: "runtime", confidence: 1, kind: "uses-skill", evidence: "agent-eval: 12 runs, last 2026-01-29" });
    expect((e.meta?.runtime as EdgeRuntimeMeta).invocations).toBe(12);
    const issues = issuesOf(out, "runtime-undeclared-call");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: "warning", nodeId: "agent:test-wizard", path: ".opencode/agents/test-wizard.md" });
    expect(issues[0]!.message).toContain("hidden coupling");
    expect(issues[0]!.message).toContain('agent "test-wizard" calls skill "gauge-spec-guard"');
    expect(issues[0]!.message).toContain("permission.task");
  });

  it("declared-never-invoked: warning when the caller ran, info when there is no data for it", () => {
    const all = issuesOf(out, "declared-never-invoked");
    const warnings = all.filter((i) => i.severity === "warning");
    const infos = all.filter((i) => i.severity === "info");
    // gauge-spec-guard ran 17× but never ran its script
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ nodeId: "skill:gauge-spec-guard", path: ".opencode/skills/gauge-spec-guard/SKILL.md" });
    expect(warnings[0]!.message).toContain("runs-script");
    expect(warnings[0]!.message).toContain("ran 17×");
    expect(edge(out, "skill:gauge-spec-guard", "script:.opencode/skills/gauge-spec-guard/scripts/check-spec.js")!.meta?.declaredNeverInvoked).toBe(true);
    // test-summoner has no runtime data → both of its call edges are "no data yet", not verdicts
    expect(infos.map((i) => i.nodeId)).toEqual(["agent:test-summoner", "agent:test-summoner"]);
    for (const i of infos) expect(i.message).toContain("no data yet");
    expect(edge(out, "agent:test-summoner", "agent:test-wizard")!.meta?.declaredNeverInvoked).toBe(false);
    // mentions / reads / invokes-command edges are not "calls" and get nothing
    expect(edge(out, "command:summon", "agent:test-summoner")!.meta).toBeUndefined();
  });

  it("no-eval-coverage: one warning per agent/command/skill without a spec, mentioning how often it ran", () => {
    const issues = issuesOf(out, "no-eval-coverage");
    expect(issues.map((i) => i.nodeId).sort()).toEqual(["agent:test-summoner", "command:summon", "skill:gauge-spec-guard"]);
    for (const i of issues) expect(i.severity).toBe("warning");
    const skill = issues.find((i) => i.nodeId === "skill:gauge-spec-guard")!;
    expect(skill.message).toContain("ran 17×");
    expect(skill.message).toContain("nothing verifies its behaviour");
    expect(skill.path).toBe(".opencode/skills/gauge-spec-guard/SKILL.md");
    // scripts, files, externals are not expected to have evals
    expect(issues.some((i) => i.nodeId?.startsWith("script:") || i.nodeId?.startsWith("external:"))).toBe(false);
  });

  it("eval-failing: error when the last run did not fully pass", () => {
    const issues = issuesOf(out, "eval-failing");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: "error", nodeId: "agent:test-wizard/test-wizard-composer" });
    expect(issues[0]!.message).toContain("evals/test-wizard-composer.eval.yaml");
    expect(issues[0]!.message).toContain("status fail, pass rate 80%");
    expect(issues[0]!.message).toContain("run run-0042");
    expect(nodeEvalStatus(out, node(out, "agent:test-wizard/test-wizard-composer"))).toBe("failing");
    expect(nodeEvalStatus(out, node(out, "agent:test-wizard"))).toBe("covered");
    expect(nodeEvalStatus(out, node(out, "command:summon"))).toBe("uncovered");
    expect(nodeEvalStatus(out, node(out, "plugin:.opencode/plugins/notify.js"))).toBe("none");
    expect(nodeEvalStatus(graph, node(graph, "command:summon"))).toBe("none");
  });

  it("eval-failing also fires on status pass with passRate < 1", () => {
    const rt: RuntimeOverlay = { ...runtime, nodes: { "agent:test-wizard": { evals: { specs: ["evals/x.eval.yaml"], lastRun: { status: "pass", passRate: 0.5 } } } }, edges: {}, unmatched: [] };
    const g = applyOverlay(graph, rt);
    expect(issuesOf(g, "eval-failing")).toHaveLength(1);
    expect(issuesOf(g, "eval-failing")[0]!.message).toContain("pass rate 50%");
  });

  it("runtime-unmatched-name: one warning per unmatched element, also for unknown ids in nodes/edges", () => {
    const issues = issuesOf(out, "runtime-unmatched-name");
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('agent "spec-validator" (3×)');
    expect(issues[0]!.nodeId).toBeUndefined();
    expect(out.meta.runtime?.unmatched).toEqual([{ name: "spec-validator", kind: "agent", invocations: 3 }]);

    const rt: RuntimeOverlay = { ...runtime, nodes: { "agent:ghost": { runtime: { invocations: 2 } } }, edges: { "agent:test-wizard->agent:phantom": { invocations: 1 } }, unmatched: ["legacy-string-form"] };
    const g = applyOverlay(graph, rt);
    expect(issuesOf(g, "runtime-unmatched-name").map((i) => i.message)).toEqual([
      expect.stringContaining('"legacy-string-form"'),
      expect.stringContaining('"agent:ghost" (2×)'),
      expect.stringContaining('"agent:phantom" (1×)'),
    ]);
    expect(g.edges.filter((e) => e.source === "runtime")).toHaveLength(0);
  });

  it("writes graph.meta.runtime with the window and coverage totals by kind", () => {
    expect(out.meta.runtime).toEqual({
      source: "agent-eval",
      generatedAt: "2026-02-01T12:00:00.000Z",
      window: runtime.window,
      coverage: { total: 5, covered: 2, kinds: ["agent", "command", "skill"], byKind: { agent: { total: 3, covered: 2 }, command: { total: 1, covered: 0 }, skill: { total: 1, covered: 0 } } },
      unmatched: [{ name: "spec-validator", kind: "agent", invocations: 3 }],
    });
    // pre-existing issues and edges survive
    expect(out.issues.filter((i) => !(OVERLAY_RULES as readonly string[]).includes(i.rule))).toEqual(graph.issues);
    expect(out.edges.filter((e) => e.source !== "runtime")).toHaveLength(graph.edges.length);
  });

  it("produces every overlay rule at least once on the small fixture", () => {
    for (const rule of OVERLAY_RULES) expect(issuesOf(out, rule).length, rule).toBeGreaterThan(0);
  });

  it("is idempotent: overlaying an already overlaid graph gives the same result", () => {
    expect(applyOverlay(out, runtime)).toEqual(out);
  });

  it("resolves agent short names through meta.shortName (same alias as D2)", () => {
    const rt: RuntimeOverlay = {
      ...runtime,
      nodes: { "agent:test-wizard-composer": { runtime: { invocations: 9 } } },
      edges: { "agent:test-wizard-composer->agent:test-summoner": { invocations: 4 } },
      unmatched: [],
    };
    const g = applyOverlay(graph, rt);
    expect((node(g, "agent:test-wizard/test-wizard-composer").meta.runtime as NodeRuntimeMeta).invocations).toBe(9);
    expect(edge(g, "agent:test-wizard/test-wizard-composer", "agent:test-summoner")).toMatchObject({ source: "runtime", kind: "delegates-to" });
    expect(issuesOf(g, "runtime-unmatched-name")).toHaveLength(0);
  });

  it("accepts the older PLAN §2.6 node shape ({invocations} directly) and string unmatched entries", () => {
    const legacy = { version: 1, source: "agent-eval", window: { runs: 3 }, nodes: { "agent:test-wizard": { invocations: 3, lastSeen: "2026-01-02T00:00:00.000Z" } }, edges: {}, unmatched: ["x"] } as unknown as RuntimeOverlay;
    const g = applyOverlay(graph, legacy);
    expect(node(g, "agent:test-wizard").meta.runtime).toEqual({ invocations: 3, lastSeen: "2026-01-02T00:00:00.000Z" });
    expect(issuesOf(g, "runtime-unmatched-name")).toHaveLength(1);
  });

  it("degrades to info for every declared call when the window has no runs", () => {
    const g = applyOverlay(graph, { version: 1, source: "agent-eval", window: { runs: 0 }, nodes: {}, edges: {} });
    const dni = issuesOf(g, "declared-never-invoked");
    expect(dni.length).toBeGreaterThan(0);
    expect(dni.every((i) => i.severity === "info")).toBe(true);
    expect(dni[0]!.message).toContain("no runs");
    expect(g.meta.runtime?.coverage).toMatchObject({ total: 5, covered: 0 });
  });

  it("honours coverageKinds", () => {
    const g = applyOverlay(graph, runtime, { coverageKinds: ["agent"] });
    expect(issuesOf(g, "no-eval-coverage").map((i) => i.nodeId)).toEqual(["agent:test-summoner"]);
    expect(g.meta.runtime?.coverage).toMatchObject({ total: 3, covered: 2, kinds: ["agent"] });
  });
});

describe("assertRuntimeOverlay", () => {
  it("accepts the fixture and rejects out-of-contract files with a readable reason", () => {
    expect(assertRuntimeOverlay(runtime)).toBe(runtime);
    expect(() => assertRuntimeOverlay(null)).toThrow("expected an object");
    expect(() => assertRuntimeOverlay({ version: 2, nodes: {}, window: { runs: 1 } })).toThrow("unsupported version 2");
    expect(() => assertRuntimeOverlay({ version: 1, nodes: [], window: { runs: 1 } })).toThrow('"nodes" must be an object');
    expect(() => assertRuntimeOverlay({ version: 1, nodes: {}, window: {} })).toThrow("window.runs");
    expect(() => assertRuntimeOverlay({ version: 1, nodes: {}, window: { runs: 1 }, edges: [] })).toThrow('"edges" must be an object');
  });
});
