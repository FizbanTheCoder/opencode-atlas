import path from "node:path";
import { readFile } from "node:fs/promises";
import type { AtlasGraph, AtlasNode, LintIssue, NodeKind } from "../core/model.js";
import { EnrichCache, cacheKey, defaultCacheDir } from "./cache.js";
import type { EnrichResult, Enricher } from "./llm.js";
import { DEFAULT_ENRICH_KINDS, mergeEnrichment, type EnrichOutcome, type MergeStats } from "./merge.js";
import type { KnownEntities } from "./prompt.js";

export { AnthropicEnricher, DEFAULT_MODEL, normalizeEnrichResult, type AnthropicEnricherOptions, type Effort, type EnrichFinding, type EnrichInput, type EnrichResult, type Enricher, type TokenUsage } from "./llm.js";
export { EnrichCache, cacheKey, defaultCacheDir, type CacheEntry } from "./cache.js";
export { DEFAULT_ENRICH_KINDS, MAX_LLM_CONFIDENCE, mergeEnrichment, type EnrichOutcome, type LlmProjectMeta, type MergeOptions, type MergeStats } from "./merge.js";
export { PROMPT_VERSION, SYSTEM_PROMPT, buildUserMessage, formatKnownEntities, type KnownEntities } from "./prompt.js";

export interface EnrichOptions {
  enricher: Enricher;
  /** Model id — part of the cache key. Required so that cache hits are attributable even when `enricher` is a mock. */
  model: string;
  /** Cache instance or directory. Default: `<cwd>/.opencode-atlas/cache`. */
  cache?: EnrichCache | string;
  /** Node kinds to analyse (nodes without `path` are always skipped). Default: agent, skill, command. */
  kinds?: readonly NodeKind[];
  /** Ignore cached results when reading (still writes). */
  force?: boolean;
  concurrency?: number;
  /** Override file reading (tests). Default reads `<projectRoot>/<node.path>`. */
  readContent?: (node: AtlasNode, absPath: string) => Promise<string>;
  /** Progress callback per node (after cache lookup / API call). */
  onProgress?: (event: { node: AtlasNode; status: "cached" | "analyzed" | "failed"; done: number; total: number; error?: Error }) => void;
}

export interface EnrichPlan {
  model: string;
  promptVersion: string;
  /** Nodes with a cached result. */
  hits: { node: AtlasNode; key: string; result: EnrichResult }[];
  /** Nodes that need an API call. */
  misses: { node: AtlasNode; key: string; content: string }[];
  known: KnownEntities;
  contents: Map<string, string>;
}

export interface EnrichStats extends MergeStats {
  apiCalls: number;
  cacheHits: number;
  /** Nodes whose analysis threw (issue `llm-analysis-failed`); the rest of the run continues. */
  failed: number;
}

export interface EnrichOutput {
  graph: AtlasGraph;
  stats: EnrichStats;
}

const defaultRead = (_node: AtlasNode, abs: string) => readFile(abs, "utf8");

export function selectNodes(graph: AtlasGraph, kinds: readonly NodeKind[] = DEFAULT_ENRICH_KINDS): AtlasNode[] {
  const set = new Set(kinds);
  return graph.nodes.filter((n) => n.path !== undefined && set.has(n.kind));
}

export function knownEntities(graph: AtlasGraph): KnownEntities {
  const agents = graph.nodes.filter((n) => n.kind === "agent").map((n) => ({ name: n.name, ...(typeof n.meta.shortName === "string" ? { short: n.meta.shortName } : {}) }));
  const shortCounts = new Map<string, number>();
  for (const a of agents) if (a.short) shortCounts.set(a.short, (shortCounts.get(a.short) ?? 0) + 1);
  return {
    agents: agents.map((a) => (a.short && shortCounts.get(a.short) === 1 ? a : { name: a.name })).sort((a, b) => a.name.localeCompare(b.name)),
    skills: graph.nodes.filter((n) => n.kind === "skill").map((n) => n.name).sort(),
    commands: graph.nodes.filter((n) => n.kind === "command").map((n) => n.name).sort(),
    stateFiles: graph.nodes.filter((n) => n.kind === "state-file" && n.path).map((n) => n.path!).sort(),
  };
}

function toCache(cache: EnrichCache | string | undefined): EnrichCache {
  if (cache instanceof EnrichCache) return cache;
  return new EnrichCache(cache ?? defaultCacheDir());
}

/** Reads every candidate file and splits them into cache hits and misses. No API call — this is what `--dry-run` prints. */
export async function planEnrichment(graph: AtlasGraph, options: EnrichOptions): Promise<EnrichPlan> {
  const cache = toCache(options.cache);
  const read = options.readContent ?? defaultRead;
  const plan: EnrichPlan = { model: options.model, promptVersion: options.enricher.promptVersion, hits: [], misses: [], known: knownEntities(graph), contents: new Map() };
  for (const node of selectNodes(graph, options.kinds)) {
    const content = await read(node, path.join(graph.projectRoot, node.path!));
    plan.contents.set(node.id, content);
    const key = cacheKey(content, plan.promptVersion, plan.model);
    const hit = options.force ? undefined : await cache.get(key);
    if (hit) plan.hits.push({ node, key, result: hit.result });
    else plan.misses.push({ node, key, content });
  }
  return plan;
}

/** Full pipeline: plan → analyse misses (bounded concurrency, cache write) → merge. The input graph is not mutated. */
export async function enrichGraph(graph: AtlasGraph, options: EnrichOptions): Promise<EnrichOutput> {
  const cache = toCache(options.cache);
  const plan = await planEnrichment(graph, options);
  const total = plan.hits.length + plan.misses.length;
  let done = 0;
  const outcomes: EnrichOutcome[] = plan.hits.map((h) => ({ nodeId: h.node.id, result: h.result }));
  for (const h of plan.hits) options.onProgress?.({ node: h.node, status: "cached", done: ++done, total });

  const failures: LintIssue[] = [];
  let apiCalls = 0;
  const queue = [...plan.misses];
  const worker = async (): Promise<void> => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const { node, key, content } = item;
      try {
        apiCalls++;
        const result = await options.enricher.analyze({ nodeId: node.id, kind: node.kind, path: node.path!, content, known: plan.known });
        await cache.set(key, { input: { nodeId: node.id, path: node.path! }, result, model: plan.model, promptVersion: plan.promptVersion, createdAt: new Date().toISOString() });
        outcomes.push({ nodeId: node.id, result });
        options.onProgress?.({ node, status: "analyzed", done: ++done, total });
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        if (/ANTHROPIC_API_KEY|credentials \(401\)|permission denied \(403\)|model not found \(404\)/.test(error.message)) throw error; // fatal for the whole run
        failures.push({ rule: "llm-analysis-failed", severity: "warning", message: `LLM analysis failed: ${error.message}`, nodeId: node.id, path: node.path! });
        options.onProgress?.({ node, status: "failed", done: ++done, total, error });
      }
    }
  };
  const n = Math.max(1, Math.min(options.concurrency ?? 4, plan.misses.length || 1));
  await Promise.all(Array.from({ length: n }, worker));

  outcomes.sort((a, b) => a.nodeId.localeCompare(b.nodeId));
  const merged = mergeEnrichment(graph, outcomes, { contents: plan.contents });
  merged.issues.push(...failures);
  const stats: EnrichStats = { ...merged.llmStats, apiCalls, cacheHits: plan.hits.length, failed: failures.length };
  const { llmStats: _drop, ...result } = merged;
  return { graph: result, stats };
}
