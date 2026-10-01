import os from "node:os";
import path from "node:path";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UsageRecorder, addUsage, computeCost, formatUsage, readUsage, recordUsage, summarizeUsage } from "../src/usage.js";

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "llm-usage-"));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe("usage registry", () => {
  it("recordUsage appends JSONL (creating dirs), readUsage filters by since/tool, corrupt lines are skipped", () => {
    const logFile = path.join(tmp, "deep", "usage.jsonl");
    recordUsage({ ts: "2026-09-20T10:00:00.000Z", tool: "atlas", role: "enrich", provider: "anthropic", model: "m", caller: "atlas enrich", usage: { input: 10, output: 5 } }, { logFile });
    recordUsage({ ts: "2026-10-01T10:00:00.000Z", tool: "agent-eval", role: "judge", provider: "opencode", model: "opencode/x", caller: "agent-eval run", usage: { input: 7, output: 3, cost: 0.01 } }, { logFile });
    const r = recordUsage({ tool: "atlas", role: "enrich", provider: "anthropic", model: "m", caller: "c", usage: { input: 1, output: 1 } }, { logFile });
    expect(r.ts).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const lines = readFileSync(logFile, "utf8").trim().split("\n");
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[0]!)).toEqual({ ts: "2026-09-20T10:00:00.000Z", tool: "atlas", role: "enrich", provider: "anthropic", model: "m", caller: "atlas enrich", usage: { input: 10, output: 5 } });
    expect(readUsage({ logFile })).toHaveLength(3);
    expect(readUsage({ logFile, since: "2026-10-01T00:00:00Z" })).toHaveLength(2);
    expect(readUsage({ logFile, tool: "agent-eval" })).toHaveLength(1);
    expect(readUsage({ logFile: path.join(tmp, "missing.jsonl") })).toEqual([]);
    // disabled → nothing written
    recordUsage({ tool: "atlas", role: "enrich", provider: "a", model: "m", caller: "c", usage: { input: 1, output: 1 } }, { logFile, disabled: true });
    expect(readUsage({ logFile })).toHaveLength(3);
  });

  it("summarizeUsage groups by tool/role/provider/model with cost totals and unknown-cost counts", () => {
    const records = [
      { ts: "t", tool: "atlas" as const, role: "enrich", provider: "anthropic", model: "m", caller: "c", usage: { input: 10, output: 5 } },
      { ts: "t", tool: "atlas" as const, role: "enrich", provider: "anthropic", model: "m", caller: "c", usage: { input: 20, output: 5, cost: 0.2 } },
      { ts: "t", tool: "agent-eval" as const, role: "judge", provider: "opencode", model: "o/x", caller: "c", usage: { input: 1, output: 1, cost: 0.5, cacheRead: 9 } },
    ];
    const s = summarizeUsage(records);
    expect(s.total).toEqual({ key: "total", calls: 3, usage: { input: 31, output: 11, cacheRead: 9, cacheWrite: 0 }, cost: 0.7, unknownCostCalls: 1 });
    expect(s.buckets).toHaveLength(2);
    expect(s.buckets[0]).toMatchObject({ tool: "agent-eval", role: "judge", provider: "opencode", model: "o/x", calls: 1, cost: 0.5 });
    expect(s.buckets[1]).toMatchObject({ tool: "atlas", role: "enrich", provider: "anthropic", model: "m", calls: 2, cost: 0.2, unknownCostCalls: 1, usage: { input: 30, output: 10 } });
    expect(summarizeUsage(records, ["tool"]).buckets.map((b) => b.key)).toEqual(["agent-eval", "atlas"]);
  });

  it("computeCost uses the model entry or '*', with cache defaults; addUsage merges cost only when present", () => {
    expect(computeCost({ input: 1_000_000, output: 1_000_000 }, { m: { input: 3, output: 15 } }, "m")).toBe(18);
    expect(computeCost({ input: 1_000_000, output: 0, cacheRead: 1_000_000, cacheWrite: 1_000_000 }, { "*": { input: 10, output: 1 } }, "other")).toBeCloseTo(10 + 1 + 12.5, 6);
    expect(computeCost({ input: 1, output: 1 }, undefined, "m")).toBeUndefined();
    expect(computeCost({ input: 1, output: 1 }, { x: { input: 1, output: 1 } }, "m")).toBeUndefined();
    expect(addUsage({ input: 1, output: 2 }, { input: 3, output: 4 })).toEqual({ input: 4, output: 6, cacheRead: 0, cacheWrite: 0 });
    expect(addUsage({ input: 1, output: 2, cost: 0.1 }, { input: 3, output: 4 })).toEqual({ input: 4, output: 6, cacheRead: 0, cacheWrite: 0, cost: 0.1 });
    expect(formatUsage({ input: 1, output: 2, cacheRead: 3, cost: 0.5 })).toBe("in 1 (cache read 3, write 0) out 2 $0.5000");
  });

  it("UsageRecorder sums and writes with the base tool/role/caller", () => {
    const logFile = path.join(tmp, "u.jsonl");
    const rec = new UsageRecorder({ tool: "atlas", role: "enrich", caller: "atlas enrich", project: "/p" }, { logFile });
    rec.record({ provider: "a", model: "m", usage: { input: 1, output: 1, cost: 0.1 }, durationMs: 5, costSource: "pricing" });
    rec.record({ provider: "a", model: "m", usage: { input: 2, output: 2 } });
    expect(rec.calls).toBe(2);
    expect(rec.total).toEqual({ input: 3, output: 3, cacheRead: 0, cacheWrite: 0, cost: 0.1 });
    const rows = readUsage({ logFile });
    expect(rows[0]).toMatchObject({ tool: "atlas", role: "enrich", caller: "atlas enrich", project: "/p", durationMs: 5, costSource: "pricing" });
    expect(rows[1]).not.toHaveProperty("costSource");
  });
});
