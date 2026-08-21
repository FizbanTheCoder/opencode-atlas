import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { Command } from 'commander';
import { loadConfig } from '../config.js';
import {
  loadEvalSpecs,
  filterByAgent,
  filterByTag,
  filterByLevel,
} from '../eval/spec-loader.js';
import { OpenCodeRunner } from '../runner/opencode-runner.js';
import { OpenCodeCliRunner } from '../runner/opencode-cli-runner.js';
import { CliRunner } from '../runner/cli-runner.js';
import type { AgentRunner } from '../runner/interface.js';
import { prepareWorkspace, type IsolationMode } from '../runner/isolation.js';
import { runAssertions } from '../assertions/engine.js';
import { OpenCodeJudge } from '../assertions/judge.js';
import type { Judge } from '../assertions/judge.js';
import { aggregateMetrics } from '../instrument/metrics.js';
import { getGitInfo } from '../instrument/git-info.js';
import { initDatabase } from '../storage/database.js';
import { insertRun } from '../storage/runs.js';
import { printRunResult } from '../reporter/terminal.js';
import { generateJunit } from '../reporter/junit.js';
import { mapWithConcurrency } from './parallel.js';
import { checkBudgets, resolveTokenBudget, type Budgets } from '../instrument/budgets.js';
import { resolveEvalsDir, resolveProjectDir, resolveProjectName, assertDirExists } from './run-paths.js';
import type {
  EvalSpec,
  TestCaseDef,
  TestCaseResult,
  RunResult,
  RunConfig,
  TokenUsage,
  MetricStats,
  RepeatResult,
} from '../types.js';

