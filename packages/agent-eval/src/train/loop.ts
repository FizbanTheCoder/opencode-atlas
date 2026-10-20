import { applyEdits, sameFrontmatter, type Edit, type EditReport } from './document.js';
import { bySplit, checkDataset, type TrainTask } from './dataset.js';
import { decideGate, meanScore, type GateDecision, type GateOptions } from './gate.js';

/**
 * The training loop (F5): rollout on a train batch → reflect → bounded edits → gate on val. The target model stays frozen; only the
 * document changes. Everything that costs money (running the agent, calling the optimizer) is injected, so the loop is testable
 * without a model and the dashboard/CLI choose the real runner.
 */

export interface TaskScore {
  id: string;
  passed: boolean;
  /** 0..1: fraction of assertions that passed (a run that errored scores 0). */
  score: number;
  output: string;
  /** Optimizer-safe descriptions of what was not met: no verifier internals (patterns, expected strings). */
  failures: string[];
  tokens?: number;
  /** The run could not complete for a reason that says nothing about the document (connection lost, provider error). Not scored: left out of means, gate comparisons and reflection. */
  errored?: boolean;
}

/** Runs the agent on each task with `doc` installed as the skill/agent definition, and scores the runs. */
export type Evaluate = (doc: string, tasks: readonly TrainTask[]) => Promise<TaskScore[]>;

export interface FailedTask {
  task: TrainTask;
  score: TaskScore;
}

export interface ReflectInput {
  doc: string;
  failures: FailedTask[];
  /** Tasks of the same batch that passed — evidence of what already works and must not be broken. */
  successes: FailedTask[];
  /** At most this many edits will be applied; more are cut. */
  budget: number;
}
export type Reflect = (input: ReflectInput) => Promise<Edit[]>;

export type StepStatus = 'accepted' | 'rejected' | 'no-failures' | 'no-edits' | 'no-change' | 'too-long' | 'budget';

export interface StepRecord {
  step: number;
  status: StepStatus;
  batch: string[];
  edits: Edit[];
  reports: EditReport[];
  gate?: GateDecision;
  /** Document after this step (the current one, whether or not the candidate was accepted). */
  doc: string;
  runsUsed: number;
}

export interface TrainOptions {
  doc: string;
  tasks: readonly TrainTask[];
  evaluate: Evaluate;
  reflect: Reflect;
  /** Optimizer steps (default 6). */
  steps?: number;
  /** Train tasks per step (default 8). */
  batchSize?: number;
  /** Edits per step at the start; `cosine` decays it to 1 by the last step (default 4 constant). */
  editBudget?: number;
  schedule?: 'constant' | 'cosine';
  gate?: GateOptions;
  /** Executions per task and scoring (the evaluator repeats; the loop only counts them against `maxRuns`). Default 1. */
  repeats?: number;
  /** Scores of the ORIGINAL document measured before the run (the stratified split needs them); val/test baselines are taken from here instead of being run again. */
  baseline?: ReadonlyMap<string, TaskScore>;
  /** Executions already spent (the baseline measurement), counted against `maxRuns`. */
  runsAlreadyUsed?: number;
  /** Hard cap on task executions (every task scored once counts once). The loop stops cleanly when the next stage would exceed it. */
  maxRuns?: number;
  /** A candidate longer than this many characters is dropped before it is scored (default 12000). */
  maxChars?: number;
  /** Score the test split before and after (default true when the dataset has one). */
  scoreTest?: boolean;
  onStep?: (record: StepRecord) => void;
  /** Called when a stage starts or finishes, with a short description and the executions counted so far. */
  onProgress?: (p: { phase: string; runsUsed: number }) => void;
}

export interface TrainResult {
  /** The accepted document with the best val score (the original when nothing was accepted). */
  best: string;
  original: string;
  steps: StepRecord[];
  val: { baseline: number; best: number };
  /** Per-task scores of the original document, so a low baseline can be told apart from run errors. */
  baselineScores: { val: TaskScore[]; test?: TaskScore[] };
  test?: { baseline: number; final: number };
  runsUsed: number;
  stopped: 'completed' | 'budget';
  warnings: string[];
}

const budgetAt = (step: number, steps: number, start: number, schedule: 'constant' | 'cosine'): number => {
  if (schedule === 'constant' || steps <= 1) return start;
  const t = step / (steps - 1);
  return Math.max(1, Math.round(1 + (start - 1) * 0.5 * (1 + Math.cos(Math.PI * t))));
};

