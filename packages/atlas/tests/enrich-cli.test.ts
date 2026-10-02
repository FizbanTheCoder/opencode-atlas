import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtemp, rm } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AtlasGraph } from "../src/core/model.js";
import type { EnrichResult, Enricher } from "../src/enrich/llm.js";
import { PROMPT_VERSION } from "../src/enrich/prompt.js";
import { parseKinds, runEnrich } from "../src/cli/commands/enrich.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const synthetic = path.join(here, "..", "fixtures", "synthetic");

let cacheDir: string;
beforeEach(async () => {
  cacheDir = await mkdtemp(path.join(os.tmpdir(), "atlas-enrich-cli-"));
});
afterEach(async () => {
  await rm(cacheDir, { recursive: true, force: true });
});

describe("atlas enrich (runEnrich)", () => {
  it("--dry-run reports N/M and never creates an Enricher (no Anthropic client, no key needed)", async () => {
    const createEnricher = vi.fn<(model: string) => Enricher>();
    const log = vi.fn<(line: string) => void>();
    const r = await runEnrich(synthetic, { dryRun: true, cacheDir, model: "mock-model" }, { createEnricher, log });
    expect(createEnricher).not.toHaveBeenCalled();
    expect(r).toEqual({ needed: 13, cached: 0, apiCalls: 0 });
    expect(log.mock.calls.map((c) => c[0]).join("\n")).toMatch(/13 files need an API call, 0 from cache/);
  });

  it("full run writes the enriched graph, the second --dry-run needs 0 files", async () => {
    const enricher: Enricher = {
      promptVersion: PROMPT_VERSION,
      analyze: async (input): Promise<EnrichResult> =>
        input.nodeId === "agent:worker-a"
          ? { findings: [{ target: "inline-reviewer", kind: "delegates-to", evidence: "pass the diff to the reviewer", confidence: 0.85 }], checkpoints: ["escalate to the human"], risks: [] }
          : { findings: [], checkpoints: [], risks: [] },
    };
    const createEnricher = vi.fn(() => enricher);
    const written: { out: string; graph: AtlasGraph }[] = [];
    const log = vi.fn<(line: string) => void>();
    const r = await runEnrich(synthetic, { cacheDir, model: "mock-model", out: "out/enriched.json", quiet: true }, { createEnricher, log, writeGraph: async (out, graph) => void written.push({ out, graph }) });
    // D-13: the default provider is the OpenCode harness, so the cache key is provider-scoped ("opencode:<model>")
    expect(createEnricher).toHaveBeenCalledWith("opencode:mock-model", expect.objectContaining({ tool: "atlas" }));
    expect(written[0]!.graph.meta).not.toHaveProperty("llm"); // the mock enricher reports no usage
    expect(r.apiCalls).toBe(13);
    expect(written).toHaveLength(1);
    expect(written[0]!.out).toBe(path.resolve("out/enriched.json"));
    const g = written[0]!.graph;
    expect(g.edges.find((e) => e.from === "agent:worker-a" && e.to === "agent:inline-reviewer" && e.kind === "delegates-to")).toMatchObject({ source: "llm", confidence: 0.85 });
    expect(g.nodes.find((n) => n.id === "agent:worker-a")?.meta.checkpoints).toEqual(["escalate to the human"]);
    expect(log.mock.calls.map((c) => c[0]).join("\n")).toMatch(/llm edges: \+1, confirmed static: 0, rejected: 0, unresolved: 0, failed: 0, api calls: 13, cache hits: 0/);

    const again = await runEnrich(synthetic, { dryRun: true, cacheDir, model: "mock-model" }, { createEnricher: vi.fn(), log: vi.fn() });
    expect(again).toEqual({ needed: 0, cached: 13, apiCalls: 0 });
  });

  it("--provider picks a provider from the atlas LLM settings; the cache key is provider-scoped; unknown provider fails before any call", async () => {
    const log = vi.fn<(line: string) => void>();
    const r = await runEnrich(synthetic, { dryRun: true, cacheDir, provider: "opencode", model: "opencode/gpt-5-nano" }, { createEnricher: vi.fn(), log });
    expect(r.needed).toBe(13);
    expect(log.mock.calls.map((c) => c[0]).join("\n")).toMatch(/provider opencode \[cli \(--provider --model\)\], model opencode\/gpt-5-nano/);
    // a result cached under one provider must not be served for another
    const again = await runEnrich(synthetic, { dryRun: true, cacheDir, provider: "claude-code" }, { createEnricher: vi.fn(), log: vi.fn() });
    expect(again).toEqual({ needed: 13, cached: 0, apiCalls: 0 });
    await expect(runEnrich(synthetic, { dryRun: true, cacheDir, provider: "nope" }, { createEnricher: vi.fn(), log: vi.fn() })).rejects.toThrow(/provider "nope" is not configured/);
  });

  it("the default enricher records provider/model/usage in graph.meta.llm", async () => {
    const enricher = { promptVersion: PROMPT_VERSION, usage: { calls: 2, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, cost: 0.01 }, analyze: async (): Promise<EnrichResult> => ({ findings: [], checkpoints: [], risks: [] }) };
    const written: AtlasGraph[] = [];
    await runEnrich(synthetic, { cacheDir, provider: "opencode", quiet: true }, { createEnricher: () => enricher, log: vi.fn(), writeGraph: async (_o, g) => void written.push(g) });
    expect((written[0]!.meta as unknown as { llm: unknown }).llm).toEqual({ provider: "opencode", model: "harness default", usage: { calls: 2, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, cost: 0.01 } });
  });

  it("parseKinds validates the list", () => {
    expect(parseKinds(undefined)).toEqual(["agent", "skill", "command"]);
    expect(parseKinds("agent, command")).toEqual(["agent", "command"]);
    expect(() => parseKinds("agent,banana")).toThrow(/banana/);
  });
});
