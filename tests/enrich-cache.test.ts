import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONFIG } from "../src/config.js";
import { buildGraph } from "../src/core/graph.js";
import type { AtlasGraph } from "../src/core/model.js";
import { EnrichCache, cacheKey } from "../src/enrich/cache.js";
import { enrichGraph, planEnrichment, selectNodes } from "../src/enrich/index.js";
import type { EnrichInput, EnrichResult, Enricher } from "../src/enrich/llm.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const synthetic = path.join(here, "..", "fixtures", "synthetic");

const empty = (): EnrichResult => ({ findings: [], checkpoints: [], risks: [] });

/** Mock Enricher — never touches the network. Results keyed by nodeId. */
function mockEnricher(results: Record<string, Partial<EnrichResult>> = {}, promptVersion = "test-1") {
  const analyze = vi.fn(async (input: EnrichInput): Promise<EnrichResult> => ({ ...empty(), ...results[input.nodeId] }));
  const enricher: Enricher & { analyze: typeof analyze } = { promptVersion, analyze };
  return enricher;
}

let cacheDir: string;
let graph: AtlasGraph;

beforeEach(async () => {
  cacheDir = await mkdtemp(path.join(os.tmpdir(), "atlas-enrich-"));
  graph = await buildGraph(synthetic, DEFAULT_CONFIG, { now: () => "2026-01-01T00:00:00.000Z" });
});
afterEach(async () => {
  await rm(cacheDir, { recursive: true, force: true });
});

describe("cacheKey", () => {
  it("changes with content, prompt version and model", () => {
    const a = cacheKey("x", "1", "m");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(cacheKey("y", "1", "m")).not.toBe(a);
    expect(cacheKey("x", "2", "m")).not.toBe(a);
    expect(cacheKey("x", "1", "n")).not.toBe(a);
    expect(cacheKey("x", "1", "m")).toBe(a);
  });
});

