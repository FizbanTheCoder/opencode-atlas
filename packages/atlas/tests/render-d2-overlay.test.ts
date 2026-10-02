import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { AtlasGraph, RuntimeOverlay } from "../src/core/model.js";
import { applyOverlay } from "../src/core/overlay.js";
import { renderD2 } from "../src/render/d2.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const load = <T>(name: string): T => JSON.parse(readFileSync(path.join(here, "fixtures", name), "utf8")) as T;
const graph = load<AtlasGraph>("graph.small.json");
const overlaid = applyOverlay(graph, load<RuntimeOverlay>("runtime.small.json"));
const render = (g: AtlasGraph) => renderD2(g, { out: "atlas.d2" });

describe("d2 renderer with runtime overlay", () => {
  it("matches the overlay snapshot", () => {
    expect(render(overlaid)).toMatchSnapshot();
  });

  it("adds overlay classes only when the graph has an overlay", () => {
    const plain = render(graph);
    for (const cls of ["covered:", "indirect:", "uncovered:", "failing:", "invoked:", "runtime:", "never_invoked:", "legend:"]) expect(plain).not.toContain(cls);
    const d2 = render(overlaid);
    expect(d2).toContain('  covered: { style.stroke: "#16A34A"; style.stroke-width: 3 }');
    expect(d2).toContain('  indirect: { style.stroke: "#D97706"; style.stroke-dash: 4; style.stroke-width: 3 }');
    expect(d2).toContain('  uncovered: { style.stroke: "#9CA3AF"; style.stroke-dash: 4; style.stroke-width: 2 }');
    expect(d2).toContain('  failing: { style.fill: "#FECACA"; style.stroke: "#DC2626"; style.stroke-width: 3 }');
    expect(d2).toContain('  runtime: { style.stroke: "#EA580C"; style.stroke-dash: 2; style.stroke-width: 2 }');
  });

  it("marks nodes covered / failing / indirect / uncovered and labels invoked nodes with ×N in bold", () => {
    const d2 = render(overlaid);
    expect(d2).toContain('agent_test_wizard: "test-wizard ×42" {\n    class: [agent; covered; invoked]');
    expect(d2).toContain('agent_test_wizard_test_wizard_composer: "test-wizard/test-wizard-composer ×40" {\n    class: [agent; error; failing; invoked]');
    expect(d2).toContain('skill_gauge_spec_guard: "gauge-spec-guard ×17" {\n    class: [skill; uncovered; invoked]');
    expect(d2).toContain('agent_test_summoner: "test-summoner" {\n    class: [agent; error; stub]'); // S22: stub only, never "uncovered"
    expect(d2).toContain('  stub: { style.stroke: "#7C3AED"; style.stroke-dash: 2; style.stroke-width: 2 }');
    // indirect only (expected by test-wizard's spec, no spec of its own) — amber dashed, never "uncovered"
    expect(d2).toContain('command_summon: "summon ×5" {\n    class: [command; indirect; invoked]');
    // kinds outside coverage keep their plain class
    expect(d2).toContain('plugin_notify: "notify" {\n  class: plugin\n}');
  });

  it("draws runtime-only edges orange dotted, never-invoked edges greyed, and ×N on observed edges", () => {
    const d2 = render(overlaid);
    expect(d2).toContain("grp_test_wizard.agent_test_wizard -> grp_test_wizard.skill_gauge_spec_guard: uses-skill ×12 { class: runtime }");
    expect(d2).toContain("grp_test_wizard.skill_gauge_spec_guard -> grp_test_wizard.script__opencode_skills_gauge_spec_guard_scripts_check_spec_js: runs-script { class: never_invoked }");
    expect(d2).toContain("grp_test_wizard.agent_test_wizard -> grp_test_wizard.agent_test_wizard_test_wizard_composer: delegates-to ×40\n");
    // no data for test-summoner → plain edge, not greyed
    expect(d2).toContain("grp_test_summoner.agent_test_summoner -> grp_test_wizard.agent_test_wizard: delegates-to\n");
    expect(d2).toContain("writes { class: llm }");
  });

  it("ends with a legend container summarising coverage and the window", () => {
    const d2 = render(overlaid);
    expect(d2).toContain('legend: "Legend — evals 2/5 (40%) +1 stub +1 indirect, 42 runs (agent-eval)" {');
    expect(d2).toContain('  stub: "stub only (smoke stub, not a real scenario)" { class: [agent; stub] }');
    expect(d2).toContain('  indirect: "indirect only (expected by another spec, no spec of its own)" { class: [agent; indirect] }');
    expect(d2).toContain('  invoked -> hidden: "runtime only (undeclared)" { class: runtime }');
    expect(d2.trimEnd().endsWith("}")).toBe(true);
  });

  it("filters still apply (--no-llm keeps runtime edges, --kinds drops the rest)", () => {
    const noLlm = renderD2(overlaid, { out: "a.d2", includeLlm: false });
    expect(noLlm).not.toContain("class: llm");
    expect(noLlm).toContain("{ class: runtime }");
    const agents = renderD2(overlaid, { out: "a.d2", kinds: ["agent"] });
    expect(agents).toContain("×42");
    expect(agents).not.toContain("gauge-spec-guard");
  });
});
