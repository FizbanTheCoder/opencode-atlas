import type { AssertionDef, AssertionResult, TraceEntry, TrajectoryJudgeResult } from '../types.js';
import { extractJson, type Judge } from './judge.js';
import { renderTrajectory } from './trajectory-messages.js';
import { DEFAULT_CRITERIA, TRAJECTORY_PROMPTS } from './prompts/index.js';

export type TrajectoryJudgeDef = Pick<
  AssertionDef,
  'rubric' | 'reference' | 'criteria' | 'threshold' | 'max_chars' | 'model'
>;

export interface TrajectoryJudgeOptions {
  /** The judge used to call the model. When absent, the assertion fails clearly. */
  judge?: Judge;
  /** Primary agent of the run; names steps that carry no `agent`. */
  rootAgent?: string;
}

/** Build the judge prompt for a trajectory (exported for tests and for prompt review). */
export function buildTrajectoryJudgePrompt(
  output: string,
  trace: TraceEntry[],
  def: TrajectoryJudgeDef,
  rootAgent?: string,
): string {
  const build = TRAJECTORY_PROMPTS[def.criteria ?? DEFAULT_CRITERIA];
  return build({
    transcript: renderTrajectory(trace, { maxChars: def.max_chars, rootAgent }),
    output,
    rubric: def.rubric ?? '',
    reference: def.reference,
  });
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, n));
}

/** Coerce the model's JSON into a `TrajectoryJudgeResult`, or null when it is not a verdict. */
export function parseTrajectoryVerdict(raw: unknown): TrajectoryJudgeResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const score = typeof r['score'] === 'number' ? r['score'] : Number(r['score']);
  const pass = typeof r['pass'] === 'boolean' ? r['pass'] : undefined;
  if (!Number.isFinite(score) && pass === undefined) return null;
  const violations = Array.isArray(r['violations'])
    ? r['violations'].filter((v): v is string => typeof v === 'string')
    : [];
  const safeScore = Number.isFinite(score) ? clamp01(score) : pass ? 1 : 0;
  return {
    score: safeScore,
    pass: pass ?? safeScore >= 0.5,
    reason: typeof r['reason'] === 'string' ? r['reason'] : '',
    violations,
  };
}

/**
 * `trajectory-judge`: an LLM grades the whole trajectory (tool calls, file
 * reads/writes, subagent delegations) against `rubric` and an optional
 * `reference` list of expected steps. Verdict `{score, pass, reason, violations}`.
 *
 * Pass rule: when `threshold` is set, `score >= threshold`; otherwise the
 * judge's own `pass`. The judge is the same OpenCode-backed `Judge` the other
 * LLM assertions use, so no extra provider keys are needed.
 */
export async function assertTrajectoryJudge(
  output: string,
  trace: TraceEntry[],
  def: TrajectoryJudgeDef,
  opts: TrajectoryJudgeOptions = {},
): Promise<AssertionResult> {
  const type = 'trajectory-judge';
  const expected = `${def.criteria ?? DEFAULT_CRITERIA}: ${def.rubric ?? ''}`.slice(0, 300);
  if (!def.rubric?.trim()) {
    return { type, expected, actual: undefined, passed: false, message: 'trajectory-judge requires rubric' };
  }
  if (!opts.judge) {
    return {
      type,
      expected,
      actual: undefined,
      passed: false,
      message: 'trajectory-judge requires an OpenCode judge (set runner.server and start `opencode serve`)',
    };
  }

  let raw: string;
  try {
    raw = await opts.judge.evaluate(buildTrajectoryJudgePrompt(output, trace, def, opts.rootAgent), {
      model: def.model,
    });
  } catch (err) {
    return {
      type,
      expected,
      actual: undefined,
      passed: false,
      message: `trajectory-judge call failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const verdict = parseTrajectoryVerdict(extractJson(raw));
  if (!verdict) {
    return {
      type,
      expected,
      actual: raw.slice(0, 300),
      passed: false,
      message: 'trajectory-judge could not parse a JSON verdict from the model response',
    };
  }

  const passed = def.threshold !== undefined ? verdict.score >= def.threshold : verdict.pass;
  const detail = [
    `score ${verdict.score.toFixed(2)}${def.threshold !== undefined ? ` (threshold ${def.threshold})` : ''}`,
    verdict.reason,
    ...verdict.violations.map((v) => `- ${v}`),
  ]
    .filter(Boolean)
    .join('\n');
  return {
    type,
    expected,
    actual: JSON.stringify(verdict),
    passed,
    message: passed ? undefined : `trajectory-judge: ${detail}`,
  };
}
