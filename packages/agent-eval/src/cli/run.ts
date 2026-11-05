import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Command } from 'commander';
import { loadConfig } from '../config.js';
import {
  filterByAgent,
  filterByTag,
  filterByLevel,
  filterByBackend,
  filterBySpec,
  filterByCase,
} from '../eval/spec-loader.js';
import { loadEvalSpecEntries } from '../instrument/atlas-runtime.js';
import { OpenCodeRunner } from '../runner/opencode-runner.js';
import { OpenCodeCliRunner } from '../runner/opencode-cli-runner.js';
import { CopilotCliRunner } from '../runner/copilot-cli-runner.js';
import { ClaudeCliRunner, isClaudeAvailable } from '../runner/claude-cli-runner.js';
import { CliRunner } from '../runner/cli-runner.js';
import type { AgentRunner } from '../runner/interface.js';
import { resolveBackends, type EvalBackend } from '../runner/backends.js';
import { prepareWorkspace } from '../runner/isolation.js';
import { audioAddonOffMessage, closeSpeechProviders, loadAudioReply, prepareAudioInput, setDefaultSpeechProvider, specUsesAudio, type AudioEvalContext } from '../audio/eval-audio.js';
import { projectsFilePath, voiceAddon } from '../addons/registry.js';
import { saveEvalAudio, type EvalAudioMeta } from '../audio/eval-audio-store.js';
import type { AgentConfig } from '../addons/voice/agents.js';
import { AudioAgentRunner } from '../runner/audio-agent-runner.js';
import { runAssertions } from '../assertions/engine.js';
import { ClientJudge, OpenCodeJudge } from '../assertions/judge.js';
import type { ResolvedSettings } from 'llm-providers';
import { resolveAgentEvalLlm } from './providers.js';
import type { Judge } from '../assertions/judge.js';
import { aggregateMetrics } from '../instrument/metrics.js';
import { getGitInfo } from '../instrument/git-info.js';
import { initDatabase } from '../storage/database.js';
import { insertRun } from '../storage/runs.js';
import { printRunResult } from '../reporter/terminal.js';
import { generateJunit } from '../reporter/junit.js';
import { mapWithConcurrency, RunCancelledError } from './parallel.js';
import { emitProgress, type ProgressEvent } from '../eval/progress.js';
import { checkBudgets, resolveTokenBudget, type Budgets } from '../instrument/budgets.js';
import { resolveEvalsDir, resolveProjectDir, resolveProjectName, assertDirExists } from './run-paths.js';
import { filterSpecsForProject } from '../eval/spec-filter.js';
import { parseCommandFrontmatter } from '../eval/command-prompt.js';
import { declaredTargetName, specLabel, suiteNameFromSpec } from '../eval/suite.js';
import { collectUsedInventory } from '../instrument/used-inventory.js';
import {
  assertExecParallel,
  expandExecutions,
  parseCliThresholdPct,
  passThresholdFor,
  repeatCountFor,
  resolveIsolation,
  resolveParallel,
} from '../eval/run-plan.js';
import { resolveCliThresholdPct, resolveDbPath, resolveRunTimeout } from './db-path.js';
import { stripAnsi } from '../reporter/ansi.js';
import type {
  EvalSpec,
  TestCaseDef,
  TestCaseResult,
  RunResult,
  RunConfig,
  RunBackend,
  MetricStats,
  RepeatResult,
  Config,
} from '../types.js';
import type BetterSqlite3 from 'better-sqlite3';
import { SessionLogRecorder } from '../storage/session-log-recorder.js';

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

