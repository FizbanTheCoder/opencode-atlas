import { Command } from 'commander';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { AtlasGraph } from 'opencode-atlas';
import { loadConfig } from '../config.js';
import { buildProjectGraph } from '../discovery/atlas-adapter.js';
import { getGitInfo } from '../instrument/git-info.js';
import {
  branchesForProject,
  buildAtlasRuntime,
  findProject,
  loadEvalSpecEntries,
  loadRunsForProject,
  summarizeAtlasRuntime,
  type AtlasRuntime,
  type AtlasRuntimeSummary,
} from '../instrument/atlas-runtime.js';
import { initDatabase } from '../storage/database.js';
import { resolveDbPath } from './db-path.js';

export interface ExportAtlasOptions {
  project: string;
  since?: string;
  /** Branch name, `all`, or undefined = current branch of the project checkout. */
  branch?: string;
  evalsDir?: string;
  out?: string;
  /** One or several eval databases (`--db a --db b`): runs are merged, de-duplicated by run id. */
  db?: string | string[];
  /** Base directory for relative paths (defaults to process.cwd()). */
  cwd?: string;
}

export interface ExportAtlasIo {
  log: (line: string) => void;
  warn: (line: string) => void;
}

export interface ExportAtlasResult {
  runtime: AtlasRuntime;
  graph: AtlasGraph;
  summary: AtlasRuntimeSummary;
  outPath?: string;
  warnings: string[];
}

const consoleIo: ExportAtlasIo = {
  log: (l) => console.log(l),
  warn: (l) => console.warn(l),
};

/**
 * Resolve the evals directory: `--evals-dir` > `<project>/evals` > config `evals_dir`
 * (relative to cwd) — the first one that exists. Returns undefined when none does.
 */
export function resolveEvalsDirForExport(opts: { evalsDir?: string; projectRoot: string; configEvalsDir: string; cwd: string }): string | undefined {
  if (opts.evalsDir) return resolve(opts.cwd, opts.evalsDir);
  const inProject = join(opts.projectRoot, 'evals');
  if (existsSync(inProject)) return inProject;
  const fromConfig = resolve(opts.cwd, opts.configEvalsDir);
  if (existsSync(fromConfig)) return fromConfig;
  return undefined;
}

