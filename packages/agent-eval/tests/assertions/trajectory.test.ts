import { describe, it, expect } from 'vitest';
import { assertTrajectory } from '../../src/assertions/trajectory.js';
import type { TraceEntry } from '../../src/types.js';

function entry(name: string): TraceEntry {
  return {
    timestamp: Date.now(),
    type: 'tool_call',
    name,
    duration: 100,
  };
}

describe('assertTrajectory', () => {
  it('passes when trace contains the exact subsequence', () => {
    const trace = [entry('read'), entry('grep'), entry('edit')];
    const result = assertTrajectory(trace, ['read', 'grep', 'edit']);
    expect(result.passed).toBe(true);
    expect(result.type).toBe('trajectory');
  });

  it('passes with interleaved entries', () => {
    const trace = [entry('read'), entry('log'), entry('grep'), entry('log'), entry('edit')];
    const result = assertTrajectory(trace, ['read', 'grep', 'edit']);
    expect(result.passed).toBe(true);
  });

  it('fails when a tool is missing from trace', () => {
    const trace = [entry('read'), entry('edit')];
    const result = assertTrajectory(trace, ['read', 'grep', 'edit']);
    expect(result.passed).toBe(false);
    expect(result.message).toContain('matched 1/3');
  });

  it('fails when order is wrong', () => {
    const trace = [entry('edit'), entry('grep'), entry('read')];
    const result = assertTrajectory(trace, ['read', 'grep', 'edit']);
    expect(result.passed).toBe(false);
  });

  it('passes with empty expected tools', () => {
    const trace = [entry('read')];
    const result = assertTrajectory(trace, []);
    expect(result.passed).toBe(true);
  });

  it('fails with empty trace and non-empty expected', () => {
    const result = assertTrajectory([], ['read']);
    expect(result.passed).toBe(false);
  });
});
