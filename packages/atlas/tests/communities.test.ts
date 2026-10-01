import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../src/config.js";
import { COMMUNITY_KINDS, DEFAULT_EDGE_WEIGHTS, detectCommunities, edgeWeight, seededRng, suggestGroups } from "../src/core/communities.js";
import { buildGraph } from "../src/core/graph.js";
import { assignGroups } from "../src/core/groups.js";
import { lintGraph } from "../src/core/lint.js";
import type { AtlasEdge, AtlasGraph, AtlasNode } from "../src/core/model.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const small = (): AtlasGraph => JSON.parse(readFileSync(path.join(here, "fixtures", "graph.small.json"), "utf8")) as AtlasGraph;

const node = (id: string, group?: string, groupSource = "prefix"): AtlasNode => {
  const [kind, ...rest] = id.split(":");
  return { id, kind: kind as AtlasNode["kind"], name: rest.join(":"), meta: group ? { groupSource } : {}, ...(group ? { group } : {}) };
};
const edge = (from: string, to: string, kind: AtlasEdge["kind"], extra: Partial<AtlasEdge> = {}): AtlasEdge => ({ from, to, kind, source: "static", confidence: 1, ...extra });

/** Two families (a-*, b-*) joined by one weak mention; one shared skill pulled harder by family a. */
function twoFamilies(): { nodes: AtlasNode[]; edges: AtlasEdge[] } {
  const nodes = [
    node("agent:a", "a"),
    node("agent:a/a-one", "a", "folder"),
    node("agent:a/a-two", "a", "folder"),
    node("agent:b", "b"),
    node("agent:b/b-one", "b", "folder"),
    node("agent:b/b-two", "b", "folder"),
    node("skill:shared"),
    node("skill:lonely"),
    node("state-file:.opencode/state.json"),
  ];
  const edges = [
    edge("agent:a", "agent:a/a-one", "delegates-to"),
    edge("agent:a", "agent:a/a-two", "delegates-to"),
    edge("agent:b", "agent:b/b-one", "delegates-to"),
    edge("agent:b", "agent:b/b-two", "delegates-to"),
    edge("agent:a/a-one", "skill:shared", "uses-skill"),
    edge("agent:a/a-two", "skill:shared", "uses-skill"),
    edge("agent:b/b-one", "skill:shared", "uses-skill"),
    edge("agent:a/a-two", "agent:b", "mentions"),
    edge("agent:a", "state-file:.opencode/state.json", "writes"),
  ];
  return { nodes, edges };
}