/** Build `atlas-runtime.json` for a project. Returns the data; writes `--out` unless it is `-`. */
export async function runExportAtlas(opts: ExportAtlasOptions, io: ExportAtlasIo = consoleIo): Promise<ExportAtlasResult> {
  const cwd = opts.cwd ?? process.cwd();
  const warnings: string[] = [];
  const warn = (line: string): void => {
    warnings.push(line);
    io.warn(`  ! ${line}`);
  };
  const config = loadConfig(cwd);

  const requested = (Array.isArray(opts.db) ? opts.db : opts.db ? [opts.db] : []).map((p) => resolve(cwd, p));
  const dbPaths = [...new Set(requested.length ? requested : [resolveDbPath({ configStorage: config.storage, cwd })])];
  const dbPath = dbPaths.join(', ');
  const dbs: Array<{ path: string; db: ReturnType<typeof initDatabase> }> = [];
  for (const p of dbPaths) {
    if (!existsSync(p)) warn(`no eval database at ${p} — it contributes no runs (set --db or AGENT_EVAL_DB)`);
    dbs.push({ path: p, db: initDatabase(p) });
  }

  try {
    const projectArg = resolve(cwd, opts.project);
    const projectKey = existsSync(projectArg) ? projectArg : opts.project;
    // Every database may know the project under a different stored path (another machine, another checkout).
    const matches = dbs.map((d) => ({ ...d, match: findProject(d.db, projectKey) }));
    const found = matches.filter((m): m is typeof m & { match: NonNullable<typeof m.match> } => m.match !== null);
    if (found.length === 0) {
      throw new Error(`project "${opts.project}" is neither a directory nor a project name recorded in ${dbPath}`);
    }
    for (const m of matches) if (!m.match && dbs.length > 1) warn(`project "${opts.project}" is not recorded in ${m.path} — it contributes no runs`);
    const match = found[0]!.match;
    if (!existsSync(match.root)) {
      throw new Error(`project directory does not exist: ${match.root} (recorded in ${found[0]!.path})`);
    }
    for (const m of found) if (m.match.storedPaths.length === 0) warn(`no runs recorded for ${match.root} in ${m.path}`);

    const graph = await buildProjectGraph(match.root);

    // Branch window: default = the project's current branch; `all` disables the filter.
    let branch: string | undefined;
    if (opts.branch && opts.branch !== 'all') branch = opts.branch;
    else if (!opts.branch) {
      const git = await getGitInfo(match.root);
      branch = git?.branch;
      if (!branch) warn(`${match.root} is not a git checkout — using runs from all branches`);
    }

    const since = opts.since ? new Date(opts.since) : undefined;
    if (since && Number.isNaN(since.getTime())) throw new Error(`--since must be an ISO timestamp, got "${opts.since}"`);
    const sinceIso = since?.toISOString();

    const runsByDb: Array<{ path: string; count: number }> = [];
    const byId = new Map<string, ReturnType<typeof loadRunsForProject>[number]>();
    for (const m of found) {
      const loadOpts: Parameters<typeof loadRunsForProject>[1] = { storedPaths: m.match.storedPaths };
      if (branch) loadOpts.branch = branch;
      if (sinceIso) loadOpts.since = sinceIso;
      const loaded = loadRunsForProject(m.db, loadOpts);
      runsByDb.push({ path: m.path, count: loaded.length });
      for (const r of loaded) if (!byId.has(r.runId)) byId.set(r.runId, r);
      if (loaded.length === 0 && m.match.storedPaths.length > 0) {
        const branches = branchesForProject(m.db, m.match.storedPaths);
        const list = branches.map((b) => `${b.branch ?? '(none)'} (${b.runs})`).join(', ');
        warn(`no runs${branch ? ` on branch "${branch}"` : ''}${sinceIso ? ` since ${sinceIso}` : ''} in ${m.path}; runs exist on: ${list || 'nothing'} — use --branch <name> or --branch all`);
      }
    }
    // newest first, like a single database
    const runs = [...byId.values()].sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());

    const evalsDir = resolveEvalsDirForExport({ ...(opts.evalsDir ? { evalsDir: opts.evalsDir } : {}), projectRoot: match.root, configEvalsDir: config.evals_dir, cwd });
    let specs: ReturnType<typeof loadEvalSpecEntries> = { specs: [], invalid: [] };
    if (!evalsDir) warn('no evals directory found (--evals-dir, <project>/evals, config evals_dir) — coverage section will be empty');
    else if (!existsSync(evalsDir)) warn(`evals directory does not exist: ${evalsDir}`);
    else specs = loadEvalSpecEntries(evalsDir, match.root);
    for (const bad of specs.invalid) warn(`invalid spec skipped: ${bad.file}: ${bad.error}`);

    const runtime = buildAtlasRuntime({
      graph,
      runs,
      specs: specs.specs,
      ...(branch ? { branch } : {}),
      ...(sinceIso ? { since: sinceIso } : {}),
    });
    const summary = summarizeAtlasRuntime(graph, runtime);

    let outPath: string | undefined;
    if (opts.out !== '-') {
      outPath = resolve(cwd, opts.out ?? 'atlas-runtime.json');
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, JSON.stringify(runtime, null, 2) + '\n', 'utf-8');
    }

    io.log(`project:   ${runtime.projectRoot}`);
    io.log(`graph:     ${graph.nodes.length} nodes, ${graph.edges.length} edges, ${graph.issues.length} lint issues`);
    io.log(`db:        ${dbPath}${runsByDb.length > 1 ? `  (runs: ${runsByDb.map((r) => r.count).join(' + ')}${runs.length !== runsByDb.reduce((n, r) => n + r.count, 0) ? ', duplicates merged' : ''})` : ''}`);
    io.log(`window:    ${runs.length} run(s)${branch ? ` on ${branch}` : ' on all branches'}${runtime.window.from ? ` ${runtime.window.from} → ${runtime.window.to}` : ''}`);
    io.log(`evals:     ${specs.specs.length} spec(s)${evalsDir ? ` from ${evalsDir}` : ''}`);
    io.log(`runtime:   ${summary.nodesWithRuntime} node(s) invoked, ${summary.edgesObserved} call edge(s) observed`);
    io.log(`coverage:  ${summary.nodesCovered} own, ${summary.nodesStubOnly} stub, ${summary.nodesIndirectOnly} indirect, ${summary.uncovered.length} none — own = a real spec targets the node; stub = only smoke stubs (every case tagged 'stub', not counted as covered); indirect = only expected by another spec (parent / expect_*), shown as a separate state on the map`);
    if (summary.nodesFailing.length) io.log(`failing:   ${summary.nodesFailing.join(', ')}`);
    if (summary.unmatched.length) {
      io.log(`unmatched: ${summary.unmatched.length} name(s) agent-eval could not map to the graph:`);
      for (const u of summary.unmatched) {
        io.log(`           ${u.kind} "${u.name}" — ${u.source}${u.invocations ? `, ${u.invocations} run(s)` : ''}${u.specs?.length ? `, specs: ${u.specs.join(', ')}` : ''}`);
      }
    }
    if (outPath) io.log(`written:   ${outPath}`);
    else io.log(JSON.stringify(runtime, null, 2));

    const result: ExportAtlasResult = { runtime, graph, summary, warnings };
    if (outPath) result.outPath = outPath;
    return result;
  } finally {
    for (const d of dbs) d.db.close();
  }
}

export const exportAtlasCommand = new Command('export-atlas')
  .description('Export runtime invocations + eval coverage as atlas-runtime.json for `atlas overlay` / `atlas coverage`')
  .requiredOption('--project <path|name>', 'Project directory (with .opencode/) or project name recorded in the eval DB')
  .option('--since <iso>', 'Only runs at or after this ISO timestamp')
  .option('--branch <name>', 'Only runs recorded on this git branch (default: current branch of the project; `all` = every branch)')
  .option('--evals-dir <dir>', 'Directory with *.eval.yaml (default: <project>/evals, then config evals_dir)')
  .option('--out <file>', 'Output file (`-` = stdout)', 'atlas-runtime.json')
  .option('--db <path>', 'SQLite database (default: AGENT_EVAL_DB, then config storage); repeat to merge the runs of several databases (e.g. an older one)', (value: string, prev: string[] = []) => [...prev, value])
  .action(async (opts: ExportAtlasOptions) => {
    try {
      await runExportAtlas(opts);
    } catch (err) {
      console.error(`export-atlas: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    }
  });
