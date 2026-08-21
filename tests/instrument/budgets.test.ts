import { describe, it, expect } from 'vitest';
import { checkBudgets, resolveTokenBudget } from '../../src/instrument/budgets.js';

describe('resolveTokenBudget', () => {
  it('prefers the CLI flag, then spec metric, then ci cap', () => {
    expect(resolveTokenBudget('500', 1000, 2000)).toBe(500);
    expect(resolveTokenBudget(undefined, 1000, 2000)).toBe(1000);
    expect(resolveTokenBudget(undefined, undefined, 2000)).toBe(2000);
    expect(resolveTokenBudget(undefined, undefined, undefined)).toBeUndefined();
  });

  it('ignores a non-positive / invalid CLI value', () => {
    expect(resolveTokenBudget('0', 1000)).toBe(1000);
    expect(resolveTokenBudget('abc', 1000)).toBe(1000);
  });
});

describe('checkBudgets', () => {
  it('returns no failures within budget', () => {
    expect(checkBudgets(500, 1000, { tokens: 1000, timeSec: 5 })).toEqual([]);
  });

  it('returns no failures when no budgets are set', () => {
    expect(checkBudgets(999999, 999999, {})).toEqual([]);
  });

  it('fails when the token budget is exceeded', () => {
    const r = checkBudgets(1500, 1000, { tokens: 1000 });
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ type: 'budget', passed: false });
    expect(r[0]!.message).toContain('Token budget exceeded: 1500 > 1000');
  });

  it('fails when the time budget is exceeded (ms -> seconds)', () => {
    const r = checkBudgets(10, 6000, { timeSec: 5 });
    expect(r).toHaveLength(1);
    expect(r[0]!.message).toContain('Time budget exceeded: 6.0s > 5s');
  });

  it('reports both token and time overages', () => {
    const r = checkBudgets(2000, 8000, { tokens: 1000, timeSec: 5 });
    expect(r).toHaveLength(2);
    expect(r.every((a) => a.type === 'budget' && !a.passed)).toBe(true);
  });

  it('is inclusive at the boundary (equal is within budget)', () => {
    expect(checkBudgets(1000, 5000, { tokens: 1000, timeSec: 5 })).toEqual([]);
  });
});