/** Compute descriptive statistics for an array of numbers. */
function computeStats(values: number[]): MetricStats {
  if (values.length === 0) {
    return { mean: 0, median: 0, stdDev: 0, min: 0, max: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const sum = sorted.reduce((a, b) => a + b, 0);
  const mean = sum / n;
  const median =
    n % 2 === 1
      ? sorted[Math.floor(n / 2)]!
      : (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2;
  const variance =
    sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / n;
  const stdDev = Math.sqrt(variance);
  return { mean, median, stdDev, min: sorted[0]!, max: sorted[n - 1]! };
}

/** Build a RepeatResult from multiple runs of the same test case. */
function buildRepeatResult(
  caseId: string,
  runs: TestCaseResult[],
  threshold: number,
): RepeatResult {
  const passCount = runs.filter((r) => r.status === 'pass').length;
  const failCount = runs.length - passCount;
  const passRate = runs.length > 0 ? passCount / runs.length : 0;

  const tokenTotals = runs.map((r) => r.tokens.input + r.tokens.output);
  const costs = runs.map((r) => r.cost);
  const durations = runs.map((r) => r.duration);

  // Failure breakdown: count by assertion failure type
  const failureBreakdown: Record<string, number> = {};
  for (const r of runs) {
    if (r.status !== 'pass') {
      for (const a of r.assertions) {
        if (!a.passed) {
          failureBreakdown[a.type] = (failureBreakdown[a.type] ?? 0) + 1;
        }
      }
    }
  }

  let status: 'pass' | 'fail' | 'unstable';
  if (passRate >= threshold) {
    status = 'pass';
  } else if (passRate > 0) {
    status = 'unstable';
  } else {
    status = 'fail';
  }

  return {
    caseId,
    repeats: runs.length,
    passCount,
    failCount,
    passRate,
    passThreshold: threshold,
    status,
    tokenStats: computeStats(tokenTotals),
    costStats: computeStats(costs),
    durationStats: computeStats(durations),
    failureBreakdown,
    runs,
  };
}

/**
 * Run a single test case once against the runner, in the given working
 * directory (`cwd`, an isolated workspace when isolation is enabled).
 */
async function runTestCase(
  runner: AgentRunner,
  spec: EvalSpec,
  tc: TestCaseDef,
  runIndex: number,
  cwd?: string,
  judge?: Judge,
  budgets?: Budgets,
): Promise<TestCaseResult> {
  void runIndex;
  const runConfig: RunConfig = {
    model: spec.runner?.model,
    cwd,
    timeout: spec.runner?.timeout,
    agent: spec.agent,
    mode: spec.mode,
    skillPath: spec.mode === 'skill' && spec.skill
      ? resolve(cwd ?? process.cwd(), '.opencode', 'skills', spec.skill, 'SKILL.md')
      : undefined,
  };

  const id = randomUUID();

  try {
    const output = await runner.invoke(tc.prompt, runConfig);
    const assertions = await runAssertions(output.output, output.trace, tc.assert, {
      judge,
      cwd,
    });
    // Enforce token/time budgets as additional (failing) assertions.
    const budgetResults = checkBudgets(
      output.tokens.input + output.tokens.output,
      output.duration,
      budgets ?? {},
    );
    const allAssertions = [...assertions, ...budgetResults];
    const allPassed = allAssertions.every((a) => a.passed);

    return {
      id,
      caseId: tc.id,
      status: allPassed ? 'pass' : 'fail',
      prompt: tc.prompt,
      output: output.output,
      duration: output.duration,
      tokens: output.tokens,
      cost: output.cost,
      assertions: allAssertions,
      trace: output.trace,
    };
  } catch (err) {
    return {
      id,
      caseId: tc.id,
      status: 'error',
      prompt: tc.prompt,
      output: err instanceof Error ? err.message : String(err),
      duration: 0,
      tokens: { input: 0, output: 0 },
      cost: 0,
      assertions: [],
      trace: [],
    };
  }
}

interface RunOptions {
  agent?: string;
  tag?: string;
  level?: string;
  parallel?: string;
  isolation?: string;
  ci?: boolean;
  junit?: string;
  threshold?: string;
  budgetTokens?: string;
  repeats?: string;
  json?: boolean;
  projectDir?: string;
  cwd?: string;
  evalsDir?: string;
  projectName?: string;
}

export const runCommand = new Command('run')
  .description('Run eval specs against agents')
  .option('--agent <name>', 'Filter specs by agent name')
  .option('--tag <tag>', 'Filter test cases by tag')
  .option('--level <level>', 'Filter specs by level (e2e, unit)')
  .option('--parallel <n>', 'Run up to N test-case executions concurrently (requires isolation)')
  .option('--isolation <mode>', 'Per-run filesystem isolation: none | worktree | copy')
  .option('--ci', 'Enable CI mode (non-zero exit on failure)')
  .option('--junit <path>', 'Write JUnit XML report to path')
  .option('--threshold <pct>', 'Pass threshold percentage (0-100)')
  .option('--budget-tokens <n>', 'Token budget cap')
  .option('--repeats <n>', 'Override repeat count for all test cases')
  .option('--json', 'Output JSON to stdout instead of terminal report')
  .option('--project-dir <path>', 'Project directory containing .opencode/ to test against (overrides runner.cwd)')
  .option('--cwd <path>', 'Alias for --project-dir')
  .option('--project-name <name>', 'Human-readable project name to attribute runs to (defaults to the project dir name)')
  .option('--evals-dir <path>', 'Directory containing *.eval.yaml specs (overrides config evals_dir)')
  .action(async (opts: RunOptions) => {
    const config = loadConfig();

    // Resolve project + evals directories (flags override config/spec; always absolute)
    const projectDirOverride = opts.projectDir ?? opts.cwd;
    // Attribution uses only the explicit project dir: a run without --project-dir
    // is "unassigned" rather than tagged with an unrelated config runner.cwd.
    const runProjectPath = resolveProjectDir(projectDirOverride);
    const runProjectName = resolveProjectName(opts.projectName, runProjectPath);
    let evalsDir: string;
    try {
      evalsDir = resolveEvalsDir(config.evals_dir, opts.evalsDir);
      assertDirExists(evalsDir, 'evals directory');
      if (projectDirOverride) {
        assertDirExists(
          resolveProjectDir(projectDirOverride)!,
          'project directory',
        );
      }
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
      return;
    }

    // Load and filter specs
    let specs = loadEvalSpecs(evalsDir);
    if (opts.agent) specs = filterByAgent(specs, opts.agent);
    if (opts.tag) specs = filterByTag(specs, opts.tag);
    if (opts.level) specs = filterByLevel(specs, opts.level);

    if (specs.length === 0) {
      console.error('No eval specs matched the given filters.');
      process.exitCode = 1;
      return;
    }

    // Isolation + parallelism (flags override config).
    const isolation = (opts.isolation ?? config.runner.isolation ?? 'none') as IsolationMode;
    if (!['none', 'worktree', 'copy'].includes(isolation)) {
      console.error(`Invalid --isolation "${isolation}" (expected none|worktree|copy)`);
      process.exitCode = 1;
      return;
    }
    const parallel = opts.parallel ? parseInt(opts.parallel, 10) : (config.runner.parallel ?? 1);
    if (!Number.isFinite(parallel) || parallel < 1) {
      console.error(`Invalid --parallel "${String(opts.parallel)}" (expected a positive integer)`);
      process.exitCode = 1;
      return;
    }
    if (parallel > 1 && isolation === 'none') {
      console.error(
        'Parallel runs require isolation: pass --isolation worktree (or copy). ' +
        'Concurrent runs sharing one directory would contaminate each other.',
      );
      process.exitCode = 1;
      return;
    }

    // Create runner. The opencode runner executes the agent IN the (isolated)
    // workspace via `opencode run --dir`; the legacy fixed-cwd server runner is
    // available with runner.exec: 'server'.
    let runner: AgentRunner;
    if (config.runner.type === 'cli') {
      runner = new CliRunner();
    } else if (config.runner.exec === 'server') {
      runner = new OpenCodeRunner(config.runner.server);
    } else {
      runner = new OpenCodeCliRunner({
        server: config.runner.server,
        executable: process.env['AGENT_EVAL_OPENCODE_BIN'],
      });
    }

    // LLM-backed assertions use a judge driven by the OpenCode server.
    const judge: Judge | undefined =
      config.runner.type === 'opencode'
        ? new OpenCodeJudge(config.runner.server)
        : undefined;

    // Git info from the project under test (branch/commit reflect its changes).
    const git = await getGitInfo(runProjectPath ?? process.cwd());

    // Init storage (AGENT_EVAL_DB env overrides config).
    const db = initDatabase(process.env['AGENT_EVAL_DB'] ?? config.storage);

    // Per-spec project dir (base for isolation) + repeat/threshold helpers.
    const specProjectCwd = specs.map((s) => resolveProjectDir(projectDirOverride, s.runner?.cwd));
    const repeatCountFor = (spec: EvalSpec, tc: TestCaseDef): number =>
      opts.repeats ? parseInt(opts.repeats, 10) : (tc.repeats ?? spec.repeats ?? 1);
    const thresholdFor = (spec: EvalSpec, tc: TestCaseDef): number =>
      opts.threshold ? parseInt(opts.threshold, 10) / 100 : (tc.pass_threshold ?? spec.pass_threshold ?? 1.0);

    // Flatten to individual executions (spec-major, tc-major, repeat-minor).
    interface ExecKey { specIndex: number; tcIndex: number; repeatIndex: number }
    const executions: ExecKey[] = [];
    specs.forEach((spec, specIndex) => {
      spec.test_cases.forEach((tc, tcIndex) => {
        const rc = repeatCountFor(spec, tc);
        for (let r = 0; r < rc; r++) executions.push({ specIndex, tcIndex, repeatIndex: r });
      });
    });

    // Each execution runs in its own isolated workspace (so parallel runs and
    // repeats never contaminate each other or the project on disk).
    let setupError: string | null = null;
    const flat = await mapWithConcurrency(executions, parallel, async (ex) => {
      const spec = specs[ex.specIndex]!;
      const tc = spec.test_cases[ex.tcIndex]!;
      const projectCwd = specProjectCwd[ex.specIndex];
      let dir: string | undefined = projectCwd;
      let cleanup: () => void = () => {};
      if (isolation !== 'none') {
        if (!projectCwd) {
          throw new Error('Isolation requires a project directory (set --project-dir or runner.cwd).');
        }
        const ws = prepareWorkspace(projectCwd, isolation);
        dir = ws.dir;
        cleanup = ws.cleanup;
      }
      const budgets: Budgets = {
        tokens: resolveTokenBudget(opts.budgetTokens, spec.metrics?.token_budget, config.ci.budget_tokens),
        timeSec: spec.metrics?.time_budget,
      };
      try {
        return await runTestCase(runner, spec, tc, ex.repeatIndex, dir, judge, budgets);
      } finally {
        cleanup();
      }
    }).catch((err: unknown) => {
      setupError = err instanceof Error ? err.message : String(err);
      return [] as TestCaseResult[];
    });

    if (setupError) {
      console.error(setupError);
      process.exitCode = 1;
      db.close();
      return;
    }

    // Regroup flat results by spec → build a RunResult per spec.
    const allResults: RunResult[] = [];
    let cursor = 0;
    for (const spec of specs) {
      const allTestCaseResults: TestCaseResult[] = [];
      const repeatResults: RepeatResult[] = [];

      for (const tc of spec.test_cases) {
        const rc = repeatCountFor(spec, tc);
        const runs = flat.slice(cursor, cursor + rc);
        cursor += rc;
        if (rc > 1) {
          repeatResults.push(buildRepeatResult(tc.id, runs, thresholdFor(spec, tc)));
        }
        allTestCaseResults.push(...runs);
      }

      const metrics = aggregateMetrics(allTestCaseResults);
      const allPassed = allTestCaseResults.every((t) => t.status === 'pass');
      const anyError = allTestCaseResults.some((t) => t.status === 'error');

      const runResult: RunResult = {
        runId: randomUUID(),
        evalSpec: spec.agent ?? spec.skill ?? 'unknown',
        agent: spec.agent ?? 'unknown',
        timestamp: new Date(),
        project: runProjectName,
        projectPath: runProjectPath,
        git,
        totalTokens: metrics.totalTokens,
        totalCost: metrics.totalCost,
        totalDuration: metrics.totalDuration,
        status: anyError ? 'error' : allPassed ? 'pass' : 'fail',
        testCases: allTestCaseResults,
        meta: repeatResults.length > 0 ? { repeatResults } : undefined,
      };

      try {
        insertRun(db, runResult);
      } catch (storageErr) {
        console.error(`  ⚠ Storage error: ${storageErr instanceof Error ? storageErr.message : String(storageErr)}`);
      }

      allResults.push(runResult);

      if (opts.json) {
        console.log(JSON.stringify(runResult, null, 2));
      } else {
        printRunResult(runResult);
        for (const rr of repeatResults) {
          console.log(
            `  ↻ ${rr.caseId}: ${rr.passCount}/${rr.repeats} passed ` +
            `(${(rr.passRate * 100).toFixed(0)}%) → ${rr.status}`,
          );
        }
      }
    }

    // JUnit output
    const junitPath = opts.junit ?? (opts.ci && config.ci.junit ? 'reports/junit.xml' : undefined);
    if (junitPath) {
      generateJunit(allResults, junitPath);
      if (!opts.json) {
        console.log(`  JUnit report: ${junitPath}`);
      }
    }

    // CI exit code
    if (opts.ci) {
      const anyFailure = allResults.some((r) => r.status !== 'pass');
      if (anyFailure) {
        process.exitCode = 1;
      }
    }

    db.close();
  });
