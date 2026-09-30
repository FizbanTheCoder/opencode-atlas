import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { loadConfig } from "../../config.js";
import { buildGraph } from "../../core/graph.js";
import type { AtlasGraph, NodeKind } from "../../core/model.js";
import { AnthropicEnricher, DEFAULT_ENRICH_KINDS, DEFAULT_MODEL, EnrichCache, PROMPT_VERSION, defaultCacheDir, enrichGraph, planEnrichment, type Enricher, type TokenUsage } from "../../enrich/index.js";
import { summarize, type RegisterCommand } from "../shared.js";

export interface EnrichCommandOptions {
  out?: string;
  config?: string;
  force?: boolean;
  dryRun?: boolean;
  cacheDir?: string;
  model?: string;
  concurrency?: number | string;
  kinds?: string;
  quiet?: boolean;
}

export interface EnrichCommandDeps {
  /** Called only when an API call is actually needed — never for `--dry-run`. */
  createEnricher: (model: string) => Enricher;
  /** Prompt version used for the cache plan (must equal the created Enricher's). Default: the built-in PROMPT_VERSION. */
  promptVersion?: string;
  log: (line: string) => void;
  /** Graph source (default: scan the directory). */
  buildGraph?: (root: string, configPath?: string) => Promise<AtlasGraph>;
  writeGraph?: (out: string, graph: AtlasGraph) => Promise<void>;
  cwd?: string;
}

export interface EnrichCommandResult {
  graph?: AtlasGraph;
  needed: number;
  cached: number;
  apiCalls: number;
}

const VALID_KINDS: readonly NodeKind[] = ["agent", "skill", "command", "script", "plugin", "state-file", "file", "mcp-server", "instruction-file"];

export function parseKinds(spec: string | undefined): NodeKind[] {
  if (!spec) return [...DEFAULT_ENRICH_KINDS];
  const kinds = spec.split(",").map((s) => s.trim()).filter(Boolean) as NodeKind[];
  const bad = kinds.filter((k) => !VALID_KINDS.includes(k));
  if (bad.length) throw new Error(`--kinds: unknown node kind(s) ${bad.join(", ")} (valid: ${VALID_KINDS.join(", ")})`);
  return kinds;
}

const defaultDeps = (): EnrichCommandDeps => ({
  createEnricher: (model) => new AnthropicEnricher({ model }),
  log: (line) => console.log(line),
});

/** Testable body of `atlas enrich`. `--dry-run` never touches `deps.createEnricher`, so no Anthropic client is created. */
export async function runEnrich(dir: string, opts: EnrichCommandOptions, partialDeps: Partial<EnrichCommandDeps> = {}): Promise<EnrichCommandResult> {
  const deps = { ...defaultDeps(), ...partialDeps };
  const root = path.resolve(dir);
  const model = opts.model ?? (process.env.ATLAS_MODEL || DEFAULT_MODEL);
  const kinds = parseKinds(opts.kinds);
  const concurrency = Math.max(1, Number(opts.concurrency ?? 4) || 4);
  const cache = new EnrichCache(opts.cacheDir ? path.resolve(opts.cacheDir) : defaultCacheDir(deps.cwd));
  const graph = deps.buildGraph ? await deps.buildGraph(root, opts.config) : await buildGraph(root, await loadConfig(root, opts.config));

  // Planning needs only the prompt version, not a client: a throw-away Enricher stub keeps the key requirement out of --dry-run.
  const probe: Enricher = { promptVersion: deps.promptVersion ?? PROMPT_VERSION, analyze: () => Promise.reject(new Error("probe")) };
  const plan = await planEnrichment(graph, { enricher: probe, model, cache, kinds, ...(opts.force ? { force: true } : {}) });
  const needed = plan.misses.length;
  const cached = plan.hits.length;
  deps.log(`enrich:   ${needed} files need an API call, ${cached} from cache  (model ${model}, prompt v${plan.promptVersion}, cache ${cache.dir})`);
  if (opts.dryRun) return { needed, cached, apiCalls: 0 };

  const enricher = deps.createEnricher(model);
  if (enricher.promptVersion !== probe.promptVersion) throw new Error(`enricher prompt version ${enricher.promptVersion} differs from the planned ${probe.promptVersion}`);
  const started = Date.now();
  const { graph: enriched, stats } = await enrichGraph(graph, {
    enricher,
    model,
    cache,
    kinds,
    concurrency,
    ...(opts.force ? { force: true } : {}),
    ...(opts.quiet ? {} : { onProgress: ({ node, status, done, total, error }) => deps.log(`  [${done}/${total}] ${status.padEnd(8)} ${node.path}${error ? ` — ${error.message}` : ""}`) }),
  });
  const out = path.resolve(opts.out ?? "graph.json");
  if (deps.writeGraph) await deps.writeGraph(out, enriched);
  else {
    await mkdir(path.dirname(out), { recursive: true });
    await writeFile(out, JSON.stringify(enriched, null, 2) + "\n", "utf8");
  }
  deps.log(summarize(enriched));
  deps.log(`llm edges: +${stats.llmEdges}, confirmed static: ${stats.confirmed}, rejected: ${stats.rejected}, unresolved: ${stats.unresolved}, failed: ${stats.failed}, api calls: ${stats.apiCalls}, cache hits: ${stats.cacheHits}`);
  const usage = (enricher as Partial<{ usage: TokenUsage }>).usage;
  if (usage && usage.calls > 0) {
    deps.log(`tokens:   in ${usage.inputTokens} (cache read ${usage.cacheReadTokens}, cache write ${usage.cacheWriteTokens}), out ${usage.outputTokens}, ${((Date.now() - started) / 1000).toFixed(1)}s`);
  }
  deps.log(`graph:    ${out}`);
  return { graph: enriched, needed, cached, apiCalls: stats.apiCalls };
}

export const register: RegisterCommand = (program) => {
  program
    .command("enrich")
    .description("scan a project, ask an LLM about prose-only relationships, merge them into graph.json (cached by content hash)")
    .argument("<dir>", "project directory")
    .option("-o, --out <file>", "write the enriched graph here", "graph.json")
    .option("-c, --config <file>", "atlas.config.{ts,js,mjs,json}")
    .option("--force", "ignore cached results when reading (still writes them)")
    .option("--dry-run", "only report how many files would be sent to the API")
    .option("--cache-dir <path>", "cache directory (default: ./.opencode-atlas/cache in the current directory)")
    .option("--model <id>", `Anthropic model id (default: $ATLAS_MODEL or ${DEFAULT_MODEL})`)
    .option("--concurrency <n>", "parallel API calls", "4")
    .option("--kinds <list>", "comma-separated node kinds to analyse", DEFAULT_ENRICH_KINDS.join(","))
    .option("-q, --quiet", "no per-file progress lines")
    .action(async (dir: string, opts: EnrichCommandOptions) => {
      await runEnrich(dir, opts);
    });
};
