import { describe, it, expect } from 'vitest';
import { formatCaseLabel, jobStatusColor } from '../../src/dashboard/lib/job-types.js';

describe('formatCaseLabel', () => {
  it('shows spec / case and omits repeat 0', () => {
    expect(formatCaseLabel({ spec: 'calculator', caseId: 'tc001_add', repeat: 0 }))
      .toBe('calculator / tc001_add');
  });

  it('appends a 1-based repeat number when repeating', () => {
    expect(formatCaseLabel({ spec: 'greeter', caseId: 'tc001', repeat: 2 }))
      .toBe('greeter / tc001 #3');
  });
});

describe('jobStatusColor', () => {
  it('uses distinct colors for running, success, failure, and cancel', () => {
    expect(jobStatusColor('running')).toBe('#f59e0b');
    expect(jobStatusColor('done')).toBe('#22c55e');
    expect(jobStatusColor('error')).toBe('#ef4444');
    expect(jobStatusColor('cancelled')).toBe('#94a3b8');
  });
});
