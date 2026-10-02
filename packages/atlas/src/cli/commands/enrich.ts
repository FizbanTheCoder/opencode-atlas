import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { createClient, formatOrigin, resolveSettings, type ResolvedSettings } from "llm-providers";
import { loadConfig } from "../../config.js";
import { buildGraph } from "../../core/graph.js";
import type { AtlasGraph, NodeKind } from "../../core/model.js";
import { DEFAULT_ENRICH_KINDS, DEFAULT_MODEL, EnrichCache, PROMPT_VERSION, defaultCacheDir, enrichGraph, planEnrichment, type Enricher, type TokenUsage } from "../../enrich/index.js";
import { ClientEnricher } from "../../enrich/llm.js";
import { summarize, type RegisterCommand } from "../shared.js";

export interface EnrichCommandOptions {
  out?: string;
  config?: string;
  force?: boolean;
  dryRun?: boolean;
  cacheDir?: string;
  /** Provider id from the atlas LLM settings (`atlas providers list`); CLI layer. */
  provider?: string;
  model?: string;
  concurrency?: number | string;
  kinds?: string;
  quiet?: boolean;
}

export interface EnrichCommandDeps {
  /** Called only when an API call is actually needed — never for `--dry-run`. `model` is the cache-key model string. */
  createEnricher: (model: string, settings: ResolvedSettings) => Enricher;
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

/**
 * Cache-key model string: `provider:model`, so results from different providers never collide; an empty model
 * (harness default) is keyed as `provider:default`. Anthropic keeps the bare model id however it is selected (S3 caches stay valid); the
 * built-in default provider is OpenCode since D-13, so default runs use `opencode:<model>` keys.
 */
export function cacheModelKey(settings: ResolvedSettings): string {
  const role = settings.roles.enrich;
  if (role.provider === "anthropic") return role.model || DEFAULT_MODEL;
  return `${role.provider}:${role.model || "default"}`;
}

const defaultDeps = (root: string): EnrichCommandDeps => ({
  createEnricher: (_model, settings) => new ClientEnricher(createClient("enrich", settings, { usage: { caller: "atlas enrich", project: root } })),
  log: (line) => console.log(line),
});

/** Testable body of `atlas enrich`. `--dry-run` never touches `deps.createEnricher`, so no LLM client is created. */
export async function runEnrich(dir: string, opts: EnrichCommandOptions, partialDeps: Partial<EnrichCommandDeps> = {}): Promise<EnrichCommandResult> {
  const root = path.resolve(dir);
  const deps = { ...defaultDeps(root), ...partialDeps };
  // Provider/model: built-in → ~/.config/opencode-atlas/atlas.llm.yaml → <project>/.opencode-atlas/atlas.llm.yaml → ATLAS_LLM_* / ATLAS_MODEL → flags.
  const settings = resolveSettings({ tool: "atlas", projectRoot: root, cli: { roles: { enrich: { ...(opts.provider ? { provider: opts.provider } : {}), ...(opts.model ? { model: opts.model } : {}) } } } });
  for (const w of settings.warnings) deps.log(`warning:  ${w}`);
  const role = settings.roles.enrich;
  if (!settings.providers.some((p) => p.id === role.provider)) throw new Error(`enrich: provider "${role.provider}" is not configured (see \`atlas providers list\`)`);
  const model = cacheModelKey(settings);
  const kinds = parseKinds(opts.kinds);
  const concurrency = Math.max(1, Number(opts.concurrency ?? 4) || 4);
  const cache = new EnrichCache(opts.cacheDir ? path.resolve(opts.cacheDir) : defaultCacheDir(deps.cwd));
  const graph = deps.buildGraph ? await deps.buildGraph(root, opts.config) : await buildGraph(root, await loadConfig(root, opts.config));

  // Planning needs only the prompt version, not a client: a throw-away Enricher stub keeps the key requirement out of --dry-run.
  const probe: Enricher = { promptVersion: deps.promptVersion ?? PROMPT_VERSION, analyze: () => Promise.reject(new Error("probe")) };
  const plan = await planEnrichment(graph, { enricher: probe, model, cache, kinds, ...(opts.force ? { force: true } : {}) });
  const needed = plan.misses.length;
  const cached = plan.hits.length;
  deps.log(`enrich:   ${needed} files need an API call, ${cached} from cache  (provider ${role.provider} [${formatOrigin(role.origin)}], model ${role.model || "harness default"}, prompt v${plan.promptVersion}, cache ${cache.dir})`);
  if (opts.dryRun) return { needed, cached, apiCalls: 0 };

  const enricher = deps.createEnricher(model, settings);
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
  const usage = (enricher as Partial<{ usage: TokenUsage }>).usage;
  if (usage && usage.calls > 0) {
    // Architect's view (brief §1): which provider/model enriched this graph and what it cost. Keys never land here.
    (enriched.meta as unknown as Record<string, unknown>).llm = { provider: role.provider, model: role.model || "harness default", usage: { ...usage } };
  }
  const out = path.resolve(opts.out ?? "graph.json");
  if (deps.writeGraph) await deps.writeGraph(out, enriched);
  else {
    await mkdir(path.dirname(out), { recursive: true });
    await writeFile(out, JSON.stringify(enriched, null, 2) + "\n", "utf8");
  }
  deps.log(summarize(enriched));
  deps.log(`llm edges: +${stats.llmEdges}, confirmed static: ${stats.confirmed}, rejected: ${stats.rejected}, unresolved: ${stats.unresolved}, failed: ${stats.failed}, api calls: ${stats.apiCalls}, cache hits: ${stats.cacheHits}`);
  if (usage && usage.calls > 0) {
    deps.log(`tokens:   in ${usage.inputTokens} (cache read ${usage.cacheReadTokens}, cache write ${usage.cacheWriteTokens}), out ${usage.outputTokens}${usage.cost !== undefined ? `, $${usage.cost.toFixed(4)}` : ""}, ${((Date.now() - started) / 1000).toFixed(1)}s  (usage log: ${settings.usage.logFile})`);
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
    .option("--provider <id>", "LLM provider id from `atlas providers list` (anthropic, opencode, claude-code, openrouter, opencode-zen, …)")
    .option("--model <id>", `model id for the provider (default: role enrich in atlas.llm.yaml, or the provider's own default — the OpenCode harness picks its configured model; Anthropic: ${DEFAULT_MODEL})`)
    .option("--concurrency <n>", "parallel API calls", "4")
    .option("--kinds <list>", "comma-separated node kinds to analyse", DEFAULT_ENRICH_KINDS.join(","))
    .option("-q, --quiet", "no per-file progress lines")
    .action(async (dir: string, opts: EnrichCommandOptions) => {
      await runEnrich(dir, opts);
    });
};
