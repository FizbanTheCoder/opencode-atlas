import { describe, it, expect, afterEach } from 'vitest';
import { generateJunit } from '../../src/reporter/junit.js';
import { readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { RunResult } from '../../src/types.js';

describe('generateJunit', () => {
  const outPath = join(tmpdir(), `agent-eval-junit-${Date.now()}.xml`);

  afterEach(() => {
    try { unlinkSync(outPath); } catch { /* ignore */ }
  });

  it('generates valid JUnit XML with pass and fail', () => {
    const run: RunResult = {
      runId: 'run-001', evalSpec: 'test.eval.yaml', agent: 'test-wizard',
      timestamp: new Date(), git: null,
      totalTokens: { input: 1000, output: 500 }, totalCost: 0.05,
      totalDuration: 5000, status: 'fail',
      testCases: [
        {
          id: '1', caseId: 'tc001', status: 'pass', output: 'ok',
          duration: 2000, tokens: { input: 500, output: 250 }, cost: 0.025,
          assertions: [{ type: 'contains', expected: 'ok', actual: 'ok', passed: true }],
          trace: [],
        },
        {
          id: '2', caseId: 'tc002', status: 'fail', output: 'nope',
          duration: 3000, tokens: { input: 500, output: 250 }, cost: 0.025,
          assertions: [{
            type: 'contains', expected: 'yes', actual: undefined,
            passed: false, message: 'Output does not contain "yes"',
          }],
          trace: [],
        },
      ],
    };

    generateJunit([run], outPath);
    const xml = readFileSync(outPath, 'utf-8');
    expect(xml).toContain('<?xml');
    expect(xml).toContain('tc001');
    expect(xml).toContain('tc002');
    expect(xml).toContain('failure');
    expect(xml).toContain('test-wizard');
  });

  it('emits <error> for runner error/timeout cases with no assertions', () => {
    const run: RunResult = {
      runId: 'run-err', evalSpec: 'test.eval.yaml', agent: 'test-wizard',
      timestamp: new Date(), git: null,
      totalTokens: { input: 0, output: 0 }, totalCost: 0,
      totalDuration: 1000, status: 'error',
      testCases: [
        {
          id: '1', caseId: 'tc001', status: 'error', output: 'opencode crashed',
          duration: 500, tokens: { input: 0, output: 0 }, cost: 0,
          assertions: [],
          trace: [],
        },
        {
          id: '2', caseId: 'tc002', status: 'timeout', output: 'timed out after 300ms',
          duration: 300, tokens: { input: 0, output: 0 }, cost: 0,
          assertions: [],
          trace: [],
        },
      ],
    };

    generateJunit([run], outPath);
    const xml = readFileSync(outPath, 'utf-8');
    expect(xml).toContain('<error');
    expect(xml).not.toMatch(/<testcase name="tc001"[^/]*\/>/);
    expect(xml).toContain('failures="2"');
    expect(xml).toContain('tc001');
    expect(xml).toContain('tc002');
  });

  it('disambiguates repeated case ids in testcase names', () => {
    const run: RunResult = {
      runId: 'run-rep', evalSpec: 'test.eval.yaml', agent: 'test-wizard',
      timestamp: new Date(), git: null,
      totalTokens: { input: 0, output: 0 }, totalCost: 0,
      totalDuration: 20, status: 'pass',
      testCases: [
        {
          id: '1', caseId: 'tc001', status: 'pass', output: 'ok',
          duration: 10, tokens: { input: 0, output: 0 }, cost: 0,
          assertions: [{ type: 'contains', expected: 'ok', actual: 'ok', passed: true }],
          trace: [],
        },
        {
          id: '2', caseId: 'tc001', status: 'pass', output: 'ok',
          duration: 10, tokens: { input: 0, output: 0 }, cost: 0,
          assertions: [{ type: 'contains', expected: 'ok', actual: 'ok', passed: true }],
          trace: [],
        },
      ],
    };

    generateJunit([run], outPath);
    const xml = readFileSync(outPath, 'utf-8');
    expect(xml).toContain('tc001[1/2]');
    expect(xml).toContain('tc001[2/2]');
  });
});
