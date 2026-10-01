import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { AtlasGraph } from "../src/core/model.js";
import { getRenderer } from "../src/render/index.js";
import { gitHead, godNodes, graphifyRenderer, renderGraphify, toGraphify, toGraphifyLinks, type GraphifyGraph } from "../src/render/graphify.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const load = (): AtlasGraph => JSON.parse(readFileSync(path.join(here, "fixtures", "graph.small.json"), "utf8")) as AtlasGraph;
const graph = load();

async function render(opts: Record<string, unknown> = {}): Promise<{ data: GraphifyGraph; report: string; note?: string }> {
  const res = await renderGraphify(graph, { out: "graphify-out", builtAtCommit: null, ...opts });
  const files = Object.fromEntries(res.files.map((f) => [f.path, f.content]));
  return { data: JSON.parse(files["graph.json"]!) as GraphifyGraph, report: files["GRAPH_REPORT.md"]!, ...(res.note !== undefined ? { note: res.note } : {}) };
}

/** The shape graphify's `build_from_json` / `node_link_graph(data, edges="links")` expects. */
function validateShape(data: GraphifyGraph): void {
  expect(data.directed).toBe(true);
  expect(data.multigraph).toBe(false);
  expect(Array.isArray(data.nodes)).toBe(true);
  expect(Array.isArray(data.links)).toBe(true);
  expect(data.hyperedges).toEqual([]);
  expect(data.built_at_commit === null || /^[0-9a-f]{40}$/.test(data.built_at_commit)).toBe(true);
  const ids = data.nodes.map((n) => n.id);
  expect(new Set(ids).size).toBe(ids.length);
  const idSet = new Set(ids);
  const pairs = new Set<string>();
  for (const n of data.nodes) {
    expect(typeof n.label).toBe("string");
    expect(n.file_type).toBe("concept");
    expect(typeof n.atlas_kind).toBe("string");
    expect(n.norm_label).toBe(n.norm_label.toLowerCase());
  }
  for (const l of data.links) {
    expect(idSet.has(l.source), l.source).toBe(true);
    expect(idSet.has(l.target), l.target).toBe(true);
    expect(["EXTRACTED", "INFERRED"]).toContain(l.confidence);
    expect(l.confidence_score).toBeGreaterThan(0);
    expect(l.confidence_score).toBeLessThanOrEqual(1);
    expect(typeof l.relation).toBe("string");
    const key = `${l.source}->${l.target}`;
    expect(pairs.has(key), `duplicate link ${key}`).toBe(false);
    pairs.add(key);
  }
}

