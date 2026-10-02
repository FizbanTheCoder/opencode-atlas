import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { AtlasGraph, EdgeRuntimeMeta, NodeEvalMeta, NodeRuntimeMeta, RuntimeOverlay } from "../src/core/model.js";
import { applyOverlay, assertRuntimeOverlay, hasOverlay, nodeEvalStatus, nodeHasOwnSpec, nodeIndirectSpecs, nodeInvocations, nodeIsIndirect, OVERLAY_RULES, nodeIsStub } from "../src/core/overlay.js";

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
    expect(node(out, "plugin:.opencode/plugins/notify.js").meta).toEqual({ hooks: ["session.idle"] });
    expect(nodeInvocations(wizard)).toBe(42);
    expect(nodeInvocations(node(out, "plugin:.opencode/plugins/notify.js"))).toBe(0);
    expect(nodeInvocations(node(out, "command:summon"))).toBe(5);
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
    expect(issues.map((i) => i.nodeId).sort()).toEqual(["skill:gauge-spec-guard"]); // test-summoner has a (stub) spec of its own since S22
    for (const i of issues) expect(i.severity).toBe("warning");
    const skill = issues.find((i) => i.nodeId === "skill:gauge-spec-guard")!;
    expect(skill.message).toContain("ran 17×");
    expect(skill.message).toContain("nothing verifies its behaviour");
    expect(skill.path).toBe(".opencode/skills/gauge-spec-guard/SKILL.md");
    // scripts, files, externals are not expected to have evals
    expect(issues.some((i) => i.nodeId?.startsWith("script:") || i.nodeId?.startsWith("external:"))).toBe(false);
  });

  it("eval-coverage-indirect (S10): a node another spec expects but without a spec of its own is 'indirect' — neither covered nor uncovered", () => {
    const summon = node(out, "command:summon");
    expect(summon.meta.evals).toEqual({ specs: [], cases: 0, indirect: true, indirectSpecs: ["evals/test-wizard.eval.yaml"], lastRun: { runId: "run-0042", status: "pass", passRate: 1, timestamp: "2026-01-31T18:20:00.000Z" } });
    expect(nodeEvalStatus(out, summon)).toBe("indirect");
    expect(nodeIsIndirect(summon)).toBe(true);
    expect(nodeHasOwnSpec(summon)).toBe(false);
    expect(nodeIndirectSpecs(summon)).toEqual(["evals/test-wizard.eval.yaml"]);
    const issues = issuesOf(out, "eval-coverage-indirect");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: "warning", nodeId: "command:summon", path: ".opencode/commands/summon.md" });
    expect(issues[0]!.message).toContain('command "summon" is expected by evals/test-wizard.eval.yaml (as an expected command) but has no spec of its own although it ran 5× in 42 runs on main');
    expect(issues[0]!.message).toContain("tested only through the orchestrator");
    expect(issues[0]!.message).toContain("add evals/<name>.eval.yaml with `command: summon`");
    // it is NOT reported as uncovered and NOT counted as covered
    expect(issuesOf(out, "no-eval-coverage").some((i) => i.nodeId === "command:summon")).toBe(false);
    expect(out.meta.runtime?.coverage).toMatchObject({ total: 5, covered: 2, indirect: 1 });
    // a producer that only sets the flag (no indirectSpecs) still yields the state, with a generic message
    const flagOnly: RuntimeOverlay = { ...runtime, nodes: { "skill:gauge-spec-guard": { evals: { specs: [], indirect: true } } }, edges: {}, unmatched: [] };
    const g = applyOverlay(graph, flagOnly);
    expect(nodeEvalStatus(g, node(g, "skill:gauge-spec-guard"))).toBe("indirect");
    expect(issuesOf(g, "eval-coverage-indirect")[0]!.message).toContain("is expected by another spec (as an expected skill)");
    // indirectSpecs alone (flag missing) is treated the same
    const specsOnly: RuntimeOverlay = { ...runtime, nodes: { "skill:gauge-spec-guard": { evals: { specs: [], indirectSpecs: ["evals/x.eval.yaml"] } } }, edges: {}, unmatched: [] };
    expect(nodeEvalStatus(applyOverlay(graph, specsOnly), node(applyOverlay(graph, specsOnly), "skill:gauge-spec-guard"))).toBe("indirect");
  });

  it("an indirect node whose orchestrator spec fails is 'failing' (and still flagged as indirect)", () => {
    const rt: RuntimeOverlay = {
      ...runtime,
      nodes: { "command:summon": { evals: { specs: [], indirect: true, indirectSpecs: ["evals/test-wizard.eval.yaml"], lastRun: { status: "fail", passRate: 0.5, runId: "run-9" } } } },
      edges: {},
      unmatched: [],
    };
    const g = applyOverlay(graph, rt);
    expect(nodeEvalStatus(g, node(g, "command:summon"))).toBe("failing");
    const failing = issuesOf(g, "eval-failing");
    expect(failing).toHaveLength(1);
    expect(failing[0]).toMatchObject({ severity: "error", nodeId: "command:summon" });
    expect(failing[0]!.message).toContain('command "summon" is part of a failing eval (evals/test-wizard.eval.yaml: status fail, pass rate 50%, run run-9) and has no spec of its own');
    expect(issuesOf(g, "eval-coverage-indirect").map((i) => i.nodeId)).toEqual(["command:summon"]);
    expect(g.meta.runtime?.coverage).toMatchObject({ covered: 0, indirect: 1, total: 5 });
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
    expect(nodeEvalStatus(out, node(out, "agent:test-summoner"))).toBe("stub");
    expect(nodeEvalStatus(out, node(out, "command:summon"))).toBe("indirect");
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
      coverage: {
        total: 5,
        covered: 2,
        stub: 1,
        indirect: 1,
        kinds: ["agent", "command", "skill"],
        byKind: { agent: { total: 3, covered: 2, stub: 1, indirect: 0 }, command: { total: 1, covered: 0, stub: 0, indirect: 1 }, skill: { total: 1, covered: 0, stub: 0, indirect: 0 } },
      },
      unmatched: [{ name: "spec-validator", kind: "agent", invocations: 3 }],
    });
    // pre-existing issues and edges survive
    expect(out.issues.filter((i) => !(OVERLAY_RULES as readonly string[]).includes(i.rule))).toEqual(graph.issues);
    expect(out.edges.filter((e) => e.source !== "runtime")).toHaveLength(graph.edges.length);
  });

  it("eval-coverage-stub (S22): a node whose only own spec is a smoke stub is 'stub' — not covered, its declared calls stay info", () => {
    const summoner = out.nodes.find((n) => n.id === "agent:test-summoner")!;
    expect(nodeIsStub(summoner)).toBe(true);
    expect(nodeHasOwnSpec(summoner)).toBe(true);
    expect(nodeEvalStatus(out, summoner)).toBe("stub");
    const stub = issuesOf(out, "eval-coverage-stub");
    expect(stub).toHaveLength(1);
    expect(stub[0]).toMatchObject({ severity: "info", nodeId: "agent:test-summoner" });
    expect(stub[0]!.message).toContain("has only a smoke stub (evals/test-summoner.eval.yaml) — the stub proves the agent can be invoked, not that it behaves");
    expect(stub[0]!.message).toContain("does not count as covered");
    // once the stub ran, its declared delegations are still not verdicts: info ("only its smoke stub ran"), not a dead declaration
    const ranStub = applyOverlay(graph, { ...runtime, nodes: { ...runtime.nodes, "agent:test-summoner": { ...runtime.nodes["agent:test-summoner"]!, runtime: { invocations: 2, lastSeen: "2026-01-29T12:00:00.000Z" } } } });
    const never = issuesOf(ranStub, "declared-never-invoked").filter((i) => i.nodeId === "agent:test-summoner");
    expect(never).toHaveLength(2);
    for (const i of never) expect(i).toMatchObject({ severity: "info" });
    expect(never[0]!.message).toContain("only its smoke stub ran in 42 runs on main (2×)");
    expect(ranStub.edges.find((e) => e.from === "agent:test-summoner" && e.to === "agent:test-wizard")!.meta?.declaredNeverInvoked).toBe(false);
    expect(issuesOf(ranStub, "eval-coverage-stub")[0]!.message).toContain("although it ran 2× in 42 runs");
    // stub + failing last run is still failing (precedence: failing > stub)
    const failingStub = applyOverlay(graph, { ...runtime, nodes: { ...runtime.nodes, "agent:test-summoner": { ...runtime.nodes["agent:test-summoner"]!, evals: { ...runtime.nodes["agent:test-summoner"]!.evals!, lastRun: { runId: "x", status: "fail", passRate: 0 } } } } });
    expect(nodeEvalStatus(failingStub, failingStub.nodes.find((n) => n.id === "agent:test-summoner")!)).toBe("failing");
    // the flag is ignored without own specs
    expect(nodeIsStub({ ...summoner, meta: { evals: { specs: [], stub: true } } })).toBe(false);
  });

  it("declared-never-invoked (S23): only agent/skill/command sources — script→script and instruction-file→script edges are structure, not promises", () => {
    const script = (id: string) => ({ id, kind: "script" as const, name: id.split("/").pop()!, path: id.replace("script:", ""), summary: "", meta: {} });
    const g: AtlasGraph = {
      ...graph,
      nodes: [...graph.nodes, script("script:lib/a.js"), script("script:lib/b.js")],
      edges: [
        ...graph.edges,
        { from: "script:lib/a.js", to: "script:lib/b.js", kind: "runs-script", source: "static", confidence: 1, evidence: "lib/a.js:1: require('./b.js')" },
        { from: "instruction-file:AGENTS.md", to: "script:lib/a.js", kind: "runs-script", source: "static", confidence: 1, evidence: "AGENTS.md:3: node lib/a.js" },
      ],
    };
    const o = applyOverlay(g, runtime);
    const never = issuesOf(o, "declared-never-invoked");
    expect(never.some((i) => i.nodeId === "script:lib/a.js" || i.nodeId === "instruction-file:AGENTS.md")).toBe(false);
    expect(edge(o, "script:lib/a.js", "script:lib/b.js")!.meta?.declaredNeverInvoked).toBeUndefined();
    expect(edge(o, "instruction-file:AGENTS.md", "script:lib/a.js")!.meta?.declaredNeverInvoked).toBeUndefined();
    // the same issues as without the structural edges: agents/skills/commands still report theirs
    expect(never.map((i) => `${i.severity}:${i.nodeId}`).sort()).toEqual(issuesOf(out, "declared-never-invoked").map((i) => `${i.severity}:${i.nodeId}`).sort());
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
    expect(issuesOf(g, "no-eval-coverage")).toHaveLength(0); // the only uncovered node is a skill, outside the kinds
    expect(issuesOf(g, "eval-coverage-stub").map((i) => i.nodeId)).toEqual(["agent:test-summoner"]);
    expect(issuesOf(g, "eval-coverage-indirect")).toHaveLength(0); // command:summon is outside the coverage kinds
    expect(g.meta.runtime?.coverage).toMatchObject({ total: 3, covered: 2, stub: 1, indirect: 0, kinds: ["agent"] });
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
