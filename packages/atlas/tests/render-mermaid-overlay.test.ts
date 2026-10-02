import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { AtlasGraph, RuntimeOverlay } from "../src/core/model.js";
import { applyOverlay } from "../src/core/overlay.js";
import { renderMermaid, type MermaidRenderOptions } from "../src/render/mermaid.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const load = <T>(name: string): T => JSON.parse(readFileSync(path.join(here, "fixtures", name), "utf8")) as T;
const graph = load<AtlasGraph>("graph.small.json");
const overlaid = applyOverlay(graph, load<RuntimeOverlay>("runtime.small.json"));
const render = (g: AtlasGraph, opts: Partial<MermaidRenderOptions> = {}) => renderMermaid(g, { out: "atlas.mmd", ...opts });

describe("mermaid renderer with runtime overlay", () => {
  it("matches the overlay snapshot", () => {
    expect(render(overlaid)).toMatchSnapshot();
  });

  it("emits classDef covered/indirect/uncovered/failing and a legend only for overlaid graphs", () => {
    const plain = render(graph);
    expect(plain).not.toContain("classDef covered");
    expect(plain).not.toContain("%% legend");
    expect(plain).not.toContain("linkStyle");
    const mmd = render(overlaid);
    expect(mmd).toContain("%% overlay: agent-eval, 42 runs on main; evals 2/5 (40%) +1 stub +1 indirect of agent+command+skill");
    expect(mmd).toContain("%% legend: green outline = covered by own eval");
    expect(mmd).toContain("amber dashed = indirect only (expected by another spec, no spec of its own)");
    expect(mmd).toContain("  classDef covered stroke:#16A34A,stroke-width:3px\n  class agent_test_wizard covered");
    expect(mmd).toContain("  classDef indirect stroke:#D97706,stroke-width:3px,stroke-dasharray:6 3\n  class command_summon indirect");
    expect(mmd).toContain("  classDef uncovered stroke:#9CA3AF,stroke-width:2px,stroke-dasharray:4 4\n  class skill_gauge_spec_guard uncovered");
    // S22: stub only — violet dotted, its own class
    expect(mmd).toContain("  classDef stub stroke:#7C3AED,stroke-width:2px,stroke-dasharray:2 2\n  class agent_test_summoner stub");
    expect(mmd).toContain("  classDef failing fill:#FECACA,stroke:#DC2626,stroke-width:3px\n  class agent_test_wizard_test_wizard_composer failing");
  });

  it("labels invoked nodes and observed edges with ×N", () => {
    const mmd = render(overlaid);
    expect(mmd).toContain('agent_test_wizard{{"test-wizard ×42"}}');
    expect(mmd).toContain('skill_gauge_spec_guard["gauge-spec-guard ×17"]');
    expect(mmd).toContain('command_summon(["summon ×5"])');
    expect(mmd).toContain('agent_test_summoner{{"test-summoner"}}');
    expect(mmd).toContain("agent_test_wizard -->|delegates-to ×40| agent_test_wizard_test_wizard_composer");
  });

  it("styles the runtime-only edge orange dotted and the never-invoked edge grey via linkStyle indexes", () => {
    const mmd = render(overlaid);
    const edgeLines = mmd.split("\n").filter((l) => /^ {2}\S+ (-->|-\.->)\|/.test(l));
    const runtimeIdx = edgeLines.findIndex((l) => l.includes("agent_test_wizard -.->|uses-skill ×12| skill_gauge_spec_guard"));
    const neverIdx = edgeLines.findIndex((l) => l.includes("skill_gauge_spec_guard -->|runs-script| script_"));
    expect(runtimeIdx).toBeGreaterThanOrEqual(0);
    expect(neverIdx).toBeGreaterThanOrEqual(0);
    expect(mmd).toContain(`  linkStyle ${runtimeIdx} stroke:#EA580C,stroke-width:2px,stroke-dasharray:2 2`);
    expect(mmd).toContain(`  linkStyle ${neverIdx} stroke:#D1D5DB,stroke-width:1px`);
    expect(mmd.split("\n").filter((l) => l.trim().startsWith("linkStyle"))).toHaveLength(2);
  });

  it("keeps the fence option and the flowchart header working", () => {
    const fenced = render(overlaid, { fence: true });
    expect(fenced.startsWith("```mermaid\n")).toBe(true);
    expect(render(overlaid).split("\n").filter((l) => !l.startsWith("%%"))[0]).toBe("flowchart LR");
  });
});
