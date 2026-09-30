import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { AtlasGraph } from "../src/core/model.js";
import { getRenderer } from "../src/render/index.js";
import { mermaidIdMap, mermaidRenderer, renderMermaid, type MermaidRenderOptions } from "../src/render/mermaid.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const graph = JSON.parse(readFileSync(path.join(here, "fixtures", "graph.small.json"), "utf8")) as AtlasGraph;
const render = (opts: Partial<MermaidRenderOptions> = {}) => renderMermaid(graph, { out: "atlas.mmd", ...opts });

describe("mermaid renderer", () => {
  it("is registered under --format mermaid and writes a single file", async () => {
    expect(getRenderer("mermaid")).toBe(mermaidRenderer);
    const res = await mermaidRenderer.render(graph, { out: "x/atlas.mmd" });
    expect(res.files.map((f) => f.path)).toEqual(["x/atlas.mmd"]);
  });

  it("matches the snapshot", () => {
    expect(render()).toMatchSnapshot();
  });

  it("starts with flowchart LR, has a subgraph per group and no fence by default", () => {
    const mmd = render();
    const lines = mmd.split("\n");
    expect(lines.filter((l) => !l.startsWith("%%"))[0]).toBe("flowchart LR");
    expect(mmd).not.toContain("```");
    expect(lines.filter((l) => l.trim().startsWith("subgraph "))).toEqual(['  subgraph g_test_summoner["test-summoner"]', '  subgraph g_test_wizard["test-wizard"]']);
    expect(lines.filter((l) => l.trim() === "end")).toHaveLength(2);
  });

  it("wraps in a ```mermaid fence when asked", () => {
    const fenced = render({ fence: true });
    expect(fenced.startsWith("```mermaid\n")).toBe(true);
    expect(fenced.endsWith("\n```\n")).toBe(true);
    expect(fenced).toContain(render());
  });

  it("draws static edges with --> and LLM edges with -.->, labelled by kind", () => {
    const mmd = render();
    expect(mmd).toContain("  agent_test_wizard -.->|writes| state_file__opencode_test_wizard_state_json");
    expect(mmd).toContain("  agent_test_wizard -->|mentions| state_file__opencode_test_wizard_state_json");
    expect(mmd.split("\n").filter((l) => l.includes("-.->"))).toHaveLength(1);
    expect(mmd.split("\n").filter((l) => l.includes("-->"))).toHaveLength(graph.edges.length - 1);
  });

  it("assigns one classDef per present kind and a red style to error nodes only", () => {
    const mmd = render();
    const kinds = new Set(graph.nodes.map((n) => n.kind.replace(/-/g, "_")));
    const defs = [...mmd.matchAll(/^ {2}classDef (\w+) /gm)].map((m) => m[1]);
    expect(new Set(defs)).toEqual(kinds);
    expect(mmd).toContain("  style agent_test_summoner stroke:#DC2626,stroke-width:3px");
    expect(mmd.split("\n").filter((l) => l.trim().startsWith("style "))).toHaveLength(1);
  });

  it("uses safe, injective, kind-prefixed ids and escapes quotes in labels", () => {
    const ids = mermaidIdMap(graph.nodes);
    expect(new Set(ids.values()).size).toBe(graph.nodes.length);
    for (const id of ids.values()) expect(id).toMatch(/^[A-Za-z][A-Za-z0-9_]*$/);
    const g: AtlasGraph = { ...graph, nodes: [{ id: 'skill:say "hi"', kind: "skill", name: 'say "hi"', meta: {} }], edges: [], issues: [] };
    expect(renderMermaid(g, { out: "a.mmd" })).toContain('skill_say__hi_["say #quot;hi#quot;"]');
  });

  it("shrinks with --groups, --kinds, --only-issues and --no-llm", () => {
    const full = render();
    expect(render({ groups: ["test-summoner"] }).length).toBeLessThan(full.length);
    expect(render({ groups: ["test-summoner"] })).not.toContain("g_test_wizard");
    const agents = render({ kinds: ["agent"] });
    expect(agents.length).toBeLessThan(full.length);
    expect(agents).not.toContain("classDef skill");
    expect(render({ onlyIssues: true }).length).toBeLessThan(full.length);
    const noLlm = render({ includeLlm: false });
    expect(noLlm.length).toBeLessThan(full.length);
    expect(noLlm).not.toContain("-.->");
  });

  it("reads only the graph — no node:fs import", () => {
    const src = readFileSync(path.join(here, "..", "src", "render", "mermaid.ts"), "utf8");
    expect(src).not.toMatch(/from "(node:)?(fs|fs\/promises|child_process)"/);
    expect(renderMermaid({ ...graph, projectRoot: "Z:/does/not/exist" }, { out: "a.mmd" })).toContain("Z:/does/not/exist");
  });
});
