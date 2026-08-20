/**
 * Run `fn` over `items` with a bounded number of concurrent executions.
 *
 * Results are returned in input order. Concurrency never exceeds `limit`
 * (clamped to at least 1). With `limit === 1` this is a plain sequential map.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const n = items.length;
  const results = new Array<R>(n);
  const size = Math.max(1, Math.floor(limit || 1));

  let next = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const i = next++;
      if (i >= n) return;
      results[i] = await fn(items[i]!, i);
    }
  }

  const workers = Array.from({ length: Math.min(size, Math.max(n, 1)) }, () => worker());
  await Promise.all(workers);
  return results;
}
