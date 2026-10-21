import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { mapWithConcurrency } from '../cli/parallel.js';
import { runAssertions } from '../assertions/engine.js';
import type { Judge } from '../assertions/judge.js';
import { prepareWorkspace, type IsolationMode } from '../runner/isolation.js';
import type { AgentRunner } from '../runner/interface.js';
import type { AssertionResult, RunConfig } from '../types.js';
import type { TrainTask } from './dataset.js';
import type { Evaluate, TaskScore } from './loop.js';
import { prepareScopedWorkspace, scopePaths, workspaceFingerprint, type WorkspaceScope } from './workspace.js';
import { hashKey, type ResultCache } from './cache.js';
import type { MemoryGuard } from './memory.js';

/**
 * Real rollouts (F3, F4): each task runs in its own isolated copy of the project with the candidate document installed, through an
 * existing runner (opencode / copilot / claude) and the existing assertion engine. The project on disk is never written.
 */

export interface TrainTarget {
  kind: 'skill' | 'agent';
  /** Skill or agent name (as OpenCode knows it). */
  name: string;
  /** Path of the document inside the project, relative to its root (e.g. `.opencode/skills/x/SKILL.md`). */
  relPath: string;
  /**
   * Skill only. `inline`: the text is put in the prompt (like `mode: skill`). `installed`: the skill is installed in the workspace and
   * the agent must load it itself, which also exercises the `description` trigger.
   */
  wiring?: 'inline' | 'installed';
}

export interface RunnerEvaluatorOptions {
  runner: AgentRunner;
  projectDir: string;
  target: TrainTarget;
  /** Target model, `provider/model`. */
  model?: string;
  timeout?: number;
  isolation?: Exclude<IsolationMode, 'none'>;
  /** What is copied into each workspace. Absent or `full` copies the whole project (via `isolation`); `minimal` copies only what the harness reads. */
  scope?: WorkspaceScope;
  parallel?: number;
  /** Executions per task; a task counts as passed only when every one passes, its score is their mean (default 1). */
  repeats?: number;
  /** Retries of a run lost to a transient error (connection, provider) before it is marked errored (default 2). */
  retries?: number;
  /** Wait before a retry, ms; grows with each attempt (default 3000; 0 in tests). */
  retryDelayMs?: number;
  judge?: Judge;
  /** Called after every finished execution (also a failed, retried or reused one), so a long scoring pass can show its progress. */
  onRun?: () => void;
  /** Saved results: an execution already done for the same document, task, repeat and settings is reused, not run again. */
  cache?: ResultCache;
  /** Everything else the result depends on and this module cannot see (judge model, runner, wiring …). */
  cacheContext?: Record<string, unknown>;
  /** Waits for free memory before an execution that has to run, and rests after it. */
  guard?: MemoryGuard;
  signal?: AbortSignal;
}

/** Run config for one execution. Pure, so the wiring is unit-testable. */
export function runConfigFor(target: TrainTarget, workspaceDir: string, model: string | undefined, timeout: number | undefined): RunConfig {
  const docPath = join(workspaceDir, target.relPath);
  const base: RunConfig = { cwd: workspaceDir, ...(model ? { model } : {}), ...(timeout ? { timeout } : {}) };
  if (target.kind === 'agent') return { ...base, mode: 'standalone', agent: target.name };
  if ((target.wiring ?? 'inline') === 'inline') return { ...base, mode: 'skill', skillPath: docPath };
  return { ...base, mode: 'standalone' };
}

/** What the optimizer may be told about a failed assertion: behaviour, not the verifier's pattern or expected string. */
export function safeFailure(a: AssertionResult): string {
  switch (a.type) {
    case 'contains': return 'the reply is missing required content';
    case 'not_contains': return 'the reply contains something it must not';
    case 'regex':
    case 'schema': return 'the reply does not have the required form';
    default: return a.message ? a.message.slice(0, 300) : `a ${a.type} check was not satisfied`;
  }
}

/** Errors that say nothing about the document under test: the connection or the provider failed, not the agent. */
export const TRANSIENT_ERROR = /transport|socket|unable to connect|econn|enotfound|eai_again|etimedout|network|fetch failed|rate.?limit|too many requests|\b429\b|\b50[0234]\b|overloaded|temporar|try again|service unavailable|bad gateway|connection (?:closed|reset|refused|lost)/i;

