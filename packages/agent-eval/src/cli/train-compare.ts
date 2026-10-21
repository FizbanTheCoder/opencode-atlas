import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import { formatOrigin } from 'llm-providers';
import { loadConfig } from '../config.js';
import type { Judge } from '../assertions/judge.js';
import type { AgentRunner } from '../runner/interface.js';
import type { EvalBackend } from '../runner/backends.js';
import { compareScores, renderComparison, type Comparison } from '../train/compare.js';
import type { TrainTask } from '../train/dataset.js';
import { runnerEvaluator } from '../train/evaluate.js';
import { sqliteCache } from '../train/cache.js';
import { createMemoryGuard, limitRuns, MemoryPressureError, resolveResources, RunBudgetReached } from '../train/memory.js';
import { initDatabase } from '../storage/database.js';
import { loadRawCases } from '../train/spec-dataset.js';
import { parseTarget, resolveTrainTarget } from '../train/target.js';
import { describeScope, resolveProfile, type WorkspaceProfile, type WorkspaceScope } from '../train/workspace.js';
import { createAgentRunner } from './run.js';
import { resolveDbPath } from './db-path.js';
import { resolveAgentEvalLlm } from './providers.js';
import { assertDirExists, toAbsoluteDir } from './run-paths.js';

/**
 * `agent-eval train compare`: the held-out check of a trained document. The original and the trained text are each run on the same
 * fresh tasks (tasks the optimizer never saw), several times, and compared pairwise with an interval and an exact test — so the answer
 * is "better", "worse" or "not distinguishable from noise", not a bare percentage. Costs tokens, so it starts only with `--yes`.
 */

export interface CompareOptions {
  projectDir: string;
  target: string;
  datasets: string[];
  /** The trained document (e.g. a file saved from the Train page). */
  trained: string;
  /** The document to compare against; default: the file the project has now. */
  original?: string;
  /** Datasets the document was trained on: any check task that also appears there is not independent, and the comparison refuses. */
  trainedOn?: string[];
  model?: string;
  backend?: EvalBackend;
  repeats?: number;
  judgeProvider?: string;
  judgeModel?: string;
  workspace?: WorkspaceProfile;
  include?: string[];
  parallel?: number;
  /** Stop after this many NEW runs (results already saved do not count); run the same command again to continue. */
  maxRuns?: number;
  /** Low-memory mode: one run at a time, waits while memory is short, rests between runs. Slower, much lighter. */
  lowMemory?: boolean;
  /** MB that must be free before a run starts (0 = no guard). */
  minFreeMem?: number;
  /** Minutes to wait for memory before stopping (results already computed are kept). */
  maxWait?: number;
  /** Seconds of rest after every run. */
  pause?: number;
  /** false (--no-cache): do not read or save results, so everything runs again. */
  cache?: boolean;
  timeout?: number;
  yes?: boolean;
  dryRun?: boolean;
}

export interface CompareDeps {
  runner?: AgentRunner;
  judge?: Judge;
  /** Where the report goes: `<dir of this path>/trained/compare/`. Default: next to the agent-eval DB. */
  dbPath?: string;
  log?: (line: string) => void;
}

export interface CompareOutcome {
  started: boolean;
  tasks: number;
  estimatedRuns: number;
  comparison?: Comparison;
  reportPath?: string;
  /** Stopped at `maxRuns` before the comparison was complete: no verdict yet, run the same command again. */
  partial?: boolean;
  newRuns?: number;
}

