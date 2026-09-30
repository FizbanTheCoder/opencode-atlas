import { describe, it, expect } from 'vitest';
import { mapWithConcurrency } from '../../src/cli/parallel.js';

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('mapWithConcurrency', () => {
  it('returns results in input order', async () => {
    const out = await mapWithConcurrency([1, 2, 3, 4], 2, async (n) => {
      await delay(n % 2 === 0 ? 5 : 15); // uneven timing
      return n * 10;
    });
    expect(out).toEqual([10, 20, 30, 40]);
  });

  it('never exceeds the concurrency limit', async () => {
    let active = 0;
    let maxActive = 0;
    await mapWithConcurrency(Array.from({ length: 8 }, (_, i) => i), 3, async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await delay(10);
      active--;
      return null;
    });
    expect(maxActive).toBeLessThanOrEqual(3);
    expect(maxActive).toBeGreaterThan(1); // actually ran concurrently
  });

  it('runs sequentially with limit 1 (maxActive === 1)', async () => {
    let active = 0;
    let maxActive = 0;
    const order: number[] = [];
    await mapWithConcurrency([0, 1, 2], 1, async (i) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await delay(5);
      order.push(i);
      active--;
      return i;
    });
    expect(maxActive).toBe(1);
    expect(order).toEqual([0, 1, 2]);
  });

  it('runs every item exactly once', async () => {
    const seen = new Set<number>();
    const items = Array.from({ length: 20 }, (_, i) => i);
    const out = await mapWithConcurrency(items, 5, async (i) => {
      seen.add(i);
      return i;
    });
    expect(seen.size).toBe(20);
    expect(out).toEqual(items);
  });

  it('handles an empty list', async () => {
    expect(await mapWithConcurrency([], 4, async () => 1)).toEqual([]);
  });

  it('stops scheduling new items when the abort signal fires', async () => {
    const ac = new AbortController();
    const started: number[] = [];
    const pending = mapWithConcurrency(
      [0, 1, 2, 3, 4],
      1,
      async (i) => {
        started.push(i);
        if (i === 1) ac.abort();
        await delay(10);
        return i;
      },
      ac.signal,
    );
    await expect(pending).rejects.toThrow(/cancelled/i);
    expect(started).toEqual([0, 1]);
  });
});
