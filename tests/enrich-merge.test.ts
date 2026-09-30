import { describe, expect, it } from "vitest";
import type { AtlasGraph } from "../src/core/model.js";
import { mergeEnrichment, MAX_LLM_CONFIDENCE, type EnrichOutcome } from "../src/enrich/merge.js";
import type { EnrichResult } from "../src/enrich/llm.js";

/** Hand-written graph (not a fixture scan) so lint changes from S4 cannot break these tests. */
function smallGraph(): AtlasGraph {
  return {
    version: 1,
    projectRoot: "<test>",
    generatedAt: "2026-01-01T00:00:00.000Z",
    nodes: [
      { id: "agent:test-wizard", kind: "agent", name: "test-wizard", path: ".opencode/agents/test-wizard.md", summary: "Orchestrator.", meta: {}, group: "test-wizard" },
      { id: "agent:test-wizard/test-wizard-tagger", kind: "agent", name: "test-wizard/test-wizard-tagger", path: ".opencode/agents/test-wizard/test-wizard-tagger.md", meta: { shortName: "test-wizard-tagger" }, group: "test-wizard" },
      { id: "agent:reviewer", kind: "agent", name: "reviewer", path: ".opencode/agents/reviewer.md", meta: {} },
      { id: "skill:coding-conventions", kind: "skill", name: "coding-conventions", path: ".opencode/skills/dir-vs-name/SKILL.md", meta: { dirName: "dir-vs-name" } },
      { id: "command:opsx-apply", kind: "command", name: "opsx-apply", path: ".opencode/commands/opsx-apply.md", meta: {} },
      { id: "state-file:.opencode/test-wizard-state.json", kind: "state-file", name: ".opencode/test-wizard-state.json", path: ".opencode/test-wizard-state.json", meta: { exists: true } },
    ],
    edges: [
      { from: "agent:test-wizard", to: "agent:test-wizard/test-wizard-tagger", kind: "delegates-to", source: "static", confidence: 1, rule: "D1", rules: ["D1"], evidence: "x:1: permission.task" },
      { from: "agent:test-wizard", to: "state-file:.opencode/test-wizard-state.json", kind: "mentions", source: "static", confidence: 1, rule: "D15", rules: ["D15"], evidence: "x:2: `.opencode/test-wizard-state.json`" },
    ],
    issues: [],
    meta: { externalPlugins: [], externalTools: [], instructions: [] },
  };
}

const empty = (): EnrichResult => ({ findings: [], checkpoints: [], risks: [] });
const outcome = (nodeId: string, partial: Partial<EnrichResult>): EnrichOutcome => ({ nodeId, result: { ...empty(), ...partial } });
const edge = (g: AtlasGraph, from: string, to: string, kind: string) => g.edges.filter((e) => e.from === from && e.to === to && e.kind === kind);