export async function runCompare(o: CompareOptions, deps: CompareDeps = {}): Promise<CompareOutcome> {
  const log = deps.log ?? ((l: string) => console.log(l));
  const projectDir = toAbsoluteDir(o.projectDir);
  assertDirExists(projectDir, 'Project directory');
  const { target, absPath } = resolveTrainTarget(projectDir, parseTarget(o.target));
  const trainedPath = toAbsoluteDir(o.trained);
  if (!existsSync(trainedPath)) throw new Error(`trained document not found: ${trainedPath}`);
  const originalPath = o.original ? toAbsoluteDir(o.original) : absPath;
  if (!existsSync(originalPath)) throw new Error(`original document not found: ${originalPath}`);
  const original = readFileSync(originalPath, 'utf-8');
  const trained = readFileSync(trainedPath, 'utf-8');
  if (original === trained) throw new Error('the two documents are identical: nothing to compare');

  const { cases, skipped } = loadRawCases(o.datasets.map((d) => toAbsoluteDir(d)));
  if (cases.length === 0) throw new Error('the check set has no usable task (every case needs a prompt and assertions)');
  if (o.trainedOn?.length) {
    const seen = new Set(loadRawCases(o.trainedOn.map((d) => toAbsoluteDir(d))).cases.map((c) => c.prompt.trim()));
    const shared = cases.filter((c) => seen.has(c.prompt.trim())).map((c) => c.id);
    if (shared.length) throw new Error(`${shared.length} check task(s) are also in the training dataset (${shared.slice(0, 5).join(', ')}${shared.length > 5 ? ', …' : ''}): a comparison on tasks the document was trained on says nothing about new ones`);
  }
  const tasks: TrainTask[] = cases.map((c) => ({ id: c.id, prompt: c.prompt, assert: c.assert, split: 'test', origin: 'real' }));
  const repeats = Math.max(1, Math.floor(o.repeats ?? 3));
  const estimatedRuns = tasks.length * repeats * 2;

  const config = loadConfig();
  const roles = o.judgeProvider || o.judgeModel ? { judge: { ...(o.judgeProvider ? { provider: o.judgeProvider } : {}), ...(o.judgeModel ? { model: o.judgeModel } : {}) } } : undefined;
  const llm = resolveAgentEvalLlm({ config, projectRoot: projectDir, ...(roles ? { cli: { roles } } : {}) });
  const model = o.model || llm.roles.runner.model || undefined;
  const scope: WorkspaceScope = { profile: resolveProfile(o.workspace), backend: o.backend ?? 'opencode', ...(o.include?.length ? { include: o.include } : {}) };
  const judgeBinding = llm.roles.judge;
  log(`target: ${target.kind} ${target.name}`);
  log(`original: ${originalPath}`);
  log(`trained:  ${trainedPath}`);
  log(`model: ${model || '(runner default)'}   judge: ${judgeBinding.provider}/${judgeBinding.model || '(harness default)'} (${formatOrigin(judgeBinding.origin)})`);
  log(`check set: ${tasks.length} tasks × ${repeats} repeats × 2 documents = ${estimatedRuns} agent runs`);
  const res = resolveResources({ lowMemory: o.lowMemory, minFreeMem: o.minFreeMem, maxWait: o.maxWait, pause: o.pause, cache: o.cache, parallel: o.parallel });
  log(`workspace: ${describeScope(scope, target.relPath)}`);
  log(`resources: ${res.summary}`);
  if (skipped.length) log(`warning: skipped ${skipped.length} case(s) without prompt/assertions: ${skipped.join(', ')}`);
  if (!o.trainedOn?.length) log('warning: --trained-on was not given, so it cannot be checked that these tasks are new to the document');
  if (model && judgeBinding.model === model) log('warning: the judge is the same model as the one being tested: its ratings are likely too kind (use --judge-model)');
  if (o.dryRun || !o.yes) {
    if (!o.dryRun) log('nothing was run: add --yes to start (this spends tokens), or --dry-run to only see this estimate');
    return { started: false, tasks: tasks.length, estimatedRuns };
  }

  const made = deps.runner ? { runner: deps.runner, judge: deps.judge } : createAgentRunner(o.backend ?? 'opencode', config, undefined, llm, projectDir);
  const dbPath = deps.dbPath ?? resolveDbPath({ configStorage: config.storage });
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = initDatabase(dbPath);
  let comparison: Comparison;
  let cacheLine = '';
  try {
    // saved results: if this run is stopped (closed terminal, a machine short of memory), running the same command again continues
    const cache = res.useCache ? sqliteCache(db) : undefined;
    const guard = res.minFreeMb > 0 || res.pauseMs > 0
      ? createMemoryGuard({ minFreeMb: res.minFreeMb, maxWaitMs: res.maxWaitMs, pauseMs: res.pauseMs, settleMs: (res.parallel ?? 1) > 1 ? 2000 : 0, onWait: (w) => { if (w.state === 'waiting') log(`  waiting for memory: ${w.freeMb} MB free, ${w.minFreeMb} MB needed (waited ${Math.round(w.waitedMs / 60000)} min)`); } })
      : undefined;
    const limited = o.maxRuns && o.maxRuns > 0 ? limitRuns(guard, o.maxRuns) : guard;
    let executed = 0;
    const evaluate = runnerEvaluator({
      runner: made.runner, projectDir, target, scope,
      ...(model ? { model } : {}), ...(o.timeout ? { timeout: o.timeout } : {}), ...(res.parallel ? { parallel: res.parallel } : {}),
      repeats, ...(made.judge ? { judge: made.judge } : {}), ...(cache ? { cache } : {}), ...(limited ? { guard: limited } : {}),
      cacheContext: { backend: o.backend ?? 'opencode', judge: `${judgeBinding.provider}/${judgeBinding.model}` },
      onRun: () => { if (++executed % 10 === 0) log(`  … ${executed}/${estimatedRuns} runs`); },
    });

    log('scoring the original…');
    const a = await evaluate(original, tasks);
    log('scoring the trained document…');
    const b = await evaluate(trained, tasks);
    comparison = compareScores(a, b);
    if (cache) cacheLine = `saved results: ${cache.stats.hits} reused, ${cache.stats.writes} new${guard && guard.stats.waits ? `; waited for memory ${guard.stats.waits} time(s), ${Math.round(guard.stats.waitedMs / 60000)} min in total` : ''}`;
  } catch (err) {
    if (err instanceof RunBudgetReached) {
      log(err.message);
      return { started: true, tasks: tasks.length, estimatedRuns, partial: true, newRuns: err.done };
    }
    if (err instanceof MemoryPressureError) log(`stopped: ${err.message}`);
    throw err;
  } finally {
    db.close();
  }

  const dir = join(dirname(dbPath), 'trained', 'compare');
  mkdirSync(dir, { recursive: true });
  const reportPath = join(dir, `${target.kind}-${target.name}-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
  writeFileSync(reportPath, renderComparison(comparison, { target: `${target.kind}:${target.name}`, model: model ?? '(runner default)', judge: `${judgeBinding.provider}/${judgeBinding.model || '(harness default)'}`, repeats, originalPath, trainedPath }), 'utf-8');

  const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
  log(`original ${pct(comparison.aMean)}  →  trained ${pct(comparison.bMean)}   (${comparison.n} tasks; fixed ${comparison.fixed}, broken ${comparison.broken})`);
  log(comparison.reading);
  if (comparison.excluded.length) log(`not compared (a run could not complete): ${comparison.excluded.join(', ')}`);
  if (cacheLine) log(cacheLine);
  log(`report: ${reportPath}`);
  return { started: true, tasks: tasks.length, estimatedRuns, comparison, reportPath };
}

const num = (v: string): number => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`not a non-negative number: ${v}`);
  return n;
};

export const compareCommand = new Command('compare')
  .description('Compare a trained document with the original on fresh tasks (paired, repeated): better, worse, or not distinguishable from noise')
  .requiredOption('--project-dir <path>', 'Project containing .opencode/ (read-only: never written)')
  .requiredOption('--target <kind:name>', 'skill:<name> or agent:<name>')
  .requiredOption('--dataset <file...>', 'Check tasks: eval spec file(s) or folder(s) the optimizer never saw')
  .requiredOption('--trained <file>', 'The trained document (.md)')
  .option('--original <file>', 'The document to compare against (default: the file in the project now)')
  .option('--trained-on <file...>', 'The datasets the document was trained on: refuses when a check task is also in them')
  .option('--model <id>', 'Model to run (provider/model); default: the runner role')
  .option('--backend <name>', 'Runner: opencode | copilot | claude', 'opencode')
  .option('--repeats <n>', 'Runs per task and document (default 3)', num)
  .option('--judge-provider <id>', 'Provider of the judge role for this run')
  .option('--judge-model <id>', 'Model of the judge role (use another model than the one being tested)')
  .option('--workspace <profile>', 'auto/minimal (only what the harness reads, no .env/keys) | full', 'auto')
  .option('--include <path...>', 'Extra project paths to copy in a minimal workspace')
  .option('--parallel <n>', 'Concurrent agent runs', num)
  .option('--max-runs <n>', 'Stop after this many NEW runs (saved results do not count); run the same command again to continue', num)
  .option('--low-memory', 'Save memory: one run at a time, wait while free memory is low, rest between runs (slower, much lighter)')
  .option('--min-free-mem <MB>', 'Start a run only when this much memory is free (default 1536; 3072 with --low-memory; 0 = off)', num)
  .option('--max-wait <minutes>', 'How long to wait for free memory before stopping (default 60; 180 with --low-memory)', num)
  .option('--pause <seconds>', 'Rest after every run (default 0; 3 with --low-memory)', num)
  .option('--no-cache', 'Do not reuse or save results: every run is executed again')
  .option('--timeout <s>', 'Per-run timeout in seconds', num)
  .option('--yes', 'Start (without it only the estimate is printed)')
  .option('--dry-run', 'Print the estimate and stop')
  .action(async (opts: Omit<CompareOptions, 'datasets' | 'trainedOn'> & { dataset: string[]; trainedOn?: string[] }) => {
    try {
      await runCompare({ ...opts, datasets: opts.dataset, ...(opts.trainedOn ? { trainedOn: opts.trainedOn } : {}) });
    } catch (err) {
      console.error(`train compare: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    }
  });
