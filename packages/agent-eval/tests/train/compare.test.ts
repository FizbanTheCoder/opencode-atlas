import { describe, expect, it } from 'vitest';
import { compareScores, mcnemarExact } from '../../src/train/compare.js';
import type { TaskScore } from '../../src/train/loop.js';

const s = (id: string, score: number, extra: Partial<TaskScore> = {}): TaskScore => ({ id, passed: score === 1, score, output: '', failures: [], ...extra });
const set = (scores: number[]): TaskScore[] => scores.map((v, i) => s(`t${i}`, v));

describe('McNemar exact', () => {
  it('matches known values', () => {
    expect(mcnemarExact(0, 0)).toBe(1);
    expect(mcnemarExact(5, 5)).toBe(1);
    expect(mcnemarExact(8, 0)).toBeCloseTo(0.0078125, 6); // 2 × 0.5^8
    expect(mcnemarExact(0, 8)).toBeCloseTo(0.0078125, 6);
    expect(mcnemarExact(7, 3)).toBeCloseTo(0.34375, 5);
  });
});

describe('paired comparison', () => {
  it('a clear, consistent gain is better', () => {
    const a = set(Array(20).fill(0));
    const b = set(Array(20).fill(1));
    const c = compareScores(a, b);
    expect(c.verdict).toBe('better');
    expect(c.delta).toBe(1);
    expect(c.fixed).toBe(20);
    expect(c.pValue).toBeLessThan(0.001);
    expect(c.reading).toMatch(/is better by 100\.0 points/);
  });

  it('a small gain on few tasks is NOT claimed: it says it cannot be told from noise', () => {
    const a = set([1, 1, 0, 1, 0, 1, 1, 0, 1, 1]);
    const b = set([1, 1, 1, 1, 0, 1, 1, 0, 1, 1]); // one task fixed
    const c = compareScores(a, b);
    expect(c.fixed).toBe(1);
    expect(c.broken).toBe(0);
    expect(c.verdict).toBe('no-clear-difference');
    expect(c.reading).toMatch(/not distinguishable from noise/);
    expect(c.pValue).toBe(1);
  });

  it('a consistent loss is worse', () => {
    const c = compareScores(set(Array(15).fill(1)), set(Array(15).fill(0)));
    expect(c.verdict).toBe('worse');
    expect(c.broken).toBe(15);
  });

  it('classifies every task and counts fixed and broken separately', () => {
    const c = compareScores(set([1, 0, 1, 0]), set([1, 1, 0, 0]));
    expect(c.rows.map((r) => r.change)).toEqual(['same-pass', 'fixed', 'broken', 'same-fail']);
    expect([c.fixed, c.broken]).toEqual([1, 1]);
    expect(c.delta).toBe(0);
  });

  it('leaves out tasks that could not run on either side, and lists them', () => {
    const a = [s('x', 1), s('y', 0, { errored: true }), s('z', 0)];
    const b = [s('x', 1), s('y', 1), s('z', 1, { errored: false })];
    const c = compareScores(a, b);
    expect(c.n).toBe(2);
    expect(c.excluded).toEqual(['y']);
    expect(compareScores([s('q', 0, { errored: true })], [s('q', 1)]).reading).toMatch(/every run errored/);
  });

  it('is deterministic for the same scores and seed', () => {
    const a = set([1, 0, 1, 0, 0, 1, 0, 1, 1, 0]);
    const b = set([1, 1, 1, 0, 1, 1, 0, 1, 1, 1]);
    expect(compareScores(a, b)).toEqual(compareScores(a, b));
    expect(compareScores(a, b, { seed: 1 }).ci).not.toEqual(compareScores(a, b, { seed: 2 }).ci);
  });

  it('uses the mean score, so partial credit from repeats counts', () => {
    const c = compareScores([s('a', 0.5, { passed: false })], [s('a', 1)]);
    expect(c.delta).toBe(0.5);
    expect(c.rows[0]!.change).toBe('fixed');
  });
});