describe("mergeEnrichment — edges", () => {
  it("does not duplicate an existing static edge; only appends rule LLM", () => {
    const g = mergeEnrichment(smallGraph(), [
      outcome("agent:test-wizard", { findings: [{ target: "test-wizard-tagger", kind: "delegates-to", evidence: "hand the spec to the tagger", confidence: 0.9 }] }),
    ]);
    const e = edge(g, "agent:test-wizard", "agent:test-wizard/test-wizard-tagger", "delegates-to");
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ source: "static", confidence: 1, rule: "D1", rules: ["D1", "LLM"], evidence: "x:1: permission.task" });
    expect(g.llmStats).toMatchObject({ llmEdges: 0, confirmed: 1, rejected: 0, unresolved: 0 });
  });

  it("adds a new llm edge with confidence clamped to 0.95 and the quote as evidence", () => {
    const g = mergeEnrichment(smallGraph(), [outcome("agent:test-wizard", { findings: [{ target: "@reviewer", kind: "delegates-to", evidence: "pass the diff to the reviewer", confidence: 1 }] })]);
    const e = edge(g, "agent:test-wizard", "agent:reviewer", "delegates-to");
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ source: "llm", confidence: MAX_LLM_CONFIDENCE, evidence: "pass the diff to the reviewer", rule: "LLM", rules: ["LLM"] });
    expect(g.meta.llmEdges).toBe(1);
  });

  it("rejects findings without evidence and counts them in meta.llmRejected", () => {
    const g = mergeEnrichment(smallGraph(), [
      outcome("agent:test-wizard", {
        findings: [
          { target: "reviewer", kind: "delegates-to", evidence: "", confidence: 0.9 },
          { target: "reviewer", kind: "delegates-to", evidence: "   ", confidence: 0.9 },
        ],
      }),
    ]);
    expect(edge(g, "agent:test-wizard", "agent:reviewer", "delegates-to")).toEqual([]);
    expect(g.meta.llmRejected).toBe(2);
    expect(g.issues).toEqual([]);
  });

  it("rejects a quote that is not in the file when contents are supplied (whitespace-insensitive otherwise)", () => {
    const contents = new Map([["agent:test-wizard", "line one\nWhen done,   pass the diff\nto the reviewer.\n"]]);
    const g = mergeEnrichment(
      smallGraph(),
      [
        outcome("agent:test-wizard", {
          findings: [
            { target: "reviewer", kind: "delegates-to", evidence: "pass the diff to the reviewer", confidence: 0.8 },
            { target: "reviewer", kind: "mentions", evidence: "this sentence was hallucinated", confidence: 0.8 },
          ],
        }),
      ],
      { contents },
    );
    expect(edge(g, "agent:test-wizard", "agent:reviewer", "delegates-to")).toHaveLength(1);
    expect(edge(g, "agent:test-wizard", "agent:reviewer", "mentions")).toEqual([]);
    expect(g.meta.llmRejected).toBe(1);
  });

  it("reports an unknown target as issue llm-unresolved-reference (warning, with the quote) and creates no external node", () => {
    const g = mergeEnrichment(smallGraph(), [outcome("agent:test-wizard", { findings: [{ target: "ghost-agent", kind: "delegates-to", evidence: "ask the ghost agent", confidence: 0.6 }] })]);
    expect(g.nodes).toHaveLength(smallGraph().nodes.length);
    expect(g.nodes.some((n) => n.kind === "external")).toBe(false);
    expect(g.issues).toEqual([expect.objectContaining({ rule: "llm-unresolved-reference", severity: "warning", nodeId: "agent:test-wizard", path: ".opencode/agents/test-wizard.md", message: expect.stringContaining('"ask the ghost agent"') })]);
    expect(g.issues[0]!.message).toContain("ghost-agent");
    expect(g.meta.llmUnresolved).toBe(1);
  });

  it("turns a static `mentions` of a state file into an additional reads/writes llm edge (D-5 option b)", () => {
    const g = mergeEnrichment(smallGraph(), [
      outcome("agent:test-wizard", {
        findings: [
          { target: "test-wizard-state.json", kind: "writes", evidence: "update the checkpoint in test-wizard-state.json", confidence: 0.8 },
          { target: ".opencode/test-wizard-state.json", kind: "reads", evidence: "resume from the state file", confidence: 0.7 },
        ],
      }),
    ]);
    const to = "state-file:.opencode/test-wizard-state.json";
    expect(edge(g, "agent:test-wizard", to, "mentions")).toHaveLength(1);
    expect(edge(g, "agent:test-wizard", to, "mentions")[0]!.source).toBe("static");
    expect(edge(g, "agent:test-wizard", to, "writes")[0]).toMatchObject({ source: "llm", confidence: 0.8 });
    expect(edge(g, "agent:test-wizard", to, "reads")[0]).toMatchObject({ source: "llm", confidence: 0.7 });
  });

  it("resolves skills by directory name and commands with a leading slash; drops self-references", () => {
    const g = mergeEnrichment(smallGraph(), [
      outcome("agent:reviewer", {
        findings: [
          { target: "dir-vs-name", kind: "uses-skill", evidence: "load the dir-vs-name skill", confidence: 0.7 },
          { target: "/opsx-apply", kind: "invokes-command", evidence: "then run the apply command", confidence: 0.6 },
          { target: "reviewer", kind: "mentions", evidence: "you are the reviewer", confidence: 0.6 },
        ],
      }),
    ]);
    expect(edge(g, "agent:reviewer", "skill:coding-conventions", "uses-skill")).toHaveLength(1);
    expect(edge(g, "agent:reviewer", "command:opsx-apply", "invokes-command")).toHaveLength(1);
    expect(g.edges.some((e) => e.from === "agent:reviewer" && e.to === "agent:reviewer")).toBe(false);
    expect(g.meta.llmRejected).toBe(1);
  });
});