describe("graphify renderer", () => {
  it("is registered under --format graphify as a directory format with two out-relative files", async () => {
    expect(getRenderer("graphify")).toBe(graphifyRenderer);
    expect(graphifyRenderer.outputKind).toBe("dir");
    const res = await graphifyRenderer.render(graph, { out: "C:/somewhere/graphify-out", builtAtCommit: null } as never);
    expect(res.files.map((f) => f.path)).toEqual(["graph.json", "GRAPH_REPORT.md"]);
    for (const f of res.files) expect(path.isAbsolute(f.path)).toBe(false);
    expect(res.note).toContain("graphify export html");
  });

  it("matches the snapshot", async () => {
    const { data, report } = await render();
    expect(data).toMatchSnapshot();
    expect(report).toMatchSnapshot();
  });

  it("passes the graphify shape validation", async () => {
    const { data } = await render();
    validateShape(data);
    expect(data.nodes).toHaveLength(graph.nodes.length);
    expect(data.nodes.map((n) => n.id)).toEqual([...data.nodes.map((n) => n.id)].sort());
  });

  it("maps atlas fields onto graphify fields", async () => {
    const { data } = await render();
    const wizard = data.nodes.find((n) => n.id === "agent:test-wizard")!;
    expect(wizard).toMatchObject({ label: "test-wizard", file_type: "concept", atlas_kind: "agent", source_file: ".opencode/agents/test-wizard.md", group: "test-wizard", norm_label: "test-wizard" });
    expect(wizard.summary).toContain("Orchestrates");
    const mcp = data.nodes.find((n) => n.id === "mcp-server:context7")!;
    expect(mcp.source_file).toBeUndefined();
    expect(mcp.community).toBeUndefined();
    const dlg = data.links.find((l) => l.source === "agent:test-summoner" && l.target === "agent:test-wizard")!;
    expect(dlg).toMatchObject({ relation: "delegates-to", confidence: "EXTRACTED", confidence_score: 1, atlas_source: "static" });
    expect(dlg.source_location).toContain("permission.task");
    expect(dlg.atlas_relations).toBeUndefined();
  });

  it("collapses parallel atlas edges into one link, static first, listing every kind", () => {
    const links = toGraphifyLinks(graph.edges.filter((e) => e.to === "state-file:.opencode/test-wizard-state.json"));
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ relation: "mentions", confidence: "EXTRACTED", atlas_source: "static", atlas_relations: ["mentions", "writes"] });
    const llmOnly = toGraphifyLinks(graph.edges.filter((e) => e.source === "llm"));
    expect(llmOnly[0]).toMatchObject({ relation: "writes", confidence: "INFERRED", confidence_score: 0.8, atlas_source: "llm" });
    expect(llmOnly[0]!.source_location).toContain("After each checkpoint");
  });

  it("assigns Louvain communities to agents/skills/commands/scripts, named after the dominant group", async () => {
    const { data } = await render();
    const byId = Object.fromEntries(data.nodes.map((n) => [n.id, n]));
    expect(byId["skill:gauge-spec-guard"]!.community_name).toBe("test-wizard");
    expect(byId["skill:gauge-spec-guard"]!.community).toBe(byId["agent:test-wizard/test-wizard-composer"]!.community);
    expect(byId["command:summon"]!.community_name).toBe("test-summoner");
    expect(byId["command:summon"]!.community).toBe(byId["agent:test-summoner"]!.community);
    expect(byId["command:summon"]!.community).not.toBe(byId["skill:gauge-spec-guard"]!.community);
    expect(byId["state-file:.opencode/test-wizard-state.json"]!.community).toBeUndefined();
    expect(byId["external:skill:code-review"]!.community).toBeUndefined();
  });

  it("prefers the communities atlas stored in meta.louvainCommunity over a fresh detection", () => {
    const g = load();
    for (const n of g.nodes) {
      if (n.kind === "agent" || n.kind === "skill" || n.kind === "command" || n.kind === "script") {
        n.meta.louvainCommunity = 0;
        n.meta.suggestedGroup = "everything";
        n.meta.suggestedGroupConfidence = 0.5;
      }
    }
    const data = toGraphify(g, null);
    const clustered = data.nodes.filter((n) => n.community !== undefined);
    expect(clustered.length).toBe(6);
    expect(new Set(clustered.map((n) => n.community_name))).toEqual(new Set(["everything"]));
  });

  it("writes a report with god nodes, groups, communities, issues and the how-to-open section", async () => {
    const { report } = await render();
    expect(report).toContain("# Graph report (opencode-atlas → graphify)");
    expect(report).toContain("- built_at_commit: _unknown");
    expect(report).toContain("## God nodes (highest degree)");
    expect(report).toContain("| 1 | `agent:test-wizard` | agent | test-wizard | 1 | 3 | 4 |");
    expect(report).toContain("| test-wizard | 5 | agent 2, script 1, skill 1, state-file 1 |");
    expect(report).toContain("## Communities (Louvain, structural)");
    expect(report).toContain("| 0 | test-summoner | 0.67 | 3 | `agent:test-summoner`, `agent:test-wizard`, `command:summon` |");
    expect(report).toContain("| 1 | test-wizard | 1.00 | 3 |");
    expect(report).toContain("1 node(s) sit in a community named after another group (lint `group-mismatch`):");
    expect(report).toContain("- `agent:test-wizard` — group `test-wizard` (unknown), community says `test-summoner`");
    expect(report).toContain("| error | `skill-unresolved-reference` | 1 | `test-summoner` |");
    expect(report).toContain("graphify export html graph.json");
    expect(report).toContain("force=True");
    expect(godNodes(graph, 1)[0]!.node.id).toBe("agent:test-wizard");
  });

  it("flags nodes whose group disagrees with the community in the report", async () => {
    const g = load();
    g.nodes.find((n) => n.id === "skill:gauge-spec-guard")!.group = "test-summoner";
    const res = await renderGraphify(g, { out: "o", builtAtCommit: null });
    const report = res.files[1]!.content;
    expect(report).toContain("2 node(s) sit in a community named after another group (lint `group-mismatch`):");
    expect(report).toContain("- `skill:gauge-spec-guard` — group `test-summoner` (unknown), community says `test-wizard`");
    const clean = await renderGraphify(load(), { out: "o", builtAtCommit: null, groups: ["test-summoner"] });
    expect(clean.files[1]!.content).toContain("Every grouped node sits in a community named after its own group.");
  });

  it("honours the shared filters (--groups, --kinds, --no-llm, --only-issues)", async () => {
    const wizard = await render({ groups: ["test-wizard"] });
    validateShape(wizard.data);
    expect(wizard.data.nodes.every((n) => n.group === "test-wizard")).toBe(true);
    const noLlm = await render({ includeLlm: false });
    expect(noLlm.data.links.some((l) => l.confidence === "INFERRED")).toBe(false);
    expect(noLlm.data.links.find((l) => l.target === "state-file:.opencode/test-wizard-state.json")!.atlas_relations).toBeUndefined();
    const agents = await render({ kinds: ["agent"] });
    expect(agents.data.nodes.map((n) => n.atlas_kind)).toEqual(["agent", "agent", "agent"]);
    const issues = await render({ onlyIssues: true });
    expect(issues.data.nodes.length).toBeLessThan(graph.nodes.length);
    expect(issues.data.nodes.map((n) => n.id)).toContain("agent:test-summoner");
  });

  it("built_at_commit: explicit value wins, git HEAD of a repo is a sha, a non-repo yields null", async () => {
    const res = await renderGraphify(graph, { out: "o", builtAtCommit: "0123456789abcdef0123456789abcdef01234567" });
    expect((JSON.parse(res.files[0]!.content) as GraphifyGraph).built_at_commit).toBe("0123456789abcdef0123456789abcdef01234567");
    expect(res.note).toContain("0123456789ab");
    const head = await gitHead(here);
    expect(head === null || /^[0-9a-f]{40}$/.test(head)).toBe(true);
    expect(await gitHead("Z:/does/not/exist")).toBeNull();
    const fake = await renderGraphify({ ...graph, projectRoot: "Z:/does/not/exist" }, { out: "o" });
    expect((JSON.parse(fake.files[0]!.content) as GraphifyGraph).built_at_commit).toBeNull();
    expect(fake.note).toContain("built_at_commit: null");
  });

  it("never spawns Python and reads only the graph (git is the only process)", () => {
    const src = readFileSync(path.join(here, "..", "src", "render", "graphify.ts"), "utf8");
    expect(src).not.toMatch(/python|spawn\(|exec\(|from "(node:)?(fs|fs\/promises|path)"/);
    expect(src).toMatch(/execFile\("git", \["rev-parse", "HEAD"\]/);
  });
});
