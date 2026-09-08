import { describe, it, expect } from 'vitest';
import {
  suiteNameFromSpec,
  declaredTargetName,
  declaredTarget,
  formatDeclaredTarget,
  specLabel,
  stripEvalSuffix,
} from '../../src/eval/suite.js';
import type { EvalSpec } from '../../src/types.js';

const cases = [{ id: 'c1', prompt: 'p', assert: [{ type: 'contains' as const, value: 'x' }] }];

function spec(partial: Partial<EvalSpec>): EvalSpec {
  return { test_cases: cases, ...partial };
}

describe('suite identity', () => {
  it('strips eval yaml suffixes', () => {
    expect(stripEvalSuffix('twu-caveman.eval.yaml')).toBe('twu-caveman');
    expect(stripEvalSuffix('foo.eval.yml')).toBe('foo');
    expect(stripEvalSuffix('already-stem')).toBe('already-stem');
  });

  it('uses the YAML filename stem as the suite, not the agent', () => {
    const s = spec({
      agent: 'test-wizard',
      sourceFile: 'test-wizard-unit.eval.yaml',
    });
    expect(suiteNameFromSpec(s)).toBe('test-wizard-unit');
    expect(specLabel(s)).toBe('test-wizard-unit');
    expect(declaredTargetName(s)).toBe('test-wizard');
  });

  it('falls back to skill/command when there is no sourceFile', () => {
    expect(suiteNameFromSpec(spec({ skill: 'gauge-code-guard', mode: 'skill' }))).toBe(
      'gauge-code-guard',
    );
    expect(declaredTargetName(spec({ skill: 'gauge-code-guard', mode: 'skill' }))).toBe(
      'gauge-code-guard',
    );
    expect(declaredTargetName(spec({ command: 'greet', mode: 'command' }))).toBe('greet');
  });

  it('does not report unknown for skill-only specs', () => {
    expect(declaredTargetName(spec({ skill: 'gauge-code-guard', mode: 'skill' }))).not.toBe(
      'unknown',
    );
  });

  it('formats declared targets for dashboard chips', () => {
    expect(formatDeclaredTarget({ agent: 'test-wizard', mode: 'standalone' })).toBe(
      'agent:test-wizard',
    );
    expect(formatDeclaredTarget({ skill: 'gauge-code-guard', mode: 'skill' })).toBe(
      'skill:gauge-code-guard',
    );
    expect(
      formatDeclaredTarget({
        agent: 'qualify',
        parent: 'test-wizard',
        mode: 'subagent',
      }),
    ).toBe('agent:qualify via test-wizard');
    expect(formatDeclaredTarget({ command: 'write-eval', mode: 'command' })).toBe(
      'command:write-eval',
    );
    expect(declaredTarget(spec({ command: 'greet', mode: 'command' })).kind).toBe('command');
  });
});
