import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { Command } from 'commander';
import { createClient, findProvider, formatOrigin, listModels, type LlmClient } from 'llm-providers';
import { loadConfig } from '../config.js';
import { initDatabase } from '../storage/database.js';
import type { AgentRunner } from '../runner/interface.js';
import type { Judge } from '../assertions/judge.js';
import { checkDataset, bySplit } from '../train/dataset.js';
import { estimateRuns, type Estimate } from '../train/estimate.js';
import { runnerEvaluator } from '../train/evaluate.js';
import { parseTarget, resolveTrainTarget } from '../train/target.js';
import { compareCommand } from './train-compare.js';
import { describeScope, resolveProfile, type WorkspaceProfile, type WorkspaceScope } from '../train/workspace.js';
import { trainDocument, type TaskScore, type TrainResult } from '../train/loop.js';
import { outputPaths, renderReport, writeOutput } from '../train/output.js';
import { cachedReflector, llmReflector } from '../train/reflect.js';
import { sqliteCache } from '../train/cache.js';
import { createMemoryGuard, MemoryPressureError, resolveResources } from '../train/memory.js';
import { loadRawCases, splitCases } from '../train/spec-dataset.js';
import { sha } from '../train/review.js';
import { failTrainRun, finishTrainRun, getTrainSteps, listTrainRuns, recordStep, startTrainRun, updateProgress } from '../train/store.js';
import { createAgentRunner } from './run.js';
import { resolveDbPath } from './db-path.js';
import { resolveAgentEvalLlm } from './providers.js';
import { assertDirExists, toAbsoluteDir } from './run-paths.js';
import type { EvalBackend } from '../runner/backends.js';

/**
 * `agent-eval train run|status` (1.4): trains one skill or agent document against a dataset of eval cases, for one target model.
 * Costs tokens, so a run only starts with `--yes`; `--dry-run` (or no `--yes`) prints the estimate and stops. The project is read
 * from, never written to: candidates live in isolated copies and the result goes to the data directory.
 */

export { parseTarget, resolveTrainTarget, type TargetSpec } from '../train/target.js';

export interface TrainRunOptions {
  projectDir: string;
  target: string;
  datasets: string[];
  model?: string;
  backend?: EvalBackend;
  /** What is copied into each isolated workspace: `auto`/`minimal` = only what the harness reads, `full` = the whole project. */
  workspace?: WorkspaceProfile;
  /** Extra project paths to copy in a minimal workspace. */
  include?: string[];
  optimizerProvider?: string;
  optimizerModel?: string;
  steps?: number;
  batch?: number;
  editBudget?: number;
  maxRuns?: number;
  maxChars?: number;
  /** Where the trained document and report go (default: next to the DB). Must be outside the project. */
  outDir?: string;
  parallel?: number;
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
  repeats?: number;
  judgeProvider?: string;
  judgeModel?: string;
  timeout?: number;
  wiring?: 'inline' | 'installed';
  noRegression?: boolean;
  seed?: string;
  /** Score the original document on every task first, then split so each split keeps tasks that can still improve (val needs headroom). */
  stratify?: boolean;
  yes?: boolean;
  dryRun?: boolean;
  json?: boolean;
}

export interface TrainDeps {
  runner?: AgentRunner;
  judge?: Judge;
  optimizer?: LlmClient;
  dbPath?: string;
  log?: (line: string) => void;
}

export interface TrainRunOutcome {
  started: boolean;
  estimate: Estimate;
  tasks: { train: number; val: number; test: number };
  warnings: string[];
  result?: TrainResult;
  outputPath?: string;
  runId?: string;
}

