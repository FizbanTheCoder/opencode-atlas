import { describe, expect, it } from "vitest";
import { changedFields, diffGraphs, formatDiff, isEmptyDiff, summarizeDiff } from "../src/core/diff.js";
import type { AtlasEdge, AtlasGraph, AtlasNode, LintIssue } from "../src/core/model.js";

const node = (id: string, extra: Partial<AtlasNode> = {}): AtlasNode => {
  const [kind, name] = id.split(":") as [AtlasNode["kind"], string];
  return { id, kind, name, meta: {}, ...extra };
};
const edge = (from: string, to: string, kind: AtlasEdge["kind"], extra: Partial<AtlasEdge> = {}): AtlasEdge => ({
  from,
  to,
  kind,
  source: "static",
  confidence: 1,
  ...extra,
});
const issue = (rule: string, nodeId: string, extra: Partial<LintIssue> = {}): LintIssue => ({
  rule,
  severity: "warning",
  message: `${rule} on ${nodeId}`,
  nodeId,
  ...extra,
});

const graph = (nodes: AtlasNode[], edges: AtlasEdge[], issues: LintIssue[]): AtlasGraph => ({
  version: 1,
  projectRoot: "<test>",
  generatedAt: "2026-01-01T00:00:00.000Z",
  nodes,
  edges,
  issues,
  meta: { externalPlugins: [], externalTools: [], instructions: [] },
});

const A = graph(
  [
    node("agent:orchestrator", { path: ".opencode/agents/orchestrator.md", group: "core", summary: "Boss", meta: { mode: "primary", tools: ["a"] } }),
    node("agent:worker-a", { path: ".opencode/agents/worker-a.md", group: "core" }),
    node("skill:old-skill", { path: ".opencode/skills/old-skill/SKILL.md" }),
    node("script:.opencode/scripts/format.sh", { path: ".opencode/scripts/format.sh" }),
  ],
  [
    edge("agent:orchestrator", "agent:worker-a", "delegates-to", { rule: "D1" }),
    edge("agent:worker-a", "skill:old-skill", "uses-skill"),
    edge("agent:worker-a", "script:.opencode/scripts/format.sh", "runs-script"),
  ],
  [issue("orphan-skill", "skill:old-skill", { severity: "info" }), issue("agent-missing-description", "agent:worker-a", { path: ".opencode/agents/worker-a.md", line: 1 })],
);

const B = graph(
  [
    // changed: summary, group, meta.mode and meta.tools; meta.extra added
    node("agent:orchestrator", { path: ".opencode/agents/orchestrator.md", group: "leads", summary: "Boss v2", meta: { mode: "all", tools: ["a", "b"], extra: 1 } }),
    node("agent:worker-a", { path: ".opencode/agents/worker-a.md", group: "core" }),
    // added
    node("agent:worker-b", { path: ".opencode/agents/worker-b.md", group: "core" }),
    node("script:.opencode/scripts/format.sh", { path: ".opencode/scripts/format.sh" }),
    // skill:old-skill removed
  ],
  [
    // same identity, rules differ → not a diff
    edge("agent:orchestrator", "agent:worker-a", "delegates-to", { rule: "D1", rules: ["D1", "D2"] }),
    edge("agent:worker-a", "agent:worker-b", "delegates-to", { rule: "D2" }),
    edge("agent:worker-a", "script:.opencode/scripts/format.sh", "runs-script"),
    edge("agent:worker-b", "agent:worker-a", "mentions", { source: "llm", confidence: 0.7, evidence: "quote" }),
  ],
  [issue("agent-missing-description", "agent:worker-a", { path: ".opencode/agents/worker-a.md", line: 1 }), issue("orphan-agent", "agent:worker-b")],
);

