import { describe, it, expect } from 'vitest';
import { computeRunStatus, countCasesPassed, patchMetaCasesPassed } from '../../src/dashboard/lib/review-meta.js';

describe('computeRunStatus', () => {
  it('treats timeout like error so infra failures stay visible', () => {
    expect(computeRunStatus(['pass', 'timeout'])).toBe('error');
    expect(computeRunStatus(['pass', 'error'])).toBe('error');
    expect(computeRunStatus(['pass', 'fail'])).toBe('fail');
    expect(computeRunStatus(['pass', 'pass'])).toBe('pass');
  });
});

describe('countCasesPassed', () => {
  it('groups repeats by case_id and honors passThreshold', () => {
    const rows = [
      { case_id: 'a', status: 'pass', manual_status: null },
      { case_id: 'a', status: 'fail', manual_status: null },
      { case_id: 'b', status: 'fail', manual_status: 'pass' },
    ];
    expect(countCasesPassed(rows, { passThreshold: 0.5 })).toBe(2);
    expect(countCasesPassed(rows, { passThreshold: 1 })).toBe(1);
  });
});

describe('patchMetaCasesPassed', () => {
  it('rewrites casesPassed so dashboard COALESCE no longer hides overrides', () => {
    const patched = JSON.parse(
      patchMetaCasesPassed(
        JSON.stringify({ passThreshold: 1, casesPassed: 0, caseCount: 1 }),
        [{ case_id: 'a', status: 'fail', manual_status: 'pass' }],
      ),
    ) as { casesPassed: number; caseCount: number };
    expect(patched.casesPassed).toBe(1);
    expect(patched.caseCount).toBe(1);
  });
});