export async function trainDocument(opts: TrainOptions): Promise<TrainResult> {
  const check = checkDataset(opts.tasks);
  if (check.errors.length) throw new Error(`dataset is not usable: ${check.errors.join('; ')}`);
  const steps = opts.steps ?? 6;
  const batchSize = Math.max(1, opts.batchSize ?? 8);
  const startBudget = Math.max(1, opts.editBudget ?? 4);
  const schedule = opts.schedule ?? 'constant';
  const maxChars = opts.maxChars ?? 12_000;
  const maxRuns = opts.maxRuns ?? Number.POSITIVE_INFINITY;
  const train = bySplit(opts.tasks, 'train');
  const val = bySplit(opts.tasks, 'val');
  const test = bySplit(opts.tasks, 'test');
  const warnings = [...check.warnings];
  const taskById = new Map(opts.tasks.map((t) => [t.id, t]));

  let runsUsed = Math.max(0, Math.floor(opts.runsAlreadyUsed ?? 0));
  const per = Math.max(1, Math.floor(opts.repeats ?? 1));
  const canAfford = (n: number): boolean => runsUsed + n * per <= maxRuns;
  const score = async (doc: string, tasks: readonly TrainTask[]): Promise<TaskScore[]> => {
    runsUsed += tasks.length * per;
    return opts.evaluate(doc, tasks);
  };

  const original = opts.doc;
  const scoreTest = (opts.scoreTest ?? true) && test.length > 0;
  // a baseline measured up front is reused as it is: the same document on the same tasks is not paid for twice
  const known = (tasks: readonly TrainTask[]): TaskScore[] | undefined => {
    const hit = tasks.map((t) => opts.baseline?.get(t.id));
    return hit.every((h) => h !== undefined) ? (hit as TaskScore[]) : undefined;
  };
  const needBaseline = (known(val) ? 0 : val.length) + (scoreTest && !known(test) ? test.length : 0);
  if (!canAfford(needBaseline)) throw new Error(`maxRuns ${maxRuns} does not cover even the baseline (${val.length} val${scoreTest ? ` + ${test.length} test` : ''} tasks)`);
  const say = (phase: string): void => opts.onProgress?.({ phase, runsUsed });
  say('baseline');
  let current = original;
  let currentVal = known(val) ?? (await score(current, val));
  const baselineVal = meanScore(currentVal);
  const testBaselineScores = scoreTest ? (known(test) ?? (await score(original, test))) : undefined;
  const testBaseline = testBaselineScores ? meanScore(testBaselineScores) : undefined;
  const baselineValScores = currentVal;

  say('baseline done');
  const records: StepRecord[] = [];
  const push = (r: Omit<StepRecord, 'runsUsed' | 'doc'>): void => {
    const rec: StepRecord = { ...r, doc: current, runsUsed };
    records.push(rec);
    opts.onStep?.(rec);
  };
  let stopped: TrainResult['stopped'] = 'completed';
  let cursor = 0;

  for (let step = 0; step < steps; step++) {
    const batch = Array.from({ length: Math.min(batchSize, train.length) }, (_, i) => train[(cursor + i) % train.length]!);
    cursor = (cursor + batch.length) % train.length;
    const ids = batch.map((t) => t.id);
    // the candidate must still be scoreable afterwards, so the whole step is checked up front
    if (!canAfford(batch.length + val.length + (scoreTest ? test.length : 0))) {
      stopped = 'budget';
      push({ step, status: 'budget', batch: ids, edits: [], reports: [] });
      break;
    }
    say(`step ${step + 1}/${steps}: trying the document on ${batch.length} training tasks`);
    const scores = await score(current, batch);
    const failures: FailedTask[] = [];
    const successes: FailedTask[] = [];
    for (const s of scores) {
      const task = taskById.get(s.id);
      if (task && !s.errored) (s.passed ? successes : failures).push({ task, score: s });
    }
    if (failures.length === 0) {
      push({ step, status: 'no-failures', batch: ids, edits: [], reports: [] });
      continue;
    }
    const budget = budgetAt(step, steps, startBudget, schedule);
    say(`step ${step + 1}/${steps}: optimizer is proposing edits`);
    const proposed = (await opts.reflect({ doc: current, failures, successes, budget })).slice(0, budget);
    if (proposed.length === 0) {
      push({ step, status: 'no-edits', batch: ids, edits: [], reports: [] });
      continue;
    }
    const { doc: candidate, reports, applied } = applyEdits(current, proposed);
    if (applied === 0 || candidate === current) {
      push({ step, status: 'no-change', batch: ids, edits: proposed, reports });
      continue;
    }
    if (!sameFrontmatter(candidate, original)) throw new Error('internal error: an edit changed the frontmatter');
    if (candidate.length > maxChars) {
      push({ step, status: 'too-long', batch: ids, edits: proposed, reports });
      continue;
    }
    say(`step ${step + 1}/${steps}: scoring the candidate on ${val.length} validation tasks`);
    const candidateVal = await score(candidate, val);
    const gate = decideGate(currentVal, candidateVal, opts.gate);
    if (gate.accept) {
      current = candidate;
      currentVal = candidateVal;
    }
    push({ step, status: gate.accept ? 'accepted' : 'rejected', batch: ids, edits: proposed, reports, gate });
  }

  say('final check on the test tasks');
  const testFinal = scoreTest && testBaseline !== undefined ? (current === original ? testBaseline : meanScore(await score(current, test))) : undefined;
  if (val.length < 10) warnings.push('val set too small to separate a real gain from noise');
  const erroredIds = new Set([...baselineValScores, ...(testBaselineScores ?? [])].filter((s) => s.errored).map((s) => s.id));
  if (erroredIds.size) warnings.push(`${erroredIds.size} task(s) could not be run at baseline (connection/provider errors) and were left out of the scores: ${[...erroredIds].join(', ')}`);
  return {
    best: current,
    original,
    steps: records,
    val: { baseline: baselineVal, best: meanScore(currentVal) },
    baselineScores: { val: baselineValScores, ...(testBaselineScores ? { test: testBaselineScores } : {}) },
    ...(testBaseline !== undefined && testFinal !== undefined ? { test: { baseline: testBaseline, final: testFinal } } : {}),
    runsUsed,
    stopped,
    warnings,
  };
}
