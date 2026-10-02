import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../src/config.js";
import { buildGraph } from "../src/core/graph.js";
import { lintGraph } from "../src/core/lint.js";
import type { AtlasNode, GroupSource } from "../src/core/model.js";

const here = path.dirname(fileURLToPath(import.meta.url));

const skill = (name: string, group: string, source: GroupSource, suggested: string, confidence: number, extra: Record<string, unknown> = {}): AtlasNode => ({
  id: `skill:${name}`,
  kind: "skill",
  name,
  path: `.opencode/skills/${name}/SKILL.md`,
  summary: "",
  group,
  meta: { groupSource: source, suggestedGroup: suggested, suggestedGroupConfidence: confidence, suggestedGroupSource: "louvain", ...extra },
});
const mismatches = (nodes: AtlasNode[]) => lintGraph(nodes, []).filter((i) => i.rule === "group-mismatch");

describe("group-mismatch and explicit groups (S18)", () => {
  it("heuristic groups keep the warning at any confidence", () => {
    const issues = mismatches([skill("a", "gauge", "prefix", "wizard", 0.5), skill("b", "gauge", "folder", "wizard", 0.9)]);
    expect(issues.map((i) => [i.nodeId, i.severity])).toEqual([["skill:a", "warning"], ["skill:b", "warning"]]);
    expect(issues[0]!.message).toContain("check whether the family assignment is right");
  });

  it("an explicit config group is a decision: weak disagreement is not reported, strong disagreement is info", () => {
    const issues = mismatches([skill("weak", "gauge", "config", "wizard", 0.5), skill("edge", "gauge", "config", "wizard", 0.79), skill("strong", "gauge", "config", "wizard", 0.88), skill("exact", "gauge", "config", "wizard", 0.8)]);
    expect(issues.map((i) => [i.nodeId, i.severity])).toEqual([["skill:strong", "info"], ["skill:exact", "info"]]);
    expect(issues[0]!.message).toContain("explicit in the atlas config");
    expect(issues[0]!.message).toContain('strongly proposes "wizard" (confidence 0.88)');
    // the proposal itself stays on the node for the map / vault to show
    const n = skill("weak", "gauge", "config", "wizard", 0.5);
    mismatches([n]);
    expect(n.meta.suggestedGroup).toBe("wizard");
  });

  it("the LLM proposal is judged the same way", () => {
    const n = skill("x", "gauge", "config", "gauge", 0, { llmGroup: "wizard", llmGroupConfidence: 0.9 });
    expect(mismatches([n]).map((i) => [i.severity, i.message.includes("the LLM layer")])).toEqual([["info", true]]);
    const weak = skill("y", "gauge", "config", "gauge", 0, { llmGroup: "wizard", llmGroupConfidence: 0.4 });
    expect(mismatches([weak])).toEqual([]);
  });

  it("gauge-wizard fixture: assigning the cross-family skills in the config removes their group-mismatch warnings", async () => {
    const root = path.join(here, "..", "fixtures", "gauge-wizard");
    const plain = await buildGraph(root, DEFAULT_CONFIG, { now: () => "2026-01-01T00:00:00.000Z" });
    const warned = plain.issues.filter((i) => i.rule === "group-mismatch" && i.severity === "warning").map((i) => i.nodeId!);
    expect(warned).toContain("skill:gauge-spec-guard");
    const configured = await buildGraph(root, { ...DEFAULT_CONFIG, groups: { shared: ["gauge-spec-guard", "test-wizard-tagger", "test-wizard/test-wizard-tagger"] } }, { now: () => "2026-01-01T00:00:00.000Z" });
    const after = configured.issues.filter((i) => i.rule === "group-mismatch" && ["skill:gauge-spec-guard", "agent:test-wizard/test-wizard-tagger"].includes(i.nodeId!));
    expect(after.every((i) => i.severity === "info")).toBe(true);
    expect(configured.nodes.find((n) => n.id === "skill:gauge-spec-guard")).toMatchObject({ group: "shared", meta: { groupSource: "config" } });
    expect(configured.issues.filter((i) => i.rule === "group-mismatch" && i.severity === "warning").length).toBeLessThan(warned.length);
  });
});
