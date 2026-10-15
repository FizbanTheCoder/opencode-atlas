import type { RunResult, TestCaseResult } from '../types.js';

/**
 * Verdict of a verification run (`agent-eval verify`): did the evals pass, and did anything that used to pass stop passing?
 * Pure functions over stored runs, so the same logic serves the CLI, the tests and the JSON an agent reads.
 */

export type CaseChange = 'regression' | 'fixed' | 'new' | 'still-failing' | 'pass';
export type Verdict = 'pass' | 'regression' | 'fail' | 'error';

export interface FailedAssertion {
  type: string;
  expected?: string;
  actual?: string;
  message?: string;
}

export interface CaseVerdict {
  caseId: string;
  status: TestCaseResult['status'];
  baselineStatus?: TestCaseResult['status'];
  change: CaseChange;
  failedAssertions: FailedAssertion[];
  /** Start of the agent's output for a case that did not pass (what it actually did). */
  outputPreview?: string;
  tokens: number;
  durationMs: number;
}

export interface SuiteVerdict {
  suite: string;
  runId: string;
  runStatus: RunResult['status'];
  baselineRunId?: string;
  baselineStatus?: RunResult['status'];
  cases: CaseVerdict[];
  regressions: string[];
  fixed: string[];
  newCases: string[];
  stillFailing: string[];
  /** In the baseline but not in this run (only when the whole suite was run). */
  missing: string[];
  tokens: { current: number; baseline?: number; deltaPct?: number };
  durationMs: { current: number; baseline?: number; deltaPct?: number };
  /** Short notes worth a look that do not change the verdict (a big jump in tokens or time). */
  flags: string[];
}

export interface CompareOptions {
  /** Tokens up by more than this many percent are flagged (default 25). */
  tokenPct?: number;
  /** Duration up by more than this many percent is flagged (default 50). */
  durationPct?: number;
  /** The whole suite was run (no --case / --tag filter): cases missing from this run are reported. */
  fullSuite?: boolean;
}

const effective = (c: TestCaseResult): TestCaseResult['status'] => (c.manualStatus ? (c.manualStatus === 'pass' ? 'pass' : 'fail') : c.status);
const tokensOf = (t: { input: number; output: number }): number => t.input + t.output;
const cut = (s: string | undefined, n: number): string | undefined => (s === undefined ? undefined : s.length > n ? `${s.slice(0, n)}…` : s);
const pct = (cur: number, base: number): number | undefined => (base > 0 ? Math.round(((cur - base) / base) * 100) : undefined);

export function compareRuns(current: RunResult, baseline: RunResult | null, opts: CompareOptions = {}): SuiteVerdict {
  const baseCases = new Map((baseline?.testCases ?? []).map((c) => [c.caseId, c]));
  const cases: CaseVerdict[] = current.testCases.map((c) => {
    const status = effective(c);
    const base = baseCases.get(c.caseId);
    const baseStatus = base ? effective(base) : undefined;
    const change: CaseChange = !base ? 'new' : baseStatus === 'pass' ? (status === 'pass' ? 'pass' : 'regression') : status === 'pass' ? 'fixed' : 'still-failing';
    const failed = status === 'pass' ? [] : c.assertions.filter((a) => !a.passed).slice(0, 5).map((a) => ({
      type: a.type,
      ...(a.expected !== undefined ? { expected: cut(a.expected, 200)! } : {}),
      ...(a.actual !== undefined ? { actual: cut(a.actual, 200)! } : {}),
      ...(a.message ? { message: cut(a.message, 300)! } : {}),
    }));
    return {
      caseId: c.caseId,
      status,
      ...(baseStatus ? { baselineStatus: baseStatus } : {}),
      change,
      failedAssertions: failed,
      ...(status !== 'pass' && c.output ? { outputPreview: cut(c.output.replace(/\s+/g, ' ').trim(), 300)! } : {}),
      tokens: tokensOf(c.tokens),
      durationMs: c.duration,
    };
  });
  const ids = (change: CaseChange): string[] => cases.filter((c) => c.change === change).map((c) => c.caseId);
  const curTok = tokensOf(current.totalTokens);
  const baseTok = baseline ? tokensOf(baseline.totalTokens) : undefined;
  const tokDelta = baseTok !== undefined ? pct(curTok, baseTok) : undefined;
  const durDelta = baseline ? pct(current.totalDuration, baseline.totalDuration) : undefined;
  const flags: string[] = [];
  if (tokDelta !== undefined && tokDelta > (opts.tokenPct ?? 25)) flags.push(`tokens +${tokDelta}% against the baseline run`);
  if (durDelta !== undefined && durDelta > (opts.durationPct ?? 50)) flags.push(`duration +${durDelta}% against the baseline run`);
  const present = new Set(cases.map((c) => c.caseId));
  const missing = opts.fullSuite && baseline ? [...baseCases.keys()].filter((id) => !present.has(id)) : [];
  if (missing.length) flags.push(`${missing.length} case(s) of the baseline are no longer in the suite: ${missing.slice(0, 5).join(', ')}`);
  return {
    suite: current.suite ?? current.evalSpec,
    runId: current.runId,
    runStatus: current.status,
    ...(baseline ? { baselineRunId: baseline.runId, baselineStatus: baseline.status } : {}),
    cases,
    regressions: ids('regression'),
    fixed: ids('fixed'),
    newCases: ids('new'),
    stillFailing: ids('still-failing'),
    missing,
    tokens: { current: curTok, ...(baseTok !== undefined ? { baseline: baseTok } : {}), ...(tokDelta !== undefined ? { deltaPct: tokDelta } : {}) },
    durationMs: { current: current.totalDuration, ...(baseline ? { baseline: baseline.totalDuration } : {}), ...(durDelta !== undefined ? { deltaPct: durDelta } : {}) },
    flags,
  };
}

/**
 * One verdict for the whole verification:
 *  - `regression`: something that passed in the baseline fails now;
 *  - `fail`: nothing regressed but a case fails (a new eval that does not pass yet, or one that was already failing);
 *  - `error`: the evals could not run properly (runner error, timeout, nothing produced);
 *  - `pass`: everything selected passes.
 */
export function overallVerdict(suites: SuiteVerdict[], problems: string[]): Verdict {
  if (suites.some((s) => s.regressions.length > 0)) return 'regression';
  if (suites.some((s) => s.cases.some((c) => c.status === 'fail'))) return 'fail';
  if (problems.length > 0 || suites.length === 0 || suites.some((s) => s.runStatus === 'error' || s.cases.some((c) => c.status === 'error' || c.status === 'timeout'))) return 'error';
  return 'pass';
}

export const EXIT_CODE: Record<Verdict, number> = { pass: 0, fail: 1, regression: 1, error: 2 };
