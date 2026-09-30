import { describe, it, expect } from 'vitest';
import { formatRunSummary } from '../../src/reporter/terminal.js';
import type { RunResult } from '../../src/types.js';

function makeRun(overrides?: Partial<RunResult>): RunResult {
  return {
    runId: 'run-001',
    evalSpec: 'test.eval.yaml',
    agent: 'test-wizard',
    timestamp: new Date(),
    git: null,
    totalTokens: { input: 1000, output: 500 },
    totalCost: 0.05,
    totalDuration: 5000,
    status: 'pass',
    testCases: [
      {
        id: '1', caseId: 'tc001', status: 'pass', output: 'ok',
        duration: 5000, tokens: { input: 1000, output: 500 }, cost: 0.05,
        assertions: [{ type: 'contains', expected: 'ok', actual: 'ok', passed: true }],
        trace: [],
      },
    ],
    ...overrides,
  };
}

describe('formatRunSummary', () => {
  it('formats a passing run', () => {
    const output = formatRunSummary(makeRun());
    expect(output).toContain('1/1 passed');
    expect(output).toContain('tc001');
    expect(output).toContain('run-001');
  });

  it('includes runner backend in the header when set', () => {
    const output = formatRunSummary(makeRun({ runner: 'copilot' }));
    expect(output).toContain('[copilot]');
  });

  it('shows failure details', () => {
    const run = makeRun({
      status: 'fail',
      testCases: [{
        id: '1', caseId: 'tc001', status: 'fail', output: 'nope',
        duration: 3000, tokens: { input: 500, output: 250 }, cost: 0.025,
        assertions: [{
          type: 'contains', expected: 'yes', actual: undefined,
          passed: false, message: 'Output does not contain "yes"',
        }],
        trace: [],
      }],
    });
    const output = formatRunSummary(run);
    expect(output).toContain('0/1 passed');
    expect(output).toContain('FAIL');
    expect(output).toContain('does not contain');
  });

  it('shows error output when a case status is error', () => {
    const run = makeRun({
      status: 'error',
      testCases: [{
        id: '1', caseId: 'tc001', status: 'error',
        output: 'spawn opencode ENOENT',
        duration: 0, tokens: { input: 0, output: 0 }, cost: 0,
        assertions: [],
        trace: [],
      }],
    });
    const output = formatRunSummary(run);
    expect(output).toContain('ERROR');
    expect(output).toContain('spawn opencode ENOENT');
  });

  it('prints a per-agent model cost breakdown when a case used multiple models', () => {
    const run = makeRun({
      testCases: [{
        id: '1', caseId: 'tc-orch', status: 'pass', output: 'ok',
        duration: 4000, tokens: { input: 1300, output: 130 }, cost: 0.17,
        assertions: [],
        trace: [
          {
            timestamp: 0, type: 'model_call', name: 'opencode/gpt-5.5',
            model: 'opencode/gpt-5.5', agent: 'test-wizard', duration: 1,
            tokens: { input: 1000, output: 80 }, cost: 0.16,
          },
          {
            timestamp: 1, type: 'model_call', name: 'opencode/haiku',
            model: 'opencode/haiku', agent: 'explorer', duration: 1,
            tokens: { input: 300, output: 50 }, cost: 0.01,
          },
        ],
      }],
    });
    const output = formatRunSummary(run);
    expect(output).toContain('test-wizard');
    expect(output).toContain('opencode/gpt-5.5');
    expect(output).toContain('explorer');
    expect(output).toContain('opencode/haiku');
  });

  it('shows delta vs previous run', () => {
    const current = makeRun({ totalTokens: { input: 1500, output: 700 } });
    const previous = makeRun({ totalTokens: { input: 1000, output: 500 } });
    const output = formatRunSummary(current, previous);
    expect(output).toContain('Δ vs last');
  });
});