describe("Louvain communities (S9)", () => {
  it("weights edges by kind and scales non-static edges by confidence", () => {
    expect(edgeWeight(edge("a", "b", "delegates-to"))).toBe(3);
    expect(edgeWeight(edge("a", "b", "uses-skill"))).toBe(2);
    expect(edgeWeight(edge("a", "b", "mentions"))).toBe(1);
    expect(edgeWeight(edge("a", "b", "delegates-to", { source: "llm", confidence: 0.5 }))).toBe(1.5);
    expect(edgeWeight(edge("a", "b", "uses-skill", { source: "llm", confidence: 2 }))).toBe(2);
    expect(edgeWeight(edge("a", "b", "mentions"), { ...DEFAULT_EDGE_WEIGHTS, mentions: 0 })).toBe(0);
    expect([...COMMUNITY_KINDS].sort()).toEqual(["agent", "command", "script", "skill"]);
  });

  it("seeded rng is reproducible and uniform-ish", () => {
    const a = seededRng(42);
    const b = seededRng(42);
    const xs = Array.from({ length: 1000 }, () => a());
    expect(xs).toEqual(Array.from({ length: 1000 }, () => b()));
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...xs)).toBeLessThan(1);
    expect(xs.reduce((s, x) => s + x, 0) / xs.length).toBeCloseTo(0.5, 1);
    expect(seededRng(1)()).not.toBe(seededRng(2)());
  });

  it("splits two families, names each after its dominant group and keeps the shared skill with the family that uses it more", () => {
    const { nodes, edges } = twoFamilies();
    const r = detectCommunities(nodes, edges);
    expect(r.communities.map((c) => [c.name, c.members])).toEqual([
      ["a", ["agent:a", "agent:a/a-one", "agent:a/a-two", "skill:shared"]],
      ["b", ["agent:b", "agent:b/b-one", "agent:b/b-two"]],
      ["community-3", ["skill:lonely"]],
    ]);
    expect(r.communities[0]!.confidence).toBe(0.75);
    expect(r.communities[0]!.dominantGroup).toBe("a");
    expect(r.communities[1]!.confidence).toBe(1);
    expect(r.communities[2]!.dominantGroup).toBeUndefined();
    expect(r.modularity).toBeGreaterThan(0);
    // state files never cluster; a singleton community gets no suggestion
    expect(r.byNode.has("state-file:.opencode/state.json")).toBe(false);
    expect(r.byNode.has("skill:lonely")).toBe(false);
    expect(r.byNode.get("skill:shared")?.name).toBe("a");
  });

  it("is deterministic regardless of node/edge input order", () => {
    const { nodes, edges } = twoFamilies();
    const base = detectCommunities(nodes, edges);
    const shuffled = detectCommunities([...nodes].reverse(), [...edges].reverse());
    expect(shuffled.communities).toEqual(base.communities);
    expect(detectCommunities(nodes, edges, { seed: 7 }).communities).toEqual(base.communities);
  });

  it("writes meta.suggestedGroup* and never touches group", () => {
    const { nodes, edges } = twoFamilies();
    const before = nodes.map((n) => n.group);
    suggestGroups(nodes, edges);
    expect(nodes.map((n) => n.group)).toEqual(before);
    const shared = nodes.find((n) => n.id === "skill:shared")!;
    expect(shared.meta).toMatchObject({ suggestedGroup: "a", suggestedGroupConfidence: 0.75, suggestedGroupSource: "louvain", louvainCommunity: 0 });
    expect(nodes.find((n) => n.id === "skill:lonely")!.meta.suggestedGroup).toBeUndefined();
    expect(nodes.find((n) => n.id === "state-file:.opencode/state.json")!.meta.suggestedGroup).toBeUndefined();
    // a node whose assigned group disagrees with its community → lint group-mismatch
    const bOne = nodes.find((n) => n.id === "agent:b/b-one")!;
    bOne.group = "a";
    suggestGroups(nodes, edges);
    const issues = lintGraph(nodes, edges).filter((i) => i.rule === "group-mismatch");
    expect(issues.map((i) => i.nodeId)).toEqual(["agent:b/b-one"]);
    expect(issues[0]!.message).toContain('proposes "b" (confidence 0.67)');
  });

  it("only votes with config/folder/prefix groups; inherited groups do not name a community", () => {
    const nodes = [node("agent:x", "fam", "delegation"), node("agent:y", "fam", "parent"), node("skill:s")];
    const edges = [edge("agent:x", "agent:y", "delegates-to"), edge("agent:y", "skill:s", "uses-skill")];
    const r = detectCommunities(nodes, edges);
    expect(r.communities).toHaveLength(1);
    expect(r.communities[0]!.name).toBe("community-1");
    expect(r.communities[0]!.confidence).toBe(0.33);
    nodes[0]!.meta.groupSource = "config";
    expect(detectCommunities(nodes, edges).communities[0]).toMatchObject({ name: "fam", confidence: 0.67, dominantGroup: "fam" });
  });

  it("handles graphs without clusterable nodes or without edges", () => {
    expect(detectCommunities([node("state-file:x")], [])).toEqual({ communities: [], byNode: new Map(), modularity: 0 });
    const r = detectCommunities([node("agent:a"), node("agent:b")], []);
    expect(r.communities.map((c) => c.members)).toEqual([["agent:a"], ["agent:b"]]);
    expect(r.byNode.size).toBe(0);
    expect(detectCommunities([node("agent:a")], [edge("agent:a", "agent:a", "mentions")]).communities).toHaveLength(1);
  });

  it("is the last step of assignGroups and can be switched off", () => {
    const { nodes, edges } = twoFamilies();
    const plain = nodes.map((n) => ({ ...n, meta: { ...n.meta } }));
    assignGroups(plain, edges, { configGroups: {}, minGroupSize: 2, parentHints: new Map(), louvain: false });
    expect(plain.every((n) => n.meta.suggestedGroup === undefined)).toBe(true);
    const on = nodes.map((n) => ({ ...n, meta: { ...n.meta } }));
    assignGroups(on, edges, { configGroups: {}, minGroupSize: 2, parentHints: new Map() });
    expect(on.find((n) => n.id === "skill:shared")!.meta.suggestedGroup).toBe("a");
  });

  it("gauge-wizard fixture: communities match the snapshot and group-mismatch fires on the cross-family skills", async () => {
    const g = await buildGraph(path.join(here, "..", "fixtures", "gauge-wizard"), DEFAULT_CONFIG, { now: () => "2026-01-01T00:00:00.000Z" });
    const r = detectCommunities(g.nodes, g.edges);
    expect(r.communities.map((c) => ({ name: c.name, confidence: c.confidence, members: c.members }))).toMatchSnapshot();
    const mismatches = g.issues.filter((i) => i.rule === "group-mismatch").map((i) => i.nodeId);
    expect(mismatches).toContain("skill:gauge-spec-guard");
    expect(mismatches).toContain("agent:test-wizard/test-wizard-tagger");
    const tagger = g.nodes.find((n) => n.id === "agent:test-wizard/test-wizard-tagger")!;
    expect(tagger.group).toBe("test-wizard");
    expect(tagger.meta.suggestedGroup).toBe("test-summoner");
    expect(tagger.meta.suggestedGroupSource).toBe("louvain");
  });

  it("small graph fixture: the orchestrator is pulled towards its caller, its subagent keeps the skill and script", () => {
    // 7 clusterable nodes, 6 edges — Louvain cuts the chain summon → summoner → wizard → composer → skill → script in the
    // middle, so the wizard orchestrator lands with the summoner family. Honest for a graph this small; on the real
    // project (gauge-wizard fixture) the families come out as expected.
    const g = small();
    const r = detectCommunities(g.nodes, g.edges);
    const name = (id: string) => r.byNode.get(id)?.name;
    expect(r.communities.map((c) => [c.name, c.confidence, c.members])).toEqual([
      ["test-summoner", 0.67, ["agent:test-summoner", "agent:test-wizard", "command:summon"]],
      ["test-wizard", 1, ["agent:test-wizard/test-wizard-composer", "script:.opencode/skills/gauge-spec-guard/scripts/check-spec.js", "skill:gauge-spec-guard"]],
    ]);
    expect(name("skill:gauge-spec-guard")).toBe("test-wizard");
    expect(name("command:summon")).toBe("test-summoner");
    expect(name("agent:test-wizard")).toBe("test-summoner");
    expect(name("external:skill:code-review")).toBeUndefined();
  });
});