describe("diffGraphs", () => {
  const d = diffGraphs(A, B);

  it("detects added, removed and changed nodes with the changed field list", () => {
    expect(d.addedNodes.map((n) => n.id)).toEqual(["agent:worker-b"]);
    expect(d.removedNodes.map((n) => n.id)).toEqual(["skill:old-skill"]);
    expect(d.changedNodes).toHaveLength(1);
    expect(d.changedNodes[0]!.after.id).toBe("agent:orchestrator");
    expect(d.changedNodes[0]!.fields).toEqual(["summary", "group", "meta.extra", "meta.mode", "meta.tools"]);
  });

  it("identifies edges by from|to|kind and ignores evidence/rule differences", () => {
    expect(d.addedEdges.map((e) => `${e.from}>${e.to}:${e.kind}`)).toEqual([
      "agent:worker-a>agent:worker-b:delegates-to",
      "agent:worker-b>agent:worker-a:mentions",
    ]);
    expect(d.removedEdges.map((e) => `${e.from}>${e.to}:${e.kind}`)).toEqual(["agent:worker-a>skill:old-skill:uses-skill"]);
  });

  it("identifies issues by rule|nodeId|path", () => {
    expect(d.addedIssues.map((i) => i.rule)).toEqual(["orphan-agent"]);
    expect(d.resolvedIssues.map((i) => i.rule)).toEqual(["orphan-skill"]);
  });

  it("is deterministic: input order does not matter, output is sorted by id", () => {
    const shuffled = (g: AtlasGraph): AtlasGraph => ({
      ...g,
      nodes: [...g.nodes].reverse(),
      edges: [...g.edges].reverse(),
      issues: [...g.issues].reverse(),
    });
    expect(diffGraphs(shuffled(A), shuffled(B))).toEqual(d);
    const many = graph([node("skill:z"), node("skill:a"), node("agent:m")], [], []);
    expect(diffGraphs(graph([], [], []), many).addedNodes.map((n) => n.id)).toEqual(["agent:m", "skill:a", "skill:z"]);
  });

  it("returns an empty diff for identical graphs (and ignores generatedAt)", () => {
    const same = diffGraphs(A, { ...A, generatedAt: "2030-01-01T00:00:00.000Z" });
    expect(isEmptyDiff(same)).toBe(true);
    expect(formatDiff(same)).toBe("no changes");
  });

  it("changedFields compares meta shallowly by key and treats undefined like a missing key", () => {
    const x = node("agent:x", { meta: { a: 1, b: undefined } });
    const y = node("agent:x", { meta: { a: 1 } });
    expect(changedFields(x, y)).toEqual([]);
    expect(changedFields(node("agent:x", { path: "p" }), node("agent:x"))).toEqual(["path"]);
  });
});

describe("formatDiff", () => {
  const d = diffGraphs(A, B);
  const text = formatDiff(d);

  it("prints one section per change type with counts and ends with a summary line", () => {
    expect(text).toMatch(/^\+ nodes \(1\)\n  agent:worker-b  \(\.opencode\/agents\/worker-b\.md\)/);
    expect(text).toContain("- nodes (1)\n  skill:old-skill");
    expect(text).toContain("~ nodes (1)\n  agent:orchestrator: summary, group, meta.extra, meta.mode, meta.tools");
    expect(text).toContain("+ edges (2)\n  agent:worker-a -[delegates-to]-> agent:worker-b\n  agent:worker-b -[mentions]-> agent:worker-a  (llm)");
    expect(text).toContain("- edges (1)\n  agent:worker-a -[uses-skill]-> skill:old-skill");
    expect(text).toContain("+ issues (1)\n  warning orphan-agent  agent:worker-b: orphan-agent on agent:worker-b");
    expect(text).toContain("✓ resolved issues (1)\n  info orphan-skill  skill:old-skill: orphan-skill on skill:old-skill");
    expect(text.trimEnd().split("\n").at(-1)).toBe("+1/-1 nodes, ~1 nodes, +2/-1 edges, +1/-1 issues");
    expect(summarizeDiff(d)).toBe("+1/-1 nodes, ~1 nodes, +2/-1 edges, +1/-1 issues");
  });

  it("omits empty sections", () => {
    const onlyAdded = diffGraphs(graph([], [], []), graph([node("agent:solo")], [], []));
    expect(formatDiff(onlyAdded)).toBe("+ nodes (1)\n  agent:solo\n\n+1/-0 nodes, ~0 nodes, +0/-0 edges, +0/-0 issues");
  });
});
