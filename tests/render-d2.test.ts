import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { AtlasGraph } from "../src/core/model.js";
import { d2IdMap, d2Renderer, renderD2, truncate } from "../src/render/d2.js";
import { getRenderer } from "../src/render/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const graph = JSON.parse(readFileSync(path.join(here, "fixtures", "graph.small.json"), "utf8")) as AtlasGraph;
const render = (opts: Partial<Parameters<typeof renderD2>[1]> = {}) => renderD2(graph, { out: "atlas.d2", ...opts });

describe("d2 renderer", () => {
  it("is registered under --format d2 and writes a single file", async () => {
    expect(getRenderer("d2")).toBe(d2Renderer);
    expect(d2Renderer.outputKind).toBe("file");
    const res = await d2Renderer.render(graph, { out: "x/atlas.d2", svg: false } as never);
    expect(res.files.map((f) => f.path)).toEqual(["x/atlas.d2"]);
    expect(res.note).toBeUndefined();
  });

  it("matches the snapshot", () => {
    expect(render()).toMatchSnapshot();
  });

  it("uses safe identifiers: a kind prefix, [a-z0-9_] only, injective", () => {
    const ids = d2IdMap(graph.nodes);
    expect(ids.size).toBe(graph.nodes.length);
    expect(new Set(ids.values()).size).toBe(graph.nodes.length);
    for (const id of ids.values()) expect(id).toMatch(/^[a-z][a-z0-9_]*$/);
    expect(ids.get("agent:test-wizard/test-wizard-composer")).toBe("agent_test_wizard_test_wizard_composer");
    // names that only differ by characters D2 cannot carry still get distinct ids
    const clash = d2IdMap([
      { id: "skill:a-b", kind: "skill", name: "a-b", meta: {} },
      { id: "skill:a_b", kind: "skill", name: "a_b", meta: {} },
      { id: "skill:A/B", kind: "skill", name: "A/B", meta: {} },
    ]);
    expect([...clash.values()]).toEqual(["skill_a_b", "skill_a_b_2", "skill_a_b_3"]);
  });

  it("puts grouped nodes in containers and ungrouped nodes at top level", () => {
    const d2 = render();
    expect(d2).toMatch(/^grp_test_wizard: "test-wizard" \{\n {2}agent_test_wizard: "test-wizard" \{/m);
    expect(d2).toMatch(/^plugin_notify: "notify" \{/m);
    expect(d2).toContain("grp_test_summoner.agent_test_summoner -> grp_test_wizard.agent_test_wizard: delegates-to");
    expect(d2).toContain("instruction_file_agents_md -> grp_test_wizard.skill_gauge_spec_guard: mentions");
  });

  it("dashes LLM edges, outlines error nodes and truncates tooltips to 60 chars", () => {
    const d2 = render();
    const llm = d2.split("\n").filter((l) => l.includes("{ class: llm }"));
    expect(llm).toEqual(["grp_test_wizard.agent_test_wizard -> grp_test_wizard.state_file__opencode_test_wizard_state_json: writes { class: llm }"]);
    expect(d2).toContain("agent_test_summoner: \"test-summoner\" {\n    class: [agent; error]");
    expect(d2).not.toContain("agent_test_wizard: \"test-wizard\" {\n    class: [agent; error]");
    for (const m of d2.matchAll(/tooltip: "(.*)"$/gm)) expect(m[1]!.length).toBeLessThanOrEqual(60);
    expect(truncate("x".repeat(61))).toHaveLength(60);
    expect(truncate("short")).toBe("short");
  });

  it("escapes quotes and backslashes in labels", () => {
    const g: AtlasGraph = { ...graph, nodes: [{ id: 'skill:say "hi"\\now', kind: "skill", name: 'say "hi"\\now', meta: {} }], edges: [], issues: [] };
    expect(renderD2(g, { out: "a.d2" })).toContain('skill_say__hi__now: "say \\"hi\\"\\\\now"');
  });

  it("shrinks with --groups, --only-issues and --no-llm", () => {
    const full = render();
    const wizard = render({ groups: ["test-wizard"] });
    expect(wizard.length).toBeLessThan(full.length);
    expect(wizard).not.toContain("grp_test_summoner");
    expect(wizard).toContain("grp_test_wizard");

    const issues = render({ onlyIssues: true });
    expect(issues.length).toBeLessThan(full.length);
    expect(issues).not.toContain("plugin_notify");
    expect(issues).toContain("agent_test_summoner");

    const noLlm = render({ includeLlm: false });
    expect(noLlm.length).toBeLessThan(full.length);
    expect(noLlm).not.toContain("class: llm }");
  });

  it("reads only the graph — no node:fs import, no project access", () => {
    const src = readFileSync(path.join(here, "..", "src", "render", "d2.ts"), "utf8");
    expect(src).not.toMatch(/from "(node:)?fs(\/promises)?"/);
    const detached: AtlasGraph = { ...graph, projectRoot: "Z:/does/not/exist" };
    expect(renderD2(detached, { out: "a.d2" })).toContain("Z:/does/not/exist");
  });
});
