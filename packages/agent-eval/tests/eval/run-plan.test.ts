import { describe, it, expect } from 'vitest';
import {
  assertExecParallel,
  expandExecutions,
  passThresholdFor,
  repeatCountFor,
  resolveIsolation,
  resolveParallel,
} from '../../src/eval/run-plan.js';
import type { EvalSpec, TestCaseDef } from '../../src/types.js';

function tc(partial: Partial<TestCaseDef> & Pick<TestCaseDef, 'id'>): TestCaseDef {
  return {
    prompt: 'p',
    assert: [{ type: 'contains', value: 'x' }],
    ...partial,
  };
}

function spec(partial: Partial<EvalSpec> & { test_cases: TestCaseDef[] }): EvalSpec {
  return { agent: 'a', ...partial };
}

describe('repeatCountFor', () => {
  const s = spec({ repeats: 5, test_cases: [tc({ id: '1' })] });
  const caseOverride = tc({ id: '1', repeats: 3 });

  it('uses spec.repeats when the case has none', () => {
    expect(repeatCountFor(s, tc({ id: '1' }))).toBe(5);
  });

  it('prefers test-case repeats over spec repeats', () => {
    expect(repeatCountFor(s, caseOverride)).toBe(3);
  });

  it('defaults to 1 when neither spec nor case sets repeats', () => {
    expect(repeatCountFor(spec({ test_cases: [tc({ id: '1' })] }), tc({ id: '1' }))).toBe(1);
  });

  it('lets CLI --repeats override spec and case', () => {
    expect(repeatCountFor(s, caseOverride, 10)).toBe(10);
    expect(repeatCountFor(s, caseOverride, '7')).toBe(7);
  });

  it('coerces invalid counts to 1 so a run cannot schedule zero executions', () => {
    expect(repeatCountFor(spec({ repeats: 0, test_cases: [tc({ id: '1' })] }), tc({ id: '1' }))).toBe(1);
    expect(repeatCountFor(s, tc({ id: '1' }), 'nope')).toBe(1);
    expect(repeatCountFor(s, tc({ id: '1' }), -4)).toBe(1);
  });
});

describe('expandExecutions', () => {
  it('emits N keys for spec.repeats so N test_cases rows will be stored', () => {
    const specs = [spec({ repeats: 5, test_cases: [tc({ id: 'dup' })] })];
    const keys = expandExecutions(specs);
    expect(keys).toHaveLength(5);
    expect(keys.map((k) => k.repeatIndex)).toEqual([0, 1, 2, 3, 4]);
    expect(keys.every((k) => k.specIndex === 0 && k.tcIndex === 0)).toBe(true);
  });

  it('expands 10 repeats for a single create-path case', () => {
    const specs = [spec({ repeats: 10, test_cases: [tc({ id: 'create' })] })];
    expect(expandExecutions(specs)).toHaveLength(10);
  });

  it('keeps spec-major, test-case-major, repeat-minor order', () => {
    const specs = [
      spec({ repeats: 2, test_cases: [tc({ id: 'a' }), tc({ id: 'b' })] }),
      spec({ repeats: 1, test_cases: [tc({ id: 'c' })] }),
    ];
    expect(expandExecutions(specs)).toEqual([
      { specIndex: 0, tcIndex: 0, repeatIndex: 0 },
      { specIndex: 0, tcIndex: 0, repeatIndex: 1 },
      { specIndex: 0, tcIndex: 1, repeatIndex: 0 },
      { specIndex: 0, tcIndex: 1, repeatIndex: 1 },
      { specIndex: 1, tcIndex: 0, repeatIndex: 0 },
    ]);
  });

  it('honors CLI override for every case', () => {
    const specs = [spec({ repeats: 1, test_cases: [tc({ id: 'a' }), tc({ id: 'b', repeats: 9 })] })];
    expect(expandExecutions(specs, 3)).toHaveLength(6);
  });
});

describe('passThresholdFor', () => {
  it('uses spec threshold and CLI percent override', () => {
    const s = spec({ pass_threshold: 0.6, test_cases: [tc({ id: '1' })] });
    expect(passThresholdFor(s, tc({ id: '1' }))).toBe(0.6);
    expect(passThresholdFor(s, tc({ id: '1' }), 80)).toBe(0.8);
  });

  it('treats --threshold 0 as 0% (always pass), not a fallback to 100', () => {
    const s = spec({ test_cases: [tc({ id: '1' })] });
    expect(passThresholdFor(s, tc({ id: '1' }), '0')).toBe(0);
    expect(passThresholdFor(s, tc({ id: '1' }), 0)).toBe(0);
  });

  it('throws on invalid --threshold instead of coercing to 100', () => {
    const s = spec({ test_cases: [tc({ id: '1' })] });
    expect(() => passThresholdFor(s, tc({ id: '1' }), 'nope')).toThrow(/Invalid --threshold/);
  });
});

describe('resolveIsolation', () => {
  it('prefers CLI, then copy over worktree, then config', () => {
    const worktree = spec({ runner: { isolation: 'worktree' }, test_cases: [tc({ id: '1' })] });
    const copy = spec({ runner: { isolation: 'copy' }, test_cases: [tc({ id: '1' })] });
    const noneSpec = spec({ runner: { isolation: 'none' }, test_cases: [tc({ id: '1' })] });
    expect(resolveIsolation('none', [copy], 'worktree')).toBe('none');
    expect(resolveIsolation(undefined, [worktree, copy])).toBe('copy');
    expect(resolveIsolation(undefined, [worktree])).toBe('worktree');
    expect(resolveIsolation(undefined, [spec({ test_cases: [tc({ id: '1' })] })], 'copy')).toBe('copy');
    expect(resolveIsolation(undefined, [spec({ test_cases: [tc({ id: '1' })] })])).toBe('none');
    expect(resolveIsolation(undefined, [noneSpec], 'worktree')).toBe('worktree');
  });
});

describe('resolveParallel', () => {
  it('uses max spec runner.parallel when CLI is omitted (dashboard path)', () => {
    const specs = [
      spec({ runner: { parallel: 3 }, test_cases: [tc({ id: '1' })] }),
      spec({ runner: { parallel: 2 }, test_cases: [tc({ id: '2' })] }),
    ];
    expect(resolveParallel(undefined, specs, 1)).toBe(3);
  });

  it('lets CLI --parallel win', () => {
    const specs = [spec({ runner: { parallel: 3 }, test_cases: [tc({ id: '1' })] })];
    expect(resolveParallel('10', specs, 1)).toBe(10);
  });

  it('throws on invalid --parallel instead of coercing to 1', () => {
    const specs = [spec({ test_cases: [tc({ id: '1' })] })];
    expect(() => resolveParallel('nope', specs, 1)).toThrow(/Invalid --parallel/);
  });

  it('falls back to config then 1', () => {
    expect(resolveParallel(undefined, [spec({ test_cases: [tc({ id: '1' })] })], 4)).toBe(4);
    expect(resolveParallel(undefined, [spec({ test_cases: [tc({ id: '1' })] })])).toBe(1);
  });
});

describe('assertExecParallel', () => {
  it('rejects the legacy server runner with concurrency', () => {
    expect(() => assertExecParallel('server', 2)).toThrow(/process\.chdir is global/);
    expect(() => assertExecParallel('cli', 4)).not.toThrow();
    expect(() => assertExecParallel('server', 1)).not.toThrow();
  });
});
