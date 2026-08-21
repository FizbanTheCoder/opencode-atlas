import { describe, it, expect } from 'vitest';
import {
  buildCheckpointContinuation,
  classifyCheckpoint,
  isOrchestratorIncomplete,
  isOrchestratorTerminal,
} from '../../src/runner/orchestrator-continue.js';

describe('orchestrator-continue', () => {
  const midState = [
    'STATE  cycle: 1/3 | scenario: not created',
    '',
    'STATE  cycle: 1/3 | C gaps: 2 | scenario: not created',
  ].join('\n');

  it('treats create-cart smoke STATE as incomplete (not terminal)', () => {
    expect(isOrchestratorIncomplete(midState)).toBe(true);
    expect(isOrchestratorTerminal(midState)).toBe(false);
    expect(classifyCheckpoint(midState)).toBe('c-gaps');
  });

  it('treats duplicate stop as terminal', () => {
    const out = 'Duplicate scenario. Stop.\nExact title match in gauge/specs/mobile_order_flow.spec';
    expect(isOrchestratorTerminal(out)).toBe(true);
    expect(isOrchestratorIncomplete(out)).toBe(false);
  });

  it('classifies syntax gate pauses', () => {
    const out = 'Syntax gate failed. missing `tags:` line.\nAccept proposition or give fixed version.';
    expect(classifyCheckpoint(out)).toBe('syntax');
    expect(buildCheckpointContinuation(out)).toMatch(/Accept the validator proposition/i);
  });

  it('builds a C-gap continuation that pushes builder + post-build analyzer', () => {
    const msg = buildCheckpointContinuation(midState);
    expect(msg).toMatch(/test-wizard-builder/);
    expect(msg).toMatch(/post-build/);
    expect(msg).toMatch(/Do not wait for a human/);
  });
});
