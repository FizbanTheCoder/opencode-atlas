import type { TaskScore } from './loop.js';

/**
 * The validation gate (F5): a candidate replaces the current document only when its val score is strictly higher. This is what
 * makes training safe — SkillOpt's own ablation without it fell from 0.554 to 0.026 as the optimizer taught the model to game the
 * checks. `noRegression` additionally refuses a candidate that breaks any val task that passed before.
 */

export interface GateOptions {
  /** Minimum improvement of the mean val score that counts (default 0: strictly greater). */
  minDelta?: number;
  noRegression?: boolean;
}

export interface GateDecision {
  accept: boolean;
  reason: string;
  currentScore: number;
  candidateScore: number;
  regressions: string[];
}

/** Mean over the tasks that were actually scored; a task whose run could not complete is not a zero. */
export const meanScore = (scores: readonly TaskScore[]): number => {
  const real = scores.filter((s) => !s.errored);
  return real.length === 0 ? 0 : real.reduce((n, s) => n + s.score, 0) / real.length;
};

export function decideGate(current: readonly TaskScore[], candidate: readonly TaskScore[], options: GateOptions = {}): GateDecision {
  if (candidate.length !== current.length) return { accept: false, reason: 'candidate was not scored on the same val tasks', currentScore: meanScore(current), candidateScore: meanScore(candidate), regressions: [] };
  // only tasks scored on both sides are compared: one run lost to a dropped connection must not look like a gain or a loss
  const candById = new Map(candidate.map((s) => [s.id, s]));
  const pairs = current.filter((c) => !c.errored && candById.has(c.id) && !candById.get(c.id)!.errored);
  const currentScore = meanScore(pairs);
  const candidateScore = meanScore(pairs.map((c) => candById.get(c.id)!));
  const regressions = pairs.filter((c) => c.passed && !candById.get(c.id)!.passed).map((c) => c.id);
  const minDelta = options.minDelta ?? 0;
  if (pairs.length === 0) return { accept: false, reason: 'no val task was scored on both sides (every run errored)', currentScore, candidateScore, regressions };
  if (!(candidateScore > currentScore + minDelta)) return { accept: false, reason: `val ${candidateScore.toFixed(3)} is not above ${currentScore.toFixed(3)}${minDelta ? ` + ${minDelta}` : ''}`, currentScore, candidateScore, regressions };
  if (options.noRegression && regressions.length > 0) return { accept: false, reason: `improves the mean but breaks ${regressions.length} val task(s) that passed: ${regressions.join(', ')}`, currentScore, candidateScore, regressions };
  return { accept: true, reason: `val ${currentScore.toFixed(3)} → ${candidateScore.toFixed(3)}`, currentScore, candidateScore, regressions };
}