export async function runTrain(o: TrainRunOptions, deps: TrainDeps = {}): Promise<TrainRunOutcome> {
  const log = deps.log ?? ((l: string) => console.log(l));
  const projectDir = toAbsoluteDir(o.projectDir);
  assertDirExists(projectDir, 'Project directory');
  const { target, absPath } = resolveTrainTarget(projectDir, parseTarget(o.target), o.wiring ?? 'inline');
  const { cases, skipped } = loadRawCases(o.datasets.map((d) => toAbsoluteDir(d)));
  const splitOptions = o.seed ? { seed: o.seed } : {};
  let tasks = splitCases(cases, splitOptions);
  const check = checkDataset(tasks);
  if (check.errors.length) throw new Error(`dataset is not usable:\n- ${check.errors.join('\n- ')}`);
  const countOf = (t: typeof tasks): { train: number; val: number; test: number } => ({ train: bySplit(t, 'train').length, val: bySplit(t, 'val').length, test: bySplit(t, 'test').length });
  let counts = countOf(tasks);
  const steps = o.steps ?? 6;
  const batch = o.batch ?? 8;
  const repeats = Math.max(1, Math.floor(o.repeats ?? 1));
  const estimate = estimateRuns({ ...counts, steps, batchSize: batch, repeats, ...(o.stratify ? { stratified: true } : {}) });
  const warnings = [...check.warnings, ...(skipped.length ? [`skipped ${skipped.length} case(s) without prompt/assertions: ${skipped.join(', ')}`] : [])];

  const config = loadConfig();
  const roles = {
    ...(o.optimizerProvider || o.optimizerModel ? { optimize: { ...(o.optimizerProvider ? { provider: o.optimizerProvider } : {}), ...(o.optimizerModel ? { model: o.optimizerModel } : {}) } } : {}),
    ...(o.judgeProvider || o.judgeModel ? { judge: { ...(o.judgeProvider ? { provider: o.judgeProvider } : {}), ...(o.judgeModel ? { model: o.judgeModel } : {}) } } : {}),
  };
  const llm = resolveAgentEvalLlm({ config, projectRoot: projectDir, ...(Object.keys(roles).length ? { cli: { roles } } : {}) });
  const model = o.model || llm.roles.runner.model || undefined;
  const scope: WorkspaceScope = { profile: resolveProfile(o.workspace), backend: o.backend ?? 'opencode', ...(o.include?.length ? { include: o.include } : {}) };
  log(`target: ${target.kind} ${target.name}  (${absPath}, read-only)`);
  log(`model: ${model || '(runner default)'}${o.model ? '' : model ? ' (runner role)' : ''}${repeats > 1 ? `   repeats: ${repeats}` : ''}   tasks: train ${counts.train} / val ${counts.val} / test ${counts.test}`);
  log(`estimate: ${estimate.min}–${estimate.max} agent runs (baseline ${estimate.baseline}, up to ${estimate.perStep} per step × ${steps}), ≤ ${estimate.optimizerCalls} optimizer calls${o.maxRuns ? `, capped at ${o.maxRuns}` : ''}`);
  const res = resolveResources({ lowMemory: o.lowMemory, minFreeMem: o.minFreeMem, maxWait: o.maxWait, pause: o.pause, cache: o.cache, parallel: o.parallel });
  log(`workspace: ${describeScope(scope, target.relPath)}`);
  log(`resources: ${res.summary}`);
  if (o.stratify) log('split: stratified by baseline — the original document is scored on every task first, then val/test are cut so each keeps tasks that can still improve');
  for (const w of warnings) log(`warning: ${w}`);
  if (o.dryRun || !o.yes) {
    if (!o.dryRun) log('nothing was run: add --yes to start (this spends tokens), or --dry-run to only see this estimate');
    return { started: false, estimate, tasks: counts, warnings };
  }

  const binding = llm.roles.optimize;
  const optimizerLabel = `${binding.provider}/${binding.model || '(harness default)'}`;
  log(`optimizer: ${optimizerLabel} (${formatOrigin(binding.origin)})`);
  const judgeBinding = llm.roles.judge;
  log(`judge: ${judgeBinding.provider}/${judgeBinding.model || '(harness default)'} (${formatOrigin(judgeBinding.origin)})`);
  if (model && judgeBinding.model === model) warnings.push('the judge is the same model as the one being trained: its ratings are likely too kind (use --judge-model)');
  const optimizer = deps.optimizer ?? createClient('optimize', llm, { usage: { caller: 'agent-eval train', project: projectDir } });
  const made = deps.runner ? { runner: deps.runner, judge: deps.judge } : createAgentRunner(o.backend ?? 'opencode', config, undefined, llm, projectDir);
  const dbPath = deps.dbPath ?? resolveDbPath({ configStorage: config.storage });
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = initDatabase(dbPath);
  // kept with the run so a later adoption can tell that the project file changed since, and can rebuild a subset of the edits
  const originalText = readFileSync(absPath, 'utf-8');
  const runId = startTrainRun(db, { projectPath: projectDir, targetKind: target.kind, targetName: target.name, ...(model ? { model: model } : {}), optimizer: optimizerLabel, config: { targetRelPath: target.relPath, original: originalText, originalSha: sha(originalText), steps, batch, repeats, judge: `${judgeBinding.provider}/${judgeBinding.model}`, editBudget: o.editBudget ?? 4, maxRuns: o.maxRuns, wiring: target.wiring, datasets: o.datasets, tasks: counts } });
  // what the Train screen shows while the run is going: every finished execution is a heartbeat
  const cap = o.maxRuns ?? estimate.max;
  let executed = 0;
  const beat = (): void => {
    executed++;
    updateProgress(db, runId, { runsDone: executed, runsCap: cap });
  };
  let currentPhase = o.stratify ? 'baseline: scoring the original on every task' : 'starting';
  updateProgress(db, runId, { phase: currentPhase, runsCap: cap });
  // saved results: a run that is stopped continues from where it was; the guard waits while memory is short
  const cache = res.useCache ? sqliteCache(db) : undefined;
  const guard = res.minFreeMb > 0 || res.pauseMs > 0
    ? createMemoryGuard({
        minFreeMb: res.minFreeMb,
        maxWaitMs: res.maxWaitMs,
        pauseMs: res.pauseMs,
        settleMs: (res.parallel ?? 1) > 1 ? 2000 : 0,
        onWait: (w) => updateProgress(db, runId, { phase: w.state === 'waiting' ? `waiting for memory: ${w.freeMb} MB free, ${w.minFreeMb} MB needed (waited ${Math.round(w.waitedMs / 60000)} min), then: ${currentPhase}` : currentPhase }),
      })
    : undefined;
  try {
    const original = originalText;
    const evaluate = runnerEvaluator({ runner: made.runner, projectDir, target, scope, onRun: beat, ...(model ? { model: model } : {}), ...(o.timeout ? { timeout: o.timeout } : {}), ...(res.parallel ? { parallel: res.parallel } : {}), repeats, ...(made.judge ? { judge: made.judge } : {}), ...(cache ? { cache } : {}), ...(guard ? { guard } : {}), cacheContext: { backend: o.backend ?? 'opencode', judge: `${judgeBinding.provider}/${judgeBinding.model}`, wiring: target.wiring } });
    let baseline: Map<string, TaskScore> | undefined;
    let alreadyUsed = 0;
    if (o.stratify) {
      log(`baseline: scoring the original on all ${tasks.length} tasks (${tasks.length * repeats} runs)…`);
      const all = await evaluate(original, tasks);
      alreadyUsed = tasks.length * repeats;
      baseline = new Map(all.map((s) => [s.id, s]));
      const failing = new Set(all.filter((s) => !s.passed && !s.errored).map((s) => s.id));
      const errored = all.filter((s) => s.errored).length;
      if (errored) warnings.push(`${errored} baseline task(s) could not be run (connection/provider errors) and are not counted as failing`);
      tasks = splitCases(cases, splitOptions, failing);
      const again = checkDataset(tasks);
      if (again.errors.length) throw new Error(`dataset is not usable after the stratified split:\n- ${again.errors.join('\n- ')}`);
      counts = countOf(tasks);
      const failIn = (split: 'train' | 'val' | 'test'): number => bySplit(tasks, split).filter((t) => failing.has(t.id)).length;
      log(`baseline: ${all.length - failing.size - errored}/${all.length} pass${errored ? `, ${errored} could not run` : ''}; failing tasks → train ${failIn('train')}/${counts.train}, val ${failIn('val')}/${counts.val}, test ${failIn('test')}/${counts.test}`);
      if (failIn('val') === 0) warnings.push('every val task already passes: no edit can be accepted — add harder cases');
      else if (failing.size < 6) warnings.push(`only ${failing.size} task(s) fail at baseline: little room to learn from`);
    }
    const result = await trainDocument({
      doc: original,
      tasks,
      evaluate,
      ...(baseline ? { baseline, runsAlreadyUsed: alreadyUsed } : {}),
      onProgress: (p) => {
        currentPhase = p.phase;
        updateProgress(db, runId, { phase: p.phase });
      },
      reflect: cache ? cachedReflector(llmReflector(optimizer), cache, optimizerLabel) : llmReflector(optimizer),
      steps,
      batchSize: batch,
      repeats,
      ...(o.editBudget ? { editBudget: o.editBudget } : {}),
      ...(o.maxRuns ? { maxRuns: o.maxRuns } : {}),
      ...(o.maxChars ? { maxChars: o.maxChars } : {}),
      gate: { noRegression: o.noRegression ?? false },
      onStep: (s) => {
        recordStep(db, runId, s);
        log(`step ${s.step + 1}/${steps}: ${s.status}${s.gate ? ` (${s.gate.reason})` : ''}  [${s.runsUsed} runs]`);
      },
    });
    // `--out-dir` (or AGENT_EVAL_DATA_DIR) moves the trained document out of the project; without it the result lands next
    // to the DB, which is inside the project whenever the run was started from there — and the guard then refuses at the
    // very end, after the tokens are already spent.
    const paths = outputPaths(o.outDir ?? process.env['AGENT_EVAL_DATA_DIR'] ?? dirname(dbPath), model, `${target.kind}-${target.name}`, projectDir);
    writeOutput(paths, result, renderReport(result, { name: target.name, kind: target.kind, ...(model ? { model: model } : {}), optimizer: optimizerLabel, sourcePath: absPath }));
    finishTrainRun(db, runId, result, paths.doc);
    log(`val ${(result.val.baseline * 100).toFixed(1)}% → ${(result.val.best * 100).toFixed(1)}%${result.test ? `   test ${(result.test.baseline * 100).toFixed(1)}% → ${(result.test.final * 100).toFixed(1)}%` : ''}   (${result.runsUsed} runs)`);
    log(`result: ${paths.doc}\nreport: ${paths.report}`);
    if (cache) log(`saved results: ${cache.stats.hits} reused, ${cache.stats.writes} new${guard && guard.stats.waits ? `; waited for memory ${guard.stats.waits} time(s), ${Math.round(guard.stats.waitedMs / 60000)} min in total` : ''}`);
    return { started: true, estimate, tasks: counts, warnings: [...warnings, ...result.warnings], result, outputPath: paths.doc, runId };
  } catch (err) {
    failTrainRun(db, runId, err instanceof Error ? err.message : String(err));
    if (err instanceof MemoryPressureError) log(`stopped: ${err.message}`);
    throw err;
  } finally {
    db.close();
  }
}