/** The shared threshold when every case uses the same one, else null. */
function uniformThreshold(thresholds: number[]): number | null {
  if (thresholds.length === 0) return null;
  const first = thresholds[0]!;
  return thresholds.every((t) => t === first) ? first : null;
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

function commandPathFor(spec: EvalSpec, cwd?: string): string | undefined {
  if (spec.mode !== 'command' || !spec.command) return undefined;
  return resolve(cwd ?? process.cwd(), '.opencode', 'commands', `${spec.command}.md`);
}

function agentForRun(spec: EvalSpec, cwd?: string): string | undefined {
  if (spec.agent) return spec.agent;
  const path = commandPathFor(spec, cwd);
  if (path && existsSync(path)) {
    return parseCommandFrontmatter(readFileSync(path, 'utf-8')).agent;
  }
  return undefined;
}

const audioRunners = new WeakMap<EvalSpec, AudioAgentRunner>();
const openAudioRunners = new Set<AudioAgentRunner>();

/** The runner of a spec with `audio_agent:` (one per spec, so an HTTP / module adapter is set up once). */
function audioRunnerFor(spec: EvalSpec, baseDir: string): AudioAgentRunner {
  let r = audioRunners.get(spec);
  if (!r) {
    r = new AudioAgentRunner(spec.audio_agent as unknown as AgentConfig, { baseDir, speech: spec.test_cases.find((t) => t.audio?.provider)?.audio?.provider });
    audioRunners.set(spec, r);
    openAudioRunners.add(r);
  }
  return r;
}

/**
 * Run a single test case once against the runner, in the given working
 * directory (`cwd`, an isolated workspace when isolation is enabled).
 */
export async function runTestCase(
  runner: AgentRunner,
  spec: EvalSpec,
  tc: TestCaseDef,
  runIndex: number,
  cwd?: string,
  judge?: Judge,
  budgets?: Budgets,
  defaultModel?: string,
  extras?: { configTimeout?: number; signal?: AbortSignal; evalsDir?: string; audioAddon?: boolean },
): Promise<TestCaseResult> {
  void runIndex;
  const active: AgentRunner = spec.audio_agent ? audioRunnerFor(spec, extras?.evalsDir ?? cwd ?? process.cwd()) : runner;
  // UUID is the test_cases.id PK. Session logs must use the same value so
  // getSessionLogsForRun (JOIN session_logs.test_case_id = test_cases.id) and
  // dashboard download URLs can find the row. YAML `tc.id` is stored as case_id.
  const id = randomUUID();
  const runConfig: RunConfig = {
    model: spec.runner?.model ?? defaultModel,
    cwd,
    timeout: resolveRunTimeout(spec.runner?.timeout, extras?.configTimeout),
    agent: agentForRun(spec, cwd),
    parentAgent: spec.parent,
    mode: spec.mode,
    skillPath: spec.mode === 'skill' && spec.skill
      ? resolve(cwd ?? process.cwd(), '.opencode', 'skills', spec.skill, 'SKILL.md')
      : undefined,
    commandPath: commandPathFor(spec, cwd),
    continueOnCheckpoint: spec.runner?.continue_on_checkpoint,
    maxContinues: spec.runner?.max_continues,
    testCaseId: id,
    signal: extras?.signal,
    allowedTools: spec.runner?.allowed_tools,
    permissionMode: spec.runner?.permission_mode,
  };
  const started = Date.now();
  let prompt = tc.prompt;
  const audioCtx: AudioEvalContext = {};
  let cleanupAudio = (): void => undefined;
  let replyFile: string | undefined; // the audio the agent answered with (kept for the run view)
  let agentText: string | undefined;
  let agentHeard: string | undefined;

  try {
    // Audio belongs to the Voice add-on: when the caller says it is off, a case that uses audio is an error, never a silent skip.
    if (extras?.audioAddon === false && (spec.audio_agent || tc.audio || tc.audio_reply || tc.assert.some((a) => a.type === 'audio'))) {
      throw new Error(audioAddonOffMessage());
    }
    // Optional spoken input (S27): the agent gets the transcript as text and / or the audio file as an attachment.
    if (tc.audio) {
      // an audio agent is sent the recording itself (the transcript would defeat the point of testing speech in)
      const prepared = await prepareAudioInput(spec.audio_agent ? { ...tc.audio, deliver: tc.audio.deliver ?? 'attach' } : tc.audio, tc.prompt, {
        caseId: tc.id,
        bases: [extras?.evalsDir, cwd],
        needTranscript: tc.assert.some((a) => a.type === 'audio' && a.audio_check === 'input_intelligible'),
      });
      cleanupAudio = prepared.cleanup;
      prompt = prepared.prompt;
      audioCtx.input = prepared.context;
      audioCtx.lang = tc.audio.lang;
      runConfig.audioLang = tc.audio.lang;
      if (prepared.attachments.length > 0) {
        if (active.attaches) runConfig.attachments = prepared.attachments;
        else prompt += `

(Audio file of the user's message: ${prepared.attachments.join(', ')})`; // this runner cannot attach files: name the path
      }
    }
    const output = await active.invoke(prompt, runConfig);
    let text = output.output;
    if (output.audio) {
      // an audio agent answered: its spoken reply, what it heard, what it reported and its own timings feed the `type: audio` assertions
      const previous = cleanupAudio;
      cleanupAudio = (): void => {
        previous();
        output.audio?.cleanup?.();
      };
      audioCtx.heard = output.audio.heard;
      agentHeard = output.audio.heard;
      agentText = output.audio.replyText;
      replyFile = output.audio.replyAudio;
      audioCtx.meta = output.audio.meta;
      audioCtx.timings = output.audio.timings;
    }
    // Optional audio reply: a file the agent produced in its working directory, or the spoken answer of an audio agent.
    if (tc.audio_reply) {
      audioCtx.reply = await loadAudioReply(tc.audio_reply, cwd);
      replyFile = resolve(cwd ?? process.cwd(), tc.audio_reply.file);
    } else if (output.audio) {
      audioCtx.reply = await loadAudioReply({ file: output.audio.replyAudio, ...(tc.audio?.lang ? { lang: tc.audio.lang } : {}), ...(tc.audio?.provider ? { provider: tc.audio.provider } : {}) }, undefined);
      // the text assertions (contains / regex / judge) read the words that were spoken
      if (!text.trim() && 'transcript' in audioCtx.reply) text = audioCtx.reply.transcript.text;
    }
    const assertions = await runAssertions(text, output.trace, tc.assert, {
      judge,
      cwd,
      ...(tc.audio || tc.audio_reply ? { audio: audioCtx, durationMs: output.duration } : {}),
      // Primary agent: caller of top-level delegations (delegation / atlas-consistency),
      // owner of atlas deniedWrites (no-forbidden-writes).
      agent: spec.parent ?? runConfig.agent,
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
      description: tc.description,
      prompt,
      output: text,
      duration: output.duration,
      tokens: output.tokens,
      cost: output.cost,
      assertions: allAssertions,
      trace: output.trace,
    };
  } catch (err) {
    const message = stripAnsi(err instanceof Error ? err.message : String(err));
    const timedOut = /timed out after/i.test(message);
    return {
      id,
      caseId: tc.id,
      status: timedOut ? 'timeout' : 'error',
      description: tc.description,
      prompt,
      output: message,
      duration: Date.now() - started,
      tokens: { input: 0, output: 0 },
      cost: 0,
      assertions: [],
      trace: [],
    };
  } finally {
    // Keep the sample and the answer for the run view (the person judges whether a passing case really passed); never fail a case for it.
    if (extras?.audioAddon !== false && (audioCtx.input || replyFile)) {
      try {
        const r = audioCtx.reply;
        const meta: EvalAudioMeta = {
          ...(audioCtx.input
            ? {
                input: {
                  source: tc.audio?.say !== undefined ? 'say' : 'file',
                  ...(tc.audio?.say !== undefined ? { said: tc.audio.say } : {}),
                  ...(tc.audio?.lang ? { lang: tc.audio.lang } : {}),
                  ...(audioCtx.input.transcript ? { transcript: audioCtx.input.transcript.text } : {}),
                  durationMs: Math.round(audioCtx.input.metrics.durationMs),
                },
              }
            : {}),
          ...(r || agentText || agentHeard
            ? {
                reply: {
                  ...(r && 'transcript' in r ? { transcript: r.transcript.text, durationMs: Math.round(r.metrics.durationMs) } : {}),
                  ...(r && 'missing' in r ? { missing: r.missing } : {}),
                  ...(agentHeard ? { heard: agentHeard } : {}),
                  ...(agentText ? { replyText: agentText } : {}),
                },
              }
            : {}),
          ...(spec.audio_agent ? { audioAgent: true } : {}),
        };
        saveEvalAudio(id, { inputFile: audioCtx.input?.file, replyFile, meta });
      } catch {
        // the audio store is a convenience for the dashboard
      }
    }
    cleanupAudio();
  }
}

/**
 * Judge for LLM-backed assertions (S11). The default binding (role `judge` → opencode harness) keeps today's path when a
 * server is configured (`OpenCodeJudge` over `opencode serve`); otherwise — or whenever the role is bound to another
 * provider/model — the judge goes through llm-providers (`opencode run`, Anthropic, OpenRouter, …) and is usage-logged.
 */
export function createJudge(config: Config, llm?: ResolvedSettings, project?: string): Judge | undefined {
  if (!llm) return config.runner.server ? new OpenCodeJudge(config.runner.server) : undefined;
  const judge = llm.roles.judge;
  if (judge.provider === 'opencode' && !judge.model && config.runner.server) return new OpenCodeJudge(config.runner.server);
  return new ClientJudge(llm, { caller: 'agent-eval run', ...(project ? { project } : {}) });
}

export function createAgentRunner(
  backend: EvalBackend | 'cli',
  config: Config,
  recorder?: SessionLogRecorder,
  llm?: ResolvedSettings,
  project?: string,
): { runner: AgentRunner; judge?: Judge; label: RunBackend } {
  if (backend === 'cli') {
    return { runner: new CliRunner(recorder), label: 'cli' };
  }
  const judge = createJudge(config, llm, project);
  if (backend === 'copilot') {
    return {
      runner: new CopilotCliRunner({
        executable: process.env['AGENT_EVAL_COPILOT_BIN'],
        recorder,
      }),
      judge,
      label: 'copilot',
    };
  }
  if (backend === 'claude') {
    // LLM-backed assertions keep using the OpenCode judge: runner.server, or the default
    // `opencode serve` address (same as the opencode backend) when unset.
    return {
      runner: new ClaudeCliRunner({
        executable: process.env['AGENT_EVAL_CLAUDE_BIN'],
        recorder,
      }),
      judge: new OpenCodeJudge(config.runner.server),
      label: 'claude',
    };
  }
  // opencode
  if (config.runner.exec === 'server') {
    return {
      runner: new OpenCodeRunner(config.runner.server),
      judge,
      label: 'opencode',
    };
  }
  return {
    runner: new OpenCodeCliRunner({
      server: config.runner.server,
      executable: process.env['AGENT_EVAL_OPENCODE_BIN'],
      recorder,
    }),
    judge,
    label: 'opencode',
  };
}

interface BackendRunContext {
  specs: EvalSpec[];
  runner: AgentRunner;
  judge?: Judge;
  label: RunBackend;
  projectDirOverride?: string;
  runProjectName?: string;
  runProjectPath?: string;
  /**
   * Batch id for this invocation (#50). Every run written by this call carries
   * it, so a fan-out (`--parallel`, `repeats`, multiple runner backends) still
   * reads as one run. Omitted = the rows stay `job_id IS NULL`.
   */
  jobId?: string;
  isolation: 'none' | 'worktree' | 'copy';
  /** Git ref (branch/tag/sha) the isolated worktree is checked out at; omitted = HEAD. */
  ref?: string;
  parallel: number;
  repeats?: string;
  threshold?: string;
  budgetTokens?: string;
  ciBudgetTokens?: number;
  json?: boolean;
  defaultModel?: string;
  configTimeout?: number;
  db: BetterSqlite3.Database;
  git: Awaited<ReturnType<typeof getGitInfo>>;
  /** Where the *.eval.yaml live: relative audio recordings of test cases are looked up here first. */
  evalsDir?: string;
  /** Is the project's Voice add-on on? Audio in evals needs it. */
  audioAddon?: boolean;
  onProgress?: (event: ProgressEvent) => void;
  signal?: AbortSignal;
}

function reportProgress(ctx: BackendRunContext, event: ProgressEvent): void {
  if (ctx.onProgress) ctx.onProgress(event);
  else emitProgress(event);
}

export async function executeSpecsForBackend(ctx: BackendRunContext): Promise<RunResult[]> {
  const {
    specs,
    runner,
    judge,
    label,
    projectDirOverride,
    runProjectName,
    runProjectPath,
    jobId,
    isolation,
    ref,
    parallel,
    repeats,
    threshold,
    budgetTokens,
    ciBudgetTokens,
    json,
    db,
    git,
  } = ctx;

  const specProjectCwd = specs.map((s) => resolveProjectDir(projectDirOverride, s.runner?.cwd));
  const executions = expandExecutions(specs, repeats);
  const total = executions.length;
  reportProgress(ctx, {
    type: 'plan',
    total,
    specs: specs.map((s) => ({
      name: specLabel(s),
      cases: s.test_cases.reduce((n, tc) => n + repeatCountFor(s, tc, repeats), 0),
    })),
  });

  let completed = 0;
  let setupError: string | null = null;
  const flat = await mapWithConcurrency(executions, parallel, async (ex, index) => {
    const spec = specs[ex.specIndex]!;
    const tc = spec.test_cases[ex.tcIndex]!;
    const specName = specLabel(spec);
    const projectCwd = specProjectCwd[ex.specIndex];
    let dir: string | undefined = projectCwd;
    let cleanup: () => void = () => {};
    if (isolation !== 'none') {
      if (!projectCwd) {
        throw new Error('Isolation requires a project directory (set --project-dir or runner.cwd).');
      }
      const ws = prepareWorkspace(projectCwd, isolation, ref);
      dir = ws.dir;
      cleanup = ws.cleanup;
    }
    const budgets: Budgets = {
      tokens: resolveTokenBudget(budgetTokens, spec.metrics?.token_budget, ciBudgetTokens),
      timeSec: spec.metrics?.time_budget,
    };
    reportProgress(ctx, {
      type: 'case-start',
      index,
      total,
      spec: specName,
      caseId: tc.id,
      repeat: ex.repeatIndex,
    });
    try {
      const result = await runTestCase(
        runner,
        spec,
        tc,
        ex.repeatIndex,
        dir,
        judge,
        budgets,
        ctx.defaultModel,
        { configTimeout: ctx.configTimeout, signal: ctx.signal, ...(ctx.evalsDir ? { evalsDir: ctx.evalsDir } : {}), ...(ctx.audioAddon !== undefined ? { audioAddon: ctx.audioAddon } : {}) },
      );
      completed += 1;
      reportProgress(ctx, {
        type: 'case-done',
        index,
        total,
        spec: specName,
        caseId: tc.id,
        repeat: ex.repeatIndex,
        status: result.status,
        durationMs: result.duration,
        completed,
      });
      return result;
    } finally {
      cleanup();
    }
  }, ctx.signal).catch((err: unknown) => {
    if (err instanceof RunCancelledError) throw err;
    setupError = err instanceof Error ? err.message : String(err);
    return [] as TestCaseResult[];
  });

  if (setupError) {
    throw new Error(setupError);
  }

  const allResults: RunResult[] = [];
  let cursor = 0;
  for (const spec of specs) {
    const allTestCaseResults: TestCaseResult[] = [];
    const repeatResults: RepeatResult[] = [];

    // Per-case aggregate, built for every case (not just repeated ones) so the
    // run status is decided by pass rate vs `pass_threshold`. Only cases that
    // actually repeated are reported/persisted as repeatResults.
    const caseAggregates: Array<{ runs: TestCaseResult[]; agg: RepeatResult }> = [];

    for (const tc of spec.test_cases) {
      const rc = repeatCountFor(spec, tc, repeats);
      const runs = flat.slice(cursor, cursor + rc);
      cursor += rc;
      const agg = buildRepeatResult(tc.id, runs, passThresholdFor(spec, tc, threshold));
      caseAggregates.push({ runs, agg });
      if (rc > 1) {
        repeatResults.push(agg);
      }
      allTestCaseResults.push(...runs);
    }

    const metrics = aggregateMetrics(allTestCaseResults);
    // A case counts as failing only when its pass rate misses the threshold —
    // otherwise a threshold below 1.0 could never change the outcome, since a
    // single flaky repetition would sink the whole run.
    const failedCases = caseAggregates.filter((c) => c.agg.status !== 'pass');
    const allPassed = failedCases.length === 0;
    // Infrastructure failures must not be hidden by pass_threshold: a single
    // error/timeout repeat poisons the run even when the case still "passes".
    const anyError = caseAggregates.some((c) =>
      c.runs.some((t) => t.status === 'error' || t.status === 'timeout'),
    );

    const used = collectUsedInventory(
      spec,
      allTestCaseResults.flatMap((tc) => tc.trace),
      { models: ctx.defaultModel ? [ctx.defaultModel] : [] },
    );
    const suite = suiteNameFromSpec(spec);
    const runResult: RunResult = {
      runId: randomUUID(),
      evalSpec: suite,
      agent: declaredTargetName(spec),
      suite,
      skill: spec.skill,
      parent: spec.parent,
      mode: spec.mode,
      command: spec.command,
      usedAgents: used.agents,
      usedSkills: used.skills,
      usedCommands: used.commands,
      usedModels: used.models,
      description: spec.description,
      timestamp: new Date(),
      project: runProjectName,
      projectPath: runProjectPath,
      runner: label,
      // #50: same id on every run of this invocation, whatever the spec count.
      jobId,
      git,
      totalTokens: metrics.totalTokens,
      totalCost: metrics.totalCost,
      totalDuration: metrics.totalDuration,
      status: anyError ? 'error' : allPassed ? 'pass' : 'fail',
      testCases: allTestCaseResults,
      // Threshold summary counted in cases, not repetitions — the dashboard
      // reads these via json_extract for the list and trend views.
      // `passThreshold` is null when cases disagree on the threshold.
      meta: {
        passThreshold: uniformThreshold(caseAggregates.map((c) => c.agg.passThreshold)),
        caseCount: caseAggregates.length,
        casesPassed: caseAggregates.length - failedCases.length,
        ...(repeatResults.length > 0 ? { repeatResults } : {}),
      },
    };

    try {
      insertRun(db, runResult);
    } catch (storageErr) {
      console.error(`  ⚠ Storage error: ${storageErr instanceof Error ? storageErr.message : String(storageErr)}`);
    }

    reportProgress(ctx, {
      type: 'run-done',
      spec: runResult.evalSpec,
      runId: runResult.runId,
      status: runResult.status,
      completed,
      total,
    });

    allResults.push(runResult);

    if (json) {
      console.log(JSON.stringify(runResult, null, 2));
    } else {
      printRunResult(runResult);
      for (const rr of repeatResults) {
        console.log(
          `  ↻ ${rr.caseId}: ${rr.passCount}/${rr.repeats} passed ` +
          `(${(rr.passRate * 100).toFixed(0)}% vs ${(rr.passThreshold * 100).toFixed(0)}% threshold) ` +
          `→ ${rr.status}`,
        );
      }
    }
  }

  return allResults;
}

interface RunOptions {
  /** S11: role bindings from the LLM settings, CLI layer (`agent-eval providers list`). */
  runnerModel?: string;
  judgeProvider?: string;
  judgeModel?: string;
  agent?: string;
  tag?: string;
  level?: string;
  spec?: string;
  case?: string;
  parallel?: string;
  isolation?: string;
  ref?: string;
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
  runner?: string;
  backend?: string;
  jobId?: string;
}

export const runCommand = new Command('run')
  .description('Run eval specs against agents')
  .option('--agent <name>', 'Filter specs by agent name')
  .option('--tag <tag>', 'Filter test cases by tag')
  .option('--level <level>', 'Filter specs by level (e2e, unit)')
  .option('--spec <name>', 'Run only one spec (file name, with or without .eval.yaml, or agent/skill name)')
  .option('--case <id>', 'Run only the test case with this id')
  .option('--runner <backend>', 'Runner backend: opencode | copilot | claude | all | cli (overrides config runner.type; "all" adds claude only when it is on PATH)')
  .option('--backend <backend>', 'Alias for --runner')
  .option('--parallel <n>', 'Run up to N test-case executions concurrently (requires isolation)')
  .option('--isolation <mode>', 'Per-run filesystem isolation: none | worktree | copy')
  .option('--ref <ref>', 'Check the run\'s isolated worktree out at this git ref (branch, tag or sha) instead of HEAD — needs --isolation worktree; the project\'s own checkout is never touched')
  .option('--job-id <id>', 'Batch id stamped on every run of this invocation (#50). One invocation = one run in the UI, whatever the spec count; every run written here shares this id.')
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
  .option('--runner-model <id>', 'Model for the runner (provider/model); overrides llm.roles.runner / runner.model')
  .option('--judge-provider <id>', 'Provider for llm-judge / guideline-check assertions (see agent-eval providers list)')
  .option('--judge-model <id>', 'Model for the judge provider')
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

    // Load and filter specs.
    // A file that does not parse must not disable the whole project (#57): invalid specs are
    // reported and the valid ones still run — the same convention `export-atlas` and
    // `GET /api/map` already use. Loading happens before any filter, so a broken sibling
    // used to kill even a run of a healthy spec named explicitly.
    const loaded = loadEvalSpecEntries(evalsDir, resolveProjectDir(projectDirOverride) ?? process.cwd());
    const invalidSpecs = loaded.invalid;
    for (const bad of invalidSpecs) {
      console.warn(`invalid spec skipped: ${bad.file}: ${bad.error}`);
    }
    if (loaded.specs.length === 0 && invalidSpecs.length > 0) {
      console.error(
        `no valid eval specs to run — ${String(invalidSpecs.length)} file(s) could not be parsed:`,
      );
      for (const bad of invalidSpecs) console.error(`  ${bad.file}: ${bad.error}`);
      process.exitCode = 1;
      return;
    }
    let specs = loaded.specs.map((entry) => entry.spec);
    if (opts.agent) specs = filterByAgent(specs, opts.agent);
    if (opts.tag) specs = filterByTag(specs, opts.tag);
    if (opts.level) specs = filterByLevel(specs, opts.level);
    if (opts.spec) specs = filterBySpec(specs, opts.spec);
    if (opts.case) specs = filterByCase(specs, opts.case);

    const filtered = await filterSpecsForProject(specs, resolveProjectDir(projectDirOverride));
    for (const skip of filtered.skipped) {
      console.warn(`  skipping ${skip.name}: ${skip.reason}`);
    }
    for (const w of filtered.warnings) {
      console.warn(`  warning ${w.name}: ${w.message}`);
    }
    specs = filtered.specs;

    if (specs.length === 0) {
      console.error('No eval specs matched the given filters.');
      if (filtered.skipped.length > 0) {
        console.error(
          `  (${String(filtered.skipped.length)} spec(s) skipped because the agent/skill is not in the project)`,
        );
      }
      process.exitCode = 1;
      return;
    }

    // Isolation + parallelism (CLI flag > spec runner.* > config).
    const isolation = resolveIsolation(opts.isolation, specs, config.runner.isolation);
    if (!['none', 'worktree', 'copy'].includes(isolation)) {
      console.error(`Invalid --isolation "${isolation}" (expected none|worktree|copy)`);
      process.exitCode = 1;
      return;
    }
    // #35: a ref is only meaningful with a worktree — that is the one mode that can check a
    // different commit out without touching the project. Refuse rather than silently ignoring it:
    // a run that quietly evaluated HEAD while the user asked for another branch is a wrong result
    // reported as a real one. `copy` is refused too (a copy always mirrors the working tree).
    const ref = opts.ref?.trim() || undefined;
    if (ref && isolation !== 'worktree') {
      console.error(
        `--ref ${ref} needs --isolation worktree (got "${isolation}"). ` +
          'A worktree checks the ref out for this run only, leaving your current checkout alone; ' +
          'with "none" or "copy" the run would silently use the current working tree instead. ' +
          'Re-run with --isolation worktree, or drop --ref to evaluate the current checkout.',
      );
      process.exitCode = 1;
      return;
    }
    let parallel: number;
    try {
      parallel = resolveParallel(opts.parallel, specs, config.runner.parallel);
      assertExecParallel(config.runner.exec, parallel);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
      return;
    }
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

    const threshold = resolveCliThresholdPct(opts, config.ci.threshold);
    try {
      if (threshold !== undefined) parseCliThresholdPct(threshold);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
      return;
    }

    let backends: EvalBackend[] | 'cli';
    try {
      const selection = opts.runner ?? opts.backend ?? config.runner.type ?? 'opencode';
      const claudeAvailable = isClaudeAvailable();
      backends = resolveBackends(selection, { claudeAvailable });
      if (selection.trim().toLowerCase() === 'all' && !claudeAvailable && !opts.json) {
        console.warn('  runner "claude" skipped: `claude` is not on PATH (set AGENT_EVAL_CLAUDE_BIN to include it)');
      }
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
      return;
    }

    // S11: provider/model per role — files, agent-eval.config.yaml (llm: / legacy runner.model), AGENT_EVAL_LLM_*, flags.
    const llm = resolveAgentEvalLlm({
      config,
      projectRoot: runProjectPath ?? process.cwd(),
      cli: {
        roles: {
          ...(opts.runnerModel ? { runner: { model: opts.runnerModel } } : {}),
          ...(opts.judgeProvider || opts.judgeModel ? { judge: { ...(opts.judgeProvider ? { provider: opts.judgeProvider } : {}), ...(opts.judgeModel ? { model: opts.judgeModel } : {}) } } : {}),
        },
      },
    });
    for (const w of llm.warnings) console.warn(`  warning (llm settings): ${w}`);
    const git = await getGitInfo(runProjectPath ?? process.cwd());
    const dbPath = resolveDbPath({ configStorage: config.storage });
    const db = initDatabase(dbPath);
    // Voice add-on of this project: it switches audio in evals on and names the speech engine.
    const voice = runProjectPath ? voiceAddon(projectsFilePath(dbPath), runProjectPath) : undefined;
    const audioAddon = voice !== undefined;
    if (voice?.provider) setDefaultSpeechProvider(voice.provider);
    const audioSpecs = audioAddon ? [] : specs.filter(specUsesAudio);
    if (audioSpecs.length > 0) {
      console.error(`${audioAddonOffMessage(runProjectPath)}\n  specs that use audio: ${audioSpecs.map((s) => s.sourceFile ?? s.agent ?? '?').join(', ')}`);
      process.exitCode = 1;
      return;
    }
    const recorder = new SessionLogRecorder(db);
    const abort = new AbortController();
    const onAbort = () => abort.abort();
    process.once('SIGINT', onAbort);
    process.once('SIGTERM', onAbort);

    const allResults: RunResult[] = [];
    // #50: one invocation = one run. Resolved once, before the backend loop, so
    // every run of this invocation — however many specs, backends, repeats or
    // parallel executions it fans out into — carries the same batch id.
    const jobId = opts.jobId?.trim() || randomUUID();
    const backendList: Array<EvalBackend | 'cli'> =
      backends === 'cli' ? ['cli'] : backends;

    let anyBackendRan = false;
    for (const backend of backendList) {
      const backendSpecs =
        backend === 'cli' ? specs : filterByBackend(specs, backend);
      if (backendSpecs.length === 0) {
        console.warn(`  no specs target runner "${backend}" — skipping`);
        continue;
      }
      anyBackendRan = true;
      if (!opts.json) {
        console.log(`\n▶ runner: ${backend} (${String(backendSpecs.length)} spec(s))\n`);
      }

      const { runner, judge, label } = createAgentRunner(backend, config, recorder, llm, runProjectPath);
      try {
        const results = await executeSpecsForBackend({
          specs: backendSpecs,
          runner,
          judge,
          label,
          projectDirOverride,
          runProjectName,
          runProjectPath,
          jobId,
          isolation,
          ref,
          parallel,
          repeats: opts.repeats,
          threshold,
          budgetTokens: opts.budgetTokens,
          ciBudgetTokens: config.ci.budget_tokens,
          json: opts.json,
          defaultModel: llm.roles.runner.model || config.runner.model,
          configTimeout: config.runner.timeout,
          db,
          git,
          evalsDir,
          audioAddon,
          signal: abort.signal,
        });
        allResults.push(...results);
      } catch (err) {
        process.removeListener('SIGINT', onAbort);
        process.removeListener('SIGTERM', onAbort);
        if (err instanceof RunCancelledError) {
          console.error('Run cancelled.');
          process.exitCode = 130;
        } else {
          console.error(err instanceof Error ? err.message : String(err));
          process.exitCode = 1;
        }
        db.close();
        return;
      }
    }

    process.removeListener('SIGINT', onAbort);
    process.removeListener('SIGTERM', onAbort);
    for (const r of openAudioRunners) r.close();
    openAudioRunners.clear();
    closeSpeechProviders(); // the local speech engine is a Python worker; stop it when the run is over

    if (!anyBackendRan) {
      console.error('No eval specs matched the selected runner backend(s).');
      process.exitCode = 1;
      db.close();
      return;
    }

    // The run itself succeeded; the skipped files are still reported (#57) so a broken spec
    // is never silently invisible — on stdout for the terminal, on stderr for the dashboard log.
    if (!opts.json && invalidSpecs.length > 0) {
      console.log(
        `\n⚠ ${String(invalidSpecs.length)} spec file(s) skipped as invalid: ${invalidSpecs.map((b) => b.file).join(', ')}`,
      );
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
