import { describe, it, expect } from 'vitest';
import { assertInvocation } from '../../src/assertions/invocation.js';
import type { TraceEntry } from '../../src/types.js';

describe('assertInvocation - infrastructure error handling', () => {
  it('fails when subagents missing without infrastructure error', () => {
    const trace: TraceEntry[] = [];
    const result = assertInvocation(
      trace,
      { expect_subagents: ['test-wizard-qualify', 'test-wizard-deep-analyzer'] },
      'Normal output without errors',
    );

    expect(result.passed).toBe(false);
    expect(result.message).toContain('Missing subagents');
  });

  it('passes when subagents missing but quota exceeded', () => {
    const trace: TraceEntry[] = [];
    const output = `
      Subagent dispatch failed: quota.
      You have exceeded your monthly quota.
      Cannot proceed.
    `;
    
    const result = assertInvocation(
      trace,
      { expect_subagents: ['test-wizard-qualify', 'test-wizard-deep-analyzer'] },
      output,
    );

    expect(result.passed).toBe(true);
    expect(result.message).toBeUndefined();
  });

  it('passes when subagents missing but infrastructure blocked', () => {
    const trace: TraceEntry[] = [];
    const output = `
      **HUMAN CHECKPOINT — infrastructure blocked**
      Subagent dispatch failing due to infrastructure issues.
    `;
    
    const result = assertInvocation(
      trace,
      { expect_subagents: ['test-wizard-qualify'] },
      output,
    );

    expect(result.passed).toBe(true);
  });

  it('still checks forbidden subagents even with infrastructure error', () => {
    const trace: TraceEntry[] = [
      {
        timestamp: 0,
        type: 'subagent',
        name: 'forbidden-agent',
        duration: 0,
      },
    ];
    const output = 'You have exceeded your monthly quota.';
    
    const result = assertInvocation(
      trace,
      { forbid_subagents: ['forbidden-agent'] },
      output,
    );

    expect(result.passed).toBe(false);
    expect(result.message).toContain('Forbidden subagents');
  });
});