const num = (v: string): number => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`not a non-negative number: ${v}`);
  return n;
};

const run = new Command('run')
  .description('Train a skill or agent document for one model against eval cases (spends tokens: needs --yes)')
  .requiredOption('--project-dir <path>', 'Project containing .opencode/ (read-only: never written)')
  .requiredOption('--target <kind:name>', 'skill:<name> or agent:<name>')
  .requiredOption('--dataset <file...>', 'Eval spec file(s) (*.eval.yaml) whose cases are the tasks')
  .option('--model <id>', 'Target model (provider/model) the document is tuned for')
  .option('--backend <name>', 'Runner: opencode | copilot | claude', 'opencode')
  .option('--optimizer-provider <id>', 'Provider of the optimize role')
  .option('--optimizer-model <id>', 'Model of the optimize role (use a stronger one than the target)')
  .option('--steps <n>', 'Optimizer steps', num)
  .option('--batch <n>', 'Train tasks per step', num)
  .option('--edit-budget <n>', 'Max edits per step', num)
  .option('--max-runs <n>', 'Hard cap on agent runs', num)
  .option('--max-chars <n>', 'Longest document a candidate may have', num)
  .option('--workspace <profile>', 'Copied into each run: auto/minimal (only what the harness reads, no .env/keys) | full (whole project)', 'auto')
  .option('--out-dir <path>', 'Directory for the trained document and report (default: next to the DB; must be outside the project, or AGENT_EVAL_DATA_DIR)')
  .option('--include <path...>', 'Extra project paths to copy in a minimal workspace')
  .option('--parallel <n>', 'Concurrent agent runs (each in its own copy)', num)
  .option('--low-memory', 'Save memory: one run at a time, wait while free memory is low, rest between runs (slower, much lighter)')
  .option('--min-free-mem <MB>', 'Start a run only when this much memory is free (default 1536; 3072 with --low-memory; 0 = off)', num)
  .option('--max-wait <minutes>', 'How long to wait for free memory before stopping (default 60; 180 with --low-memory)', num)
  .option('--pause <seconds>', 'Rest after every run (default 0; 3 with --low-memory)', num)
  .option('--no-cache', 'Do not reuse or save results: every run is executed again')
  .option('--repeats <n>', 'Run every task n times per scoring (a task passes only if all pass): smooths run-to-run noise, costs n times more', num)
  .option('--judge-provider <id>', 'Provider of the judge role for this run')
  .option('--judge-model <id>', 'Model of the judge role for this run (use another model than the one being trained)')
  .option('--timeout <s>', 'Per-run timeout in seconds', num)
  .option('--wiring <mode>', 'Skill only: inline | installed', 'inline')
  .option('--strict', 'Refuse a candidate that breaks a val task that passed before, even if the mean rises')
  .option('--seed <text>', 'Changes the train/val/test split')
  .option('--stratify', 'Score the original on every task first, then split so val and test keep tasks that can still improve (costs one baseline pass over all tasks)')
  .option('--yes', 'Start (without it only the estimate is printed)')
  .option('--dry-run', 'Print the estimate and stop')
  .option('--json', 'Print the outcome as JSON')
  .action(async (opts: { projectDir: string; target: string; dataset: string[]; backend: EvalBackend; wiring: 'inline' | 'installed'; strict?: boolean } & Omit<TrainRunOptions, 'datasets' | 'noRegression'>) => {
    try {
      const out = await runTrain({ ...opts, datasets: opts.dataset, noRegression: opts.strict === true }, { log: opts.json ? () => {} : undefined });
      if (opts.json) console.log(JSON.stringify({ ...out, result: out.result ? { ...out.result, steps: out.result.steps.map(({ doc: _d, ...s }) => s), best: undefined, original: undefined } : undefined }, null, 2));
    } catch (err) {
      console.error(`train: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    }
  });

const status = new Command('status')
  .description('Recent training runs, or the steps of one run')
  .argument('[runId]', 'Show the steps of this run')
  .option('--limit <n>', 'How many runs to list', num, 10)
  .action((runId: string | undefined, opts: { limit: number }) => {
    const db = initDatabase(resolveDbPath({ configStorage: loadConfig().storage }));
    try {
      if (runId) {
        for (const s of getTrainSteps(db, runId)) console.log(`step ${s.step + 1}: ${s.status}  [${s.runs_used} runs, ${s.doc_chars} chars]`);
        return;
      }
      for (const r of listTrainRuns(db, opts.limit)) {
        const pct = (x: number | null): string => (x === null ? '–' : `${(x * 100).toFixed(0)}%`);
        console.log(`${r.id.slice(0, 8)}  ${r.started_at.slice(0, 16)}  ${r.target_kind}:${r.target_name}  ${r.model ?? '(default)'}  val ${pct(r.val_baseline)}→${pct(r.val_best)}  test ${pct(r.test_baseline)}→${pct(r.test_final)}  ${r.status}${r.stopped ? ` (${r.stopped})` : ''}`);
      }
    } finally {
      db.close();
    }
  });

const models = new Command('models')
  .description('Which model each trainer role uses, and the models the providers offer (the same data as the Train page)')
  .option('--project-dir <path>', 'Project whose settings to resolve', '.')
  .option('--provider <id>', 'List the models of this provider (default: the providers bound to the roles)')
  .option('--filter <text>', 'Only models containing this text')
  .action(async (opts: { projectDir: string; provider?: string; filter?: string }) => {
    try {
      const llm = resolveAgentEvalLlm({ config: loadConfig(), projectRoot: toAbsoluteDir(opts.projectDir) });
      const roleOf: Array<[string, string]> = [['target (runner role)', 'runner'], ['optimizer', 'optimize'], ['judge', 'judge']];
      for (const [label, role] of roleOf) {
        const b = llm.roles[role as 'runner'];
        console.log(`${label.padEnd(22)} ${b.provider}/${b.model || '(harness default)'}  (${formatOrigin(b.origin)})`);
      }
      const ids = opts.provider ? [opts.provider] : [...new Set(roleOf.map(([, r]) => llm.roles[r as 'runner'].provider))];
      for (const id of ids) {
        try {
          const list = await listModels(findProvider(llm, id));
          const shown = list.models.filter((m) => !opts.filter || m.toLowerCase().includes(opts.filter.toLowerCase()));
          console.log(`
${id} (${list.source}${list.warning ? `, ${list.warning}` : ''}): ${shown.length} model(s)`);
          for (const m of shown) console.log(`  ${m}`);
        } catch (err) {
          console.log(`
${id}: cannot list models — ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } catch (err) {
      console.error(`train: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    }
  });

export const trainCommand = new Command('train').description('Train a skill or agent document for a specific model (SkillOpt-style, gated on held-out tasks)').addCommand(run).addCommand(status).addCommand(models).addCommand(compareCommand);
