import { describe, it, expect } from 'vitest';
import { worstStatus } from '../../src/dashboard/components/RunsView.js';

/**
 * A batch is shown as one row, and that row has to carry a single status. The
 * rule is "the worst member wins", which is a judgement call: someone comparing
 * runs will read the row as if every spec in it passed.
 */
describe('worstStatus', () => {
  it('is the worst of the batch, not the first or the best', () => {
    expect(worstStatus(['pass', 'pass', 'pass'])).toBe('pass');
    expect(worstStatus(['pass', 'fail', 'pass'])).toBe('fail');
    expect(worstStatus(['pass', 'fail', 'error'])).toBe('error');
    expect(worstStatus(['error', 'fail'])).toBe('error');
  });

  it('does not depend on member order', () => {
    expect(worstStatus(['fail', 'pass'])).toBe(worstStatus(['pass', 'fail']));
    expect(worstStatus(['error', 'pass', 'fail'])).toBe(worstStatus(['fail', 'error', 'pass']));
  });

  it('treats an unknown status as pass rather than failing the whole batch', () => {
    // A status the dashboard does not know about must not turn every batch red.
    expect(worstStatus(['pass', 'cancelled'])).toBe('pass');
    expect(worstStatus(['cancelled'])).toBe('pass');
  });

  it('defaults an empty batch to pass', () => {
    expect(worstStatus([])).toBe('pass');
  });
});