import type { EvalSpec, TestCaseDef } from '../types.js';
import type { IsolationMode } from '../runner/isolation.js';

/** One scheduled agent invocation (spec × test case × repeat). */
export interface ExecKey {
  specIndex: number;
  tcIndex: number;
  repeatIndex: number;
}

function asPositiveInt(raw: unknown, fallback: number): number {
  const n = typeof raw === 'string' ? parseInt(raw, 10) : Number(raw);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.floor(n);
}

/**
 * How many times a test case should run. CLI `--repeats` wins, then the
 * test-case field, then the spec field, then 1. Invalid values fall back to 1
 * so a typo cannot schedule zero executions.
 */
export function repeatCountFor(
  spec: EvalSpec,
  tc: TestCaseDef,
  cliRepeats?: string | number,
): number {
  if (cliRepeats !== undefined && cliRepeats !== '') {
    return asPositiveInt(cliRepeats, 1);
  }
  return asPositiveInt(tc.repeats ?? spec.repeats ?? 1, 1);
}

/** Pass rate required for a repeated case (0–1). CLI `--threshold` is a percent. */
export function passThresholdFor(
  spec: EvalSpec,
  tc: TestCaseDef,
  cliThresholdPct?: string | number,
): number {
  if (cliThresholdPct !== undefined && cliThresholdPct !== '') {
    return asPositiveInt(cliThresholdPct, 100) / 100;
  }
  const raw = tc.pass_threshold ?? spec.pass_threshold ?? 1.0;
  return Number.isFinite(raw) ? raw : 1.0;
}

/** Flatten specs into spec-major, test-case-major, repeat-minor executions. */
export function expandExecutions(
  specs: EvalSpec[],
  cliRepeats?: string | number,
): ExecKey[] {
  const executions: ExecKey[] = [];
  specs.forEach((spec, specIndex) => {
    spec.test_cases.forEach((tc, tcIndex) => {
      const rc = repeatCountFor(spec, tc, cliRepeats);
      for (let r = 0; r < rc; r++) {
        executions.push({ specIndex, tcIndex, repeatIndex: r });
      }
    });
  });
  return executions;
}

/**
 * Isolation for the run. CLI flag wins, then the strongest mode requested by
 * any loaded spec (copy > worktree > none), then config, then `none`.
 */
export function resolveIsolation(
  cliIsolation: string | undefined,
  specs: EvalSpec[],
  configIsolation?: IsolationMode,
): IsolationMode {
  if (cliIsolation) return cliIsolation as IsolationMode;
  const specModes = specs.map((s) => s.runner?.isolation);
  if (specModes.includes('copy')) return 'copy';
  if (specModes.includes('worktree')) return 'worktree';
  if (specModes.includes('none')) return 'none';
  return configIsolation ?? 'none';
}

/**
 * Concurrency for the flat execution pool. CLI `--parallel` wins, then the
 * max `runner.parallel` on loaded specs, then config, then 1.
 */
export function resolveParallel(
  cliParallel: string | undefined,
  specs: EvalSpec[],
  configParallel?: number,
): number {
  if (cliParallel !== undefined && cliParallel !== '') {
    return asPositiveInt(cliParallel, 1);
  }
  const specMax = Math.max(0, ...specs.map((s) => s.runner?.parallel ?? 0));
  return asPositiveInt(specMax || configParallel || 1, 1);
}
