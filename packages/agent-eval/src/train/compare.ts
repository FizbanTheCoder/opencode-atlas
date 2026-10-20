import type { TaskScore } from './loop.js';

/**
 * Paired comparison of two documents on the SAME tasks (the held-out check of a trained document). Pure and deterministic:
 * the bootstrap uses a seeded generator, so the same scores always give the same interval.
 *
 * A task counts as passed only when every repeat passed (see `aggregateRepeats`). Tasks whose run could not complete on either side
 * are left out of the comparison and listed, never counted as a loss or a gain.
 */

export interface TaskDelta {
  id: string;
  a: TaskScore;
  b: TaskScore;
  /** b.score - a.score */
  delta: number;
  change: 'fixed' | 'broken' | 'same-pass' | 'same-fail';
}

export interface Comparison {
  /** Tasks compared (scored on both sides). */
  n: number;
  excluded: string[];
  aMean: number;
  bMean: number;
  delta: number;
  /** 95% bootstrap interval of the mean paired score difference. */
  ci: [number, number];
  /** Tasks the second document fixed (A failed, B passed) / broke (A passed, B failed). */
  fixed: number;
  broken: number;
  /** Exact two-sided McNemar (binomial) p-value over the fixed/broken tasks; 1 when nothing changed. */
  pValue: number;
  rows: TaskDelta[];
  verdict: 'better' | 'worse' | 'no-clear-difference';
  /** One honest sentence that says what the numbers do and do not show. */
  reading: string;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** P(X = k) for X ~ Binomial(n, 0.5), by logs so a large n does not overflow. */
function binomHalf(n: number, k: number): number {
  let logC = 0;
  for (let i = 1; i <= k; i++) logC += Math.log(n - k + i) - Math.log(i);
  return Math.exp(logC - n * Math.LN2);
}

export function mcnemarExact(fixed: number, broken: number): number {
  const n = fixed + broken;
  if (n === 0) return 1;
  const k = Math.min(fixed, broken);
  let p = 0;
  for (let i = 0; i <= k; i++) p += binomHalf(n, i);
  return Math.min(1, 2 * p);
}

export function compareScores(a: readonly TaskScore[], b: readonly TaskScore[], options: { seed?: number; resamples?: number } = {}): Comparison {
  const byB = new Map(b.map((s) => [s.id, s]));
  const rows: TaskDelta[] = [];
  const excluded: string[] = [];
  for (const x of a) {
    const y = byB.get(x.id);
    if (!y || x.errored || y.errored) {
      excluded.push(x.id);
      continue;
    }
    rows.push({ id: x.id, a: x, b: y, delta: y.score - x.score, change: x.passed && y.passed ? 'same-pass' : !x.passed && !y.passed ? 'same-fail' : y.passed ? 'fixed' : 'broken' });
  }
  const n = rows.length;
  const mean = (f: (r: TaskDelta) => number): number => (n === 0 ? 0 : rows.reduce((s, r) => s + f(r), 0) / n);
  const aMean = mean((r) => r.a.score);
  const bMean = mean((r) => r.b.score);
  const fixed = rows.filter((r) => r.change === 'fixed').length;
  const broken = rows.filter((r) => r.change === 'broken').length;
  const rand = mulberry32(options.seed ?? 20261020);
  const resamples = options.resamples ?? 2000;
  const means: number[] = [];
  if (n > 0) {
    for (let i = 0; i < resamples; i++) {
      let s = 0;
      for (let j = 0; j < n; j++) s += rows[Math.floor(rand() * n)]!.delta;
      means.push(s / n);
    }
    means.sort((x, y) => x - y);
  }
  const ci: [number, number] = n === 0 ? [0, 0] : [means[Math.floor(0.025 * resamples)]!, means[Math.min(resamples - 1, Math.floor(0.975 * resamples))]!];
  const pValue = mcnemarExact(fixed, broken);
  const delta = bMean - aMean;
  const verdict: Comparison['verdict'] = n > 0 && ci[0] > 0 ? 'better' : n > 0 && ci[1] < 0 ? 'worse' : 'no-clear-difference';
  const pts = (x: number): string => `${(x * 100).toFixed(1)} points`;
  const reading =
    n === 0
      ? 'Nothing could be compared: every run errored.'
      : verdict === 'no-clear-difference'
        ? `The second document scored ${delta >= 0 ? '+' : '−'}${pts(Math.abs(delta))} on ${n} tasks, but the 95% interval (${pts(ci[0])} to ${pts(ci[1])}) includes zero: this is not distinguishable from noise.`
        : `The second document is ${verdict} by ${pts(Math.abs(delta))} on ${n} tasks (95% interval ${pts(ci[0])} to ${pts(ci[1])}; McNemar p = ${pValue.toFixed(3)} over ${fixed + broken} changed tasks).`;
  return { n, excluded, aMean, bMean, delta, ci, fixed, broken, pValue, rows, verdict, reading };
}

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;

/** The comparison as a markdown report: the verdict first, then every task so the numbers can be checked against the cases. */
export function renderComparison(c: Comparison, meta: { target: string; model: string; judge: string; repeats: number; originalPath: string; trainedPath: string }): string {
  const lines = [
    `# Held-out comparison — ${meta.target}`,
    '',
    `- Model: ${meta.model}`,
    `- Judge: ${meta.judge}`,
    `- Tasks: ${c.n} (each run ${meta.repeats}×; a task passes only if every run passed)`,
    `- Original: ${meta.originalPath}`,
    `- Trained: ${meta.trainedPath}`,
    '',
    '## Verdict',
    '',
    `**${c.verdict === 'better' ? 'Trained is better' : c.verdict === 'worse' ? 'Trained is worse' : 'No clear difference'}.** ${c.reading}`,
    '',
    '| | original | trained |',
    '|---|---|---|',
    `| mean score | ${pct(c.aMean)} | ${pct(c.bMean)} |`,
    `| tasks fixed / broken | | ${c.fixed} / ${c.broken} |`,
    `| 95% interval of the difference | | ${(c.ci[0] * 100).toFixed(1)} to ${(c.ci[1] * 100).toFixed(1)} points |`,
    `| McNemar exact p | | ${c.pValue.toFixed(3)} |`,
    '',
  ];
  if (c.excluded.length) lines.push(`Not compared (a run could not complete): ${c.excluded.join(', ')}`, '');
  lines.push('## Tasks', '', '| task | original | trained | change |', '|---|---|---|---|');
  for (const r of c.rows) lines.push(`| ${r.id} | ${pct(r.a.score)} | ${pct(r.b.score)} | ${r.change} |`);
  const why = c.rows.filter((r) => r.change === 'broken' || r.change === 'fixed').flatMap((r) => [`- **${r.id}** (${r.change}): ${(r.change === 'broken' ? r.b : r.a).failures.map((f) => f.replace(/\s+/g, ' ').slice(0, 220)).join('; ') || 'a check failed'}`]);
  if (why.length) lines.push('', '## What changed', '', ...why);
  return lines.join('\n') + '\n';
}