describe("enrichGraph + cache", () => {
  it("first run calls analyze once per selected node; second run with the same content makes 0 calls and yields the same graph", async () => {
    const selected = selectNodes(graph);
    expect(selected.length).toBeGreaterThan(5);
    expect(selected.every((n) => n.path && ["agent", "skill", "command"].includes(n.kind))).toBe(true);

    const first = mockEnricher({ "agent:worker-a": { summary: "Implements one task.", findings: [{ target: "orchestrator", kind: "mentions", evidence: "escalate to the human", confidence: 0.4 }] } });
    const r1 = await enrichGraph(graph, { enricher: first, model: "mock-model", cache: cacheDir, concurrency: 3 });
    expect(first.analyze).toHaveBeenCalledTimes(selected.length);
    expect(r1.stats).toMatchObject({ apiCalls: selected.length, cacheHits: 0, failed: 0 });
    expect((await readdir(cacheDir)).filter((f) => f.endsWith(".json"))).toHaveLength(selected.length);
    const known = first.analyze.mock.calls[0]![0].known!;
    expect(known.agents.map((a) => a.name)).toContain("orchestrator");
    expect(known.skills).toContain("helper-tools");
    expect(known.stateFiles).toContain(".opencode/state/plan.json");

    const second = mockEnricher();
    const r2 = await enrichGraph(graph, { enricher: second, model: "mock-model", cache: cacheDir });
    expect(second.analyze).toHaveBeenCalledTimes(0);
    expect(r2.stats).toMatchObject({ apiCalls: 0, cacheHits: selected.length });
    expect(r2.graph).toEqual(r1.graph);
    expect(r2.graph.nodes.find((n) => n.id === "agent:worker-a")?.meta.llmSummary).toBe("Implements one task.");
  });

  it("a change in exactly one file causes exactly one call", async () => {
    await enrichGraph(graph, { enricher: mockEnricher(), model: "mock-model", cache: cacheDir });
    const changed = mockEnricher();
    const readContent = async (node: { id: string }, abs: string) => {
      const text = await (await import("node:fs/promises")).readFile(abs, "utf8");
      return node.id === "agent:worker-b" ? text + "\nNew paragraph.\n" : text;
    };
    const r = await enrichGraph(graph, { enricher: changed, model: "mock-model", cache: cacheDir, readContent });
    expect(changed.analyze).toHaveBeenCalledTimes(1);
    expect(changed.analyze.mock.calls[0]![0].nodeId).toBe("agent:worker-b");
    expect(r.stats.cacheHits).toBe(selectNodes(graph).length - 1);
  });

  it("a prompt version bump or a different model invalidates everything", async () => {
    await enrichGraph(graph, { enricher: mockEnricher({}, "v1"), model: "m1", cache: cacheDir });
    const bumped = mockEnricher({}, "v2");
    await enrichGraph(graph, { enricher: bumped, model: "m1", cache: cacheDir });
    expect(bumped.analyze).toHaveBeenCalledTimes(selectNodes(graph).length);
    const otherModel = mockEnricher({}, "v2");
    await enrichGraph(graph, { enricher: otherModel, model: "m2", cache: cacheDir });
    expect(otherModel.analyze).toHaveBeenCalledTimes(selectNodes(graph).length);
  });

  it("--force ignores the cache when reading but still writes fresh entries", async () => {
    await enrichGraph(graph, { enricher: mockEnricher(), model: "mock-model", cache: cacheDir });
    const forced = mockEnricher({ "agent:worker-a": { summary: "forced" } });
    await enrichGraph(graph, { enricher: forced, model: "mock-model", cache: cacheDir, force: true });
    expect(forced.analyze).toHaveBeenCalledTimes(selectNodes(graph).length);
    const plan = await planEnrichment(graph, { enricher: mockEnricher(), model: "mock-model", cache: cacheDir });
    expect(plan.misses).toEqual([]);
    expect(plan.hits.find((h) => h.node.id === "agent:worker-a")?.result.summary).toBe("forced");
  });

  it("--kinds restricts the analysed nodes", async () => {
    const e = mockEnricher();
    await enrichGraph(graph, { enricher: e, model: "mock-model", cache: cacheDir, kinds: ["command"] });
    expect(e.analyze.mock.calls.map((c) => c[0].kind)).toEqual(["command", "command"]);
  });

  it("a failing analysis becomes a warning issue and does not abort the run; nothing is cached for it", async () => {
    const flaky = mockEnricher();
    flaky.analyze.mockImplementation(async (input) => {
      if (input.nodeId === "agent:orchestrator") throw new Error("boom");
      return empty();
    });
    const r = await enrichGraph(graph, { enricher: flaky, model: "mock-model", cache: cacheDir });
    expect(r.stats.failed).toBe(1);
    expect(r.graph.issues.filter((i) => i.rule === "llm-analysis-failed")).toEqual([expect.objectContaining({ severity: "warning", nodeId: "agent:orchestrator", message: expect.stringContaining("boom") })]);
    const retry = mockEnricher();
    await enrichGraph(graph, { enricher: retry, model: "mock-model", cache: cacheDir });
    expect(retry.analyze).toHaveBeenCalledTimes(1);
  });

  it("a credentials error aborts the whole run", async () => {
    const e = mockEnricher();
    e.analyze.mockRejectedValue(new Error("ANTHROPIC_API_KEY is not set"));
    await expect(enrichGraph(graph, { enricher: e, model: "mock-model", cache: cacheDir })).rejects.toThrow(/ANTHROPIC_API_KEY/);
  });

  it("cache entries carry input, model, promptVersion and createdAt; a corrupt entry is a miss", async () => {
    const e = mockEnricher({ "command:deploy": { summary: "Deploys." } }, "pv");
    await enrichGraph(graph, { enricher: e, model: "mock-model", cache: cacheDir });
    const cache = new EnrichCache(cacheDir);
    const call = e.analyze.mock.calls.find((c) => c[0].nodeId === "command:deploy")![0];
    const entry = await cache.get(cacheKey(call.content, "pv", "mock-model"));
    expect(entry).toMatchObject({ input: { nodeId: "command:deploy", path: ".opencode/commands/deploy.md" }, model: "mock-model", promptVersion: "pv", result: { summary: "Deploys." } });
    expect(entry!.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    await (await import("node:fs/promises")).writeFile(cache.file("deadbeef"), "{not json", "utf8");
    expect(await cache.get("deadbeef")).toBeUndefined();
    expect(await cache.get("missing")).toBeUndefined();
  });
});