describe("mergeEnrichment — node fields", () => {
  it("keeps the frontmatter summary and stores the LLM one in meta.llmSummary; fills a missing summary with summarySource llm", () => {
    const g = mergeEnrichment(smallGraph(), [outcome("agent:test-wizard", { summary: "Runs the wizard." }), outcome("agent:reviewer", { summary: "Reviews diffs." })]);
    const wizard = g.nodes.find((n) => n.id === "agent:test-wizard")!;
    const reviewer = g.nodes.find((n) => n.id === "agent:reviewer")!;
    expect(wizard.summary).toBe("Orchestrator.");
    expect(wizard.meta.llmSummary).toBe("Runs the wizard.");
    expect(wizard.meta.summarySource).toBeUndefined();
    expect(reviewer.summary).toBe("Reviews diffs.");
    expect(reviewer.meta.summarySource).toBe("llm");
  });

  it("assigns a group only when the node has none (D-6), otherwise records a suggestion", () => {
    const g = mergeEnrichment(smallGraph(), [
      outcome("agent:reviewer", { group: "review", groupConfidence: 0.8 }),
      outcome("agent:test-wizard", { group: "wizardry", groupConfidence: 0.4 }),
    ]);
    const reviewer = g.nodes.find((n) => n.id === "agent:reviewer")!;
    const wizard = g.nodes.find((n) => n.id === "agent:test-wizard")!;
    expect(reviewer.group).toBe("review");
    expect(reviewer.meta).toMatchObject({ groupSource: "llm", groupConfidence: 0.8 });
    expect(wizard.group).toBe("test-wizard");
    expect(wizard.meta).toMatchObject({ llmGroupSuggestion: "wizardry", llmGroupConfidence: 0.4 });
    expect(wizard.meta.groupSource).toBeUndefined();
  });

  it("stores checkpoints and risks in meta and does not mutate the input graph", () => {
    const input = smallGraph();
    const snapshot = JSON.stringify(input);
    const g = mergeEnrichment(input, [outcome("agent:test-wizard", { checkpoints: ["asks before overwriting specs"], risks: ["deletes build/ without confirmation"], findings: [{ target: "reviewer", kind: "mentions", evidence: "q", confidence: 0.5 }] })]);
    const wizard = g.nodes.find((n) => n.id === "agent:test-wizard")!;
    expect(wizard.meta.checkpoints).toEqual(["asks before overwriting specs"]);
    expect(wizard.meta.risks).toEqual(["deletes build/ without confirmation"]);
    expect(wizard.meta.llm).toEqual({ edges: 1, confirmed: 0, rejected: 0, unresolved: 0 });
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(g.meta.llmEnrichedNodes).toBe(1);
  });

  it("ignores results for unknown node ids", () => {
    const g = mergeEnrichment(smallGraph(), [outcome("agent:nope", { summary: "x" })]);
    expect(g.meta.llmEnrichedNodes).toBe(0);
    expect(g.edges).toHaveLength(2);
  });
});
