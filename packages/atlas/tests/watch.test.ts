import path from "node:path";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AtlasGraph } from "../src/core/model.js";
import { watchProject, type AtlasWatcher } from "../src/watch/watcher.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const synthetic = path.join(here, "..", "fixtures", "synthetic");

/** Polling only under CI: native fs events are fine locally, some CI runners (and network drives) miss them. */
const usePolling = Boolean(process.env.CI);

function waitForGraph(w: AtlasWatcher, pred: (g: AtlasGraph, changed: string[]) => boolean, ms = 5000): Promise<[AtlasGraph, string[]]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      w.off("graph", cb);
      reject(new Error(`no matching graph event within ${ms} ms`));
    }, ms);
    const cb = (g: AtlasGraph, changed: string[]): void => {
      if (!pred(g, changed)) return;
      clearTimeout(timer);
      w.off("graph", cb);
      resolve([g, changed]);
    };
    w.on("graph", cb);
  });
}

const hasEdge = (g: AtlasGraph, from: string, to: string, kind: string) => g.edges.some((e) => e.from === from && e.to === to && e.kind === kind);

describe("watchProject", () => {
  let dir: string;
  let watcher: AtlasWatcher | undefined;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "atlas-watch-"));
    await cp(synthetic, dir, { recursive: true });
  });

  afterEach(async () => {
    await watcher?.close();
    watcher = undefined;
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  });

  it("emits the initial graph right after start, then a new graph with the new edge after a prompt edit", async () => {
    watcher = await watchProject(dir, { debounceMs: 100, usePolling });
    const initial = waitForGraph(watcher, (_g, changed) => changed.length === 0, 2000);
    expect(watcher.graph.nodes.length).toBeGreaterThan(0);
    const [g0, changed0] = await initial;
    expect(changed0).toEqual([]);
    expect(g0).toBe(watcher.graph);
    expect(hasEdge(g0, "agent:worker-a", "agent:worker-b", "delegates-to")).toBe(false);

    const next = waitForGraph(watcher, (g) => hasEdge(g, "agent:worker-a", "agent:worker-b", "delegates-to"));
    const prompt = path.join(dir, ".opencode", "agents", "worker-a.md");
    await writeFile(prompt, (await readFile(prompt, "utf8")) + "\nWhen unsure, ask @worker-b for a second opinion.\n", "utf8");
    const [g1, changed1] = await next;
    expect(changed1).toEqual([".opencode/agents/worker-a.md"]);
    expect(g1).toBe(watcher.graph);
    expect(g1.nodes.length).toBe(g0.nodes.length);
  });

  it("ignores files outside the watched set and coalesces a burst of edits into one scan", async () => {
    watcher = await watchProject(dir, { debounceMs: 150, usePolling });
    await waitForGraph(watcher, (_g, changed) => changed.length === 0, 2000);

    const events: string[][] = [];
    watcher.on("graph", (_g, changed) => events.push(changed));

    // irrelevant: a source file at the root and something under node_modules
    await writeFile(path.join(dir, "index.ts"), "export {};\n", "utf8");
    await cp(path.join(dir, "AGENTS.md"), path.join(dir, "node_modules", "x", "AGENTS.md"), { recursive: true });
    // relevant burst: two files edited within the debounce window
    const deploy = path.join(dir, ".opencode", "commands", "deploy.md");
    await writeFile(deploy, (await readFile(deploy, "utf8")) + "\nSee @worker-b.\n", "utf8");
    await writeFile(path.join(dir, "AGENTS.md"), "# Agents\n\nRun `bash .opencode/scripts/orphan.js` first.\n", "utf8");

    await waitForGraph(watcher, (_g, changed) => changed.includes("AGENTS.md"));
    await new Promise((r) => setTimeout(r, 600));
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual([".opencode/commands/deploy.md", "AGENTS.md"]);
  });

  it("survives a broken opencode.json: reported as a lint issue, not on the error channel", async () => {
    watcher = await watchProject(dir, { debounceMs: 100, usePolling });
    await waitForGraph(watcher, (_g, changed) => changed.length === 0, 2000);
    const errors: Error[] = [];
    watcher.on("error", (e) => errors.push(e));

    // buildGraph is tolerant: a syntax error in opencode.json becomes `config-parse-error`, the graph still arrives
    const cfg = path.join(dir, "opencode.json");
    const original = await readFile(cfg, "utf8");
    await writeFile(cfg, "{ this is not json", "utf8");
    const [g] = await waitForGraph(watcher, (_g, changed) => changed.includes("opencode.json"));
    expect(g.issues.some((i) => i.rule === "config-parse-error")).toBe(true);
    expect(errors).toEqual([]);

    await writeFile(cfg, original, "utf8");
    const [g2] = await waitForGraph(watcher, (_g, changed) => changed.includes("opencode.json"));
    expect(g2.issues.some((i) => i.rule === "config-parse-error")).toBe(false);
  });

  it("close() resolves and no events arrive afterwards", async () => {
    watcher = await watchProject(dir, { debounceMs: 50, usePolling });
    await waitForGraph(watcher, () => true, 2000);
    let after = 0;
    watcher.on("graph", () => after++);
    await watcher.close();
    await writeFile(path.join(dir, "AGENTS.md"), "# changed after close\n", "utf8");
    await new Promise((r) => setTimeout(r, 500));
    expect(after).toBe(0);
    await watcher.close(); // idempotent
  });
});
