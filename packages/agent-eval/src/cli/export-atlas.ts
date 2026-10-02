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
  db?: string;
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

  const dbPath = opts.db ? resolve(cwd, opts.db) : resolveDbPath({ configStorage: config.storage, cwd });
  if (!existsSync(dbPath)) warn(`no eval database at ${dbPath} — runtime section will be empty (set --db or AGENT_EVAL_DB)`);
  const db = initDatabase(dbPath);

  try {
    const projectArg = resolve(cwd, opts.project);
    const match = findProject(db, existsSync(projectArg) ? projectArg : opts.project);
    if (!match) {
      throw new Error(`project "${opts.project}" is neither a directory nor a project name recorded in ${dbPath}`);
    }
    if (!existsSync(match.root)) {
      throw new Error(`project directory does not exist: ${match.root} (recorded in ${dbPath})`);
    }
    if (match.storedPaths.length === 0) warn(`no runs recorded for ${match.root} in ${dbPath}`);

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

    const loadOpts: Parameters<typeof loadRunsForProject>[1] = { storedPaths: match.storedPaths };
    if (branch) loadOpts.branch = branch;
    if (sinceIso) loadOpts.since = sinceIso;
    const runs = loadRunsForProject(db, loadOpts);
    if (runs.length === 0 && match.storedPaths.length > 0) {
      const branches = branchesForProject(db, match.storedPaths);
      const list = branches.map((b) => `${b.branch ?? '(none)'} (${b.runs})`).join(', ');
      warn(`no runs${branch ? ` on branch "${branch}"` : ''}${sinceIso ? ` since ${sinceIso}` : ''}; runs exist on: ${list || 'nothing'} — use --branch <name> or --branch all`);
    }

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
    io.log(`db:        ${dbPath}`);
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
    db.close();
  }
}

export const exportAtlasCommand = new Command('export-atlas')
  .description('Export runtime invocations + eval coverage as atlas-runtime.json for `atlas overlay` / `atlas coverage`')
  .requiredOption('--project <path|name>', 'Project directory (with .opencode/) or project name recorded in the eval DB')
  .option('--since <iso>', 'Only runs at or after this ISO timestamp')
  .option('--branch <name>', 'Only runs recorded on this git branch (default: current branch of the project; `all` = every branch)')
  .option('--evals-dir <dir>', 'Directory with *.eval.yaml (default: <project>/evals, then config evals_dir)')
  .option('--out <file>', 'Output file (`-` = stdout)', 'atlas-runtime.json')
  .option('--db <path>', 'SQLite database (default: AGENT_EVAL_DB, then config storage)')
  .action(async (opts: ExportAtlasOptions) => {
    try {
      await runExportAtlas(opts);
    } catch (err) {
      console.error(`export-atlas: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    }
  });