/** Several executions of one task → one score: mean score, passed only if all passed, the output/failures of the first failing run. Errored runs are left out; all errored → errored. */
export function aggregateRepeats(id: string, allRuns: readonly TaskScore[]): TaskScore {
  const runs = allRuns.filter((r) => !r.errored);
  if (runs.length === 0) return { ...allRuns[0]!, id, errored: true };
  if (runs.length === 1) return runs[0]!;
  const failing = runs.find((r) => !r.passed) ?? runs[0]!;
  const failures = [...new Set(runs.flatMap((r) => r.failures))];
  const tokens = runs.reduce((n, r) => n + (r.tokens ?? 0), 0);
  return { id, passed: runs.every((r) => r.passed), score: runs.reduce((n, r) => n + r.score, 0) / runs.length, output: failing.output, failures, tokens };
}

export function runnerEvaluator(o: RunnerEvaluatorOptions): Evaluate {
  return async (doc, tasks) => {
    const repeats = Math.max(1, Math.floor(o.repeats ?? 1));
    const retries = Math.max(0, Math.floor(o.retries ?? 2));
    const delay = o.retryDelayMs ?? 3000;
    const attempt = async (task: TrainTask): Promise<TaskScore> => {
      const ws = o.scope && o.scope.profile === 'minimal' ? prepareScopedWorkspace(o.projectDir, scopePaths(o.scope, o.target.relPath)) : prepareWorkspace(o.projectDir, o.isolation ?? 'copy');
      try {
        const file = join(ws.dir, o.target.relPath);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, doc, 'utf-8');
        const config = runConfigFor(o.target, ws.dir, o.model, o.timeout);
        const out = await o.runner.invoke(task.prompt, { ...config, ...(o.signal ? { signal: o.signal } : {}) });
        const results = await runAssertions(out.output, out.trace, task.assert, { cwd: ws.dir, ...(o.judge ? { judge: o.judge } : {}), ...(o.target.kind === 'agent' ? { agent: o.target.name } : {}) });
        const passed = results.filter((r) => r.passed).length;
        return { id: task.id, passed: results.length > 0 && passed === results.length, score: results.length ? passed / results.length : 0, output: out.output, failures: results.filter((r) => !r.passed).map(safeFailure), tokens: out.tokens.input + out.tokens.output };
      } catch (err) {
        // a run that errored is a failed run with a reason, never a skipped one: skipping would inflate the score
        const message = err instanceof Error ? err.message : String(err);
        const transient = TRANSIENT_ERROR.test(message);
        return { id: task.id, passed: false, score: 0, output: '', failures: [`the run failed: ${message.slice(0, 200)}`], ...(transient ? { errored: true } : {}) };
      } finally {
        ws.cleanup();
      }
    };
    /** One execution; a run lost to a transient error is tried again, and if it keeps failing it is marked errored (not scored). */
    const once = async (task: TrainTask): Promise<TaskScore> => {
      let last = await attempt(task);
      for (let n = 1; n <= retries && last.errored; n++) {
        if (delay > 0) await new Promise((r) => setTimeout(r, delay * n));
        last = await attempt(task);
      }
      return last;
    };
    // every execution of every task (repeats included) goes through ONE pool, so `parallel` is the real number of agent processes at a
    // time; running the repeats of a task side by side multiplied it and was the memory hog
    const docKey = hashKey(doc);
    // the files around the document are part of what a result depends on (a rule file that changed is a different test)
    const around = o.cache ? workspaceFingerprint(o.projectDir, o.scope, o.target.relPath) : '';
    const executions = tasks.flatMap((task) => Array.from({ length: repeats }, (_, rep) => ({ task, rep })));
    const runExecution = async ({ task, rep }: { task: TrainTask; rep: number }): Promise<TaskScore> => {
      const key = o.cache ? hashKey('exec', docKey, task.id, hashKey(task.prompt, task.assert), rep, { model: o.model, target: o.target, scope: o.scope, timeout: o.timeout, ctx: o.cacheContext, around }) : undefined;
      if (o.cache && key) {
        const hit = o.cache.get<TaskScore>('exec', key);
        if (hit) {
          o.onRun?.();
          return hit;
        }
      }
      await o.guard?.ready();
      const result = await once(task);
      // only a real outcome is remembered: a run that could not complete (connection, tool start) is tried again next time
      if (o.cache && key && !result.errored && !result.failures.some((f) => f.startsWith('the run failed'))) o.cache.set('exec', key, result);
      o.onRun?.();
      await o.guard?.after();
      return result;
    };
    const results = await mapWithConcurrency(executions, o.parallel ?? 1, (e) => runExecution(e), o.signal);
    return tasks.map((task, i) => aggregateRepeats(task.id, results.slice(i * repeats, (i + 1) * repeats)));
  };
}
