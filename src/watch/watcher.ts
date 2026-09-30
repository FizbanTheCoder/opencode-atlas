import path from "node:path";
import { readFile, stat } from "node:fs/promises";
import { watch as chokidarWatch, type FSWatcher } from "chokidar";
import picomatch from "picomatch";
import { DEFAULT_CONFIG, type AtlasConfig } from "../config.js";
import { buildGraph } from "../core/graph.js";
import type { AtlasGraph } from "../core/model.js";
import { parseJsonc, toPosix } from "../core/scanner.js";

/**
 * File watcher (PLAN-parallel §2.3). Watches the OpenCode-relevant part of a project, debounces change bursts,
 * rebuilds the graph with `buildGraph` and emits it. The CLI (`atlas watch`) renders on every `graph`; the
 * dashboard (S6) will forward the same events over SSE.
 */
export interface WatchOptions {
  /** Quiet period after the last file event before a rescan starts. Default 300 ms. */
  debounceMs?: number;
  config?: AtlasConfig;
  /** Poll instead of using native fs events (slower, but reliable on network drives and some CI runners). */
  usePolling?: boolean;
}

export interface AtlasWatcher {
  on(event: "graph", cb: (graph: AtlasGraph, changedPaths: string[]) => void): this;
  on(event: "error", cb: (err: Error) => void): this;
  off(event: "graph", cb: (graph: AtlasGraph, changedPaths: string[]) => void): this;
  off(event: "error", cb: (err: Error) => void): this;
  /** Absolute project root. */
  readonly root: string;
  /** Latest successfully built graph (the initial one right after `watchProject` resolves). */
  readonly graph: AtlasGraph;
  /** Stops watching and waits for a scan in flight; further events are dropped. */
  close(): Promise<void>;
}

type GraphListener = (graph: AtlasGraph, changedPaths: string[]) => void;
type ErrorListener = (err: Error) => void;

const ROOT_FILES = ["package.json"];

/**
 * Which project-relative posix paths matter. Mirrors the globs `scanner.ts` uses (`config.globs`) plus the
 * `instructions` list read from opencode.json(c); the latter is re-read after every scan because editing
 * opencode.json can add new instruction globs.
 */
class Relevance {
  private readonly ignore: (p: string) => boolean;
  private readonly rootFiles: Set<string>;
  private instructionMatch: (p: string) => boolean = () => false;
  /** Directory prefixes (posix, relative) the watcher must descend into because instruction globs live there. */
  bases = new Set<string>();

  constructor(private readonly config: AtlasConfig) {
    this.ignore = picomatch(config.globs.ignore, { dot: true });
    this.rootFiles = new Set([...config.globs.config, ...ROOT_FILES]);
    this.setInstructionPatterns([]);
  }

