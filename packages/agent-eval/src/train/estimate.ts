/**
 * What a training run will cost before it starts (N2). Counted in task executions (one agent run each), the unit `maxRuns` caps.
 * The upper bound assumes every step has failures, produces an applicable edit and gets scored on val; real runs are usually lower.
 */

export interface EstimateInput {
  train: number;
  val: number;
  test: number;
  steps: number;
  batchSize: number;
  scoreTest?: boolean;
  /** Executions per task (default 1). */
  repeats?: number;
  /** Stratified split: the original document is first scored on every task (train too), and val/test baselines reuse that. */
  stratified?: boolean;
}

export interface Estimate {
  /** Baseline val (+ test) before any edit. */
  baseline: number;
  /** One step: the train batch plus the candidate on val. */
  perStep: number;
  /** Upper bound for the whole run, including the final test pass. */
  max: number;
  /** A run with no accepted edit: baseline + one batch per step (no candidate scored when nothing fails). */
  min: number;
  /** Optimizer calls (one per step at most). */
  optimizerCalls: number;
}

export function estimateRuns(i: EstimateInput): Estimate {
  const test = (i.scoreTest ?? true) ? i.test : 0;
  const batch = Math.min(i.batchSize, i.train);
  const baseline = i.stratified ? i.train + i.val + (i.test) : i.val + test;
  const perStep = batch + i.val;
  const r = Math.max(1, Math.floor(i.repeats ?? 1));
  return { baseline: baseline * r, perStep: perStep * r, max: (baseline + i.steps * perStep + test) * r, min: (baseline + i.steps * batch) * r, optimizerCalls: i.steps };
}