  setInstructionPatterns(fromConfigFile: string[]): string[] {
    const patterns = [...new Set([...this.config.globs.instructions, ...fromConfigFile].map((p) => toPosix(p).replace(/^\.\//, "")))].filter(Boolean);
    this.instructionMatch = patterns.length ? picomatch(patterns, { dot: true }) : () => false;
    const bases = new Set<string>();
    for (const p of patterns) {
      const { base, isGlob } = picomatch.scan(p);
      const dir = isGlob ? base : path.posix.dirname(p);
      if (dir && dir !== "." && dir !== ".opencode" && !dir.startsWith(".opencode/")) bases.add(dir);
    }
    const added = [...bases].filter((b) => !this.bases.has(b));
    this.bases = bases;
    return added;
  }

  /** True when a change to this file should trigger a rescan. */
  isRelevantFile(rel: string): boolean {
    if (!rel || this.ignore(rel)) return false;
    if (rel === ".opencode" || rel.startsWith(".opencode/")) return true;
    if (!rel.includes("/") && this.rootFiles.has(rel)) return true;
    return this.instructionMatch(rel);
  }

  /** True when chokidar should skip this path entirely (it prunes the traversal, so directories matter here). */
  shouldIgnore(rel: string): boolean {
    if (rel === "") return false;
    if (this.ignore(rel)) return true;
    if (rel === ".opencode" || rel.startsWith(".opencode/")) return false;
    if (!rel.includes("/") && this.rootFiles.has(rel)) return false;
    if (this.instructionMatch(rel)) return false;
    for (const base of this.bases) {
      // ancestors of a base (so the walk reaches it) and anything below it (globstar patterns need the subtree)
      if (base === rel || base.startsWith(rel + "/") || rel.startsWith(base + "/")) return false;
    }
    return true;
  }
}

class ProjectWatcher implements AtlasWatcher {
  readonly root: string;
  graph: AtlasGraph;
  private readonly graphListeners: GraphListener[] = [];
  private readonly errorListeners: ErrorListener[] = [];
  private readonly pending = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private scanning: Promise<void> | undefined;
  private rescanRequested = false;
  private closed = false;
  private fsWatcher: FSWatcher | undefined;

  constructor(
    root: string,
    initial: AtlasGraph,
    private readonly config: AtlasConfig,
    private readonly relevance: Relevance,
    private readonly debounceMs: number,
  ) {
    this.root = root;
    this.graph = initial;
  }

  on(event: "graph", cb: GraphListener): this;
  on(event: "error", cb: ErrorListener): this;
  on(event: "graph" | "error", cb: GraphListener | ErrorListener): this {
    if (event === "graph") this.graphListeners.push(cb as GraphListener);
    else this.errorListeners.push(cb as ErrorListener);
    return this;
  }

  off(event: "graph", cb: GraphListener): this;
  off(event: "error", cb: ErrorListener): this;
  off(event: "graph" | "error", cb: GraphListener | ErrorListener): this {
    const list: unknown[] = event === "graph" ? this.graphListeners : this.errorListeners;
    const i = list.indexOf(cb);
    if (i >= 0) list.splice(i, 1);
    return this;
  }

  attach(fsWatcher: FSWatcher): void {
    this.fsWatcher = fsWatcher;
    fsWatcher.on("all", (_event, p) => {
      const rel = toPosix(path.relative(this.root, p));
      if (this.closed || !this.relevance.isRelevantFile(rel)) return;
      this.pending.add(rel);
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.runScan();
      }, this.debounceMs);
    });
    fsWatcher.on("error", (err) => this.emitError(err instanceof Error ? err : new Error(String(err))));
  }

  emitGraph(graph: AtlasGraph, changedPaths: string[]): void {
    for (const cb of [...this.graphListeners]) cb(graph, changedPaths);
  }

  private emitError(err: Error): void {
    for (const cb of [...this.errorListeners]) cb(err);
  }

  private async runScan(): Promise<void> {
    if (this.closed) return;
    if (this.scanning) {
      this.rescanRequested = true;
      return;
    }
    const changed = [...this.pending].sort();
    this.pending.clear();
    this.scanning = (async () => {
      try {
        const graph = await buildGraph(this.root, this.config);
        if (this.closed) return;
        this.graph = graph;
        await this.refreshInstructionPatterns();
        this.emitGraph(graph, changed);
      } catch (err) {
        for (const c of changed) this.pending.add(c); // keep them for the next report
        this.emitError(err instanceof Error ? err : new Error(String(err)));
      }
    })();
    try {
      await this.scanning;
    } finally {
      this.scanning = undefined;
    }
    if (this.rescanRequested && !this.closed) {
      this.rescanRequested = false;
      await this.runScan();
    }
  }

  /** opencode.json may declare new `instructions` globs → start watching their directories too. */
  async refreshInstructionPatterns(): Promise<void> {
    const added = this.relevance.setInstructionPatterns(await readInstructionPatterns(this.root, this.config));
    if (!this.fsWatcher) return;
    for (const base of added) {
      const abs = path.join(this.root, ...base.split("/"));
      if (await exists(abs)) this.fsWatcher.add(abs);
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.pending.clear();
    await this.fsWatcher?.close();
    if (this.scanning) await this.scanning.catch(() => undefined);
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** `instructions` from the first existing opencode.json(c), like scanner.ts reads it (broken JSON → none). */
async function readInstructionPatterns(root: string, config: AtlasConfig): Promise<string[]> {
  for (const candidate of config.globs.config) {
    const abs = path.join(root, candidate);
    if (!(await exists(abs))) continue;
    try {
      const data = parseJsonc(await readFile(abs, "utf8")) as { instructions?: unknown } | null;
      const declared = data?.instructions;
      return Array.isArray(declared) ? declared.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Builds the graph once (rejects if the project cannot be scanned), then starts chokidar on the project root
 * with a pruning `ignored` matcher: only `.opencode/**`, `opencode.json(c)`, `package.json`, `AGENTS.md` and
 * the `instructions` globs are traversed, so `node_modules` or `src` never get fs watches.
 *
 * The initial graph is emitted on the next macrotask after the promise resolves — attach `on("graph")`
 * synchronously after `await watchProject(...)` (or read `watcher.graph`).
 */
export async function watchProject(rootInput: string, options: WatchOptions = {}): Promise<AtlasWatcher> {
  const root = path.resolve(rootInput);
  const config = options.config ?? DEFAULT_CONFIG;
  const debounceMs = options.debounceMs ?? 300;

  const initial = await buildGraph(root, config);
  const relevance = new Relevance(config);
  relevance.setInstructionPatterns(await readInstructionPatterns(root, config));

  const watcher = new ProjectWatcher(root, initial, config, relevance, debounceMs);
  const ignored = (p: string): boolean => relevance.shouldIgnore(toPosix(path.relative(root, p)));
  const fsWatcher = chokidarWatch(root, {
    ignoreInitial: true,
    ignored,
    awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 },
    ...(options.usePolling ? { usePolling: true, interval: 100 } : {}),
  });
  watcher.attach(fsWatcher);
  await new Promise<void>((resolve, reject) => {
    fsWatcher.once("ready", resolve);
    fsWatcher.once("error", (err) => reject(err instanceof Error ? err : new Error(String(err))));
  });

  setImmediate(() => watcher.emitGraph(initial, []));
  return watcher;
}
