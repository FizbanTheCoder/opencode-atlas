import { createHash } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { loadEvalSpec } from '../eval/spec-loader.js';
import type { EvalSpec } from '../types.js';
import type { Split, TrainTask } from './dataset.js';

/**
 * Dataset from eval specs (1.1): every test case that has assertions becomes a task. The split is deterministic (same files → same
 * split, so a re-run is comparable) and keeps a recorded session whole: cases tagged `session-<id>` (the tag `agent-eval sessions evals`
 * writes) are assigned together, so no session reaches both the optimizer and the gate. A tag `split:train|val|test` pins a case.
 */

export interface SplitOptions {
  /** Share of groups held out for the gate (default 0.3). */
  valRatio?: number;
  /** Share held out for the final measurement (default 0.2). */
  testRatio?: number;
  /** Changes which groups land where without changing the rule. */
  seed?: string;
}

const rank = (key: string, seed: string): string => createHash('sha256').update(`${seed}\0${key}`).digest('hex');

export function sessionOf(tags: readonly string[] | undefined): string | undefined {
  return tags?.find((t) => t.startsWith('session-'))?.slice('session-'.length);
}

const pinned = (tags: readonly string[] | undefined): Split | undefined => {
  const t = tags?.find((x) => /^split:(train|val|test)$/.test(x));
  return t ? (t.slice(6) as Split) : undefined;
};

export interface RawCase {
  id: string;
  prompt: string;
  assert: TrainTask['assert'];
  tags?: string[];
}

/**
 * Pure: assigns splits to cases. Groups (one session = one group, else one case) are ranked by hash and cut by the ratios.
 * With `failing` (ids of cases the ORIGINAL document fails) the cut is made separately among failing and passing groups, so every
 * split keeps a share of tasks that can still improve: a val set made only of tasks that already pass can never accept an edit.
 */
export function splitCases(cases: readonly RawCase[], options: SplitOptions = {}, failing?: ReadonlySet<string>): TrainTask[] {
  const seed = options.seed ?? 'agent-eval-train';
  const valRatio = options.valRatio ?? 0.3;
  const testRatio = options.testRatio ?? 0.2;
  const groups = new Map<string, RawCase[]>();
  const fixed = new Map<string, Split>();
  for (const c of cases) {
    const g = sessionOf(c.tags) ?? c.id;
    groups.set(g, [...(groups.get(g) ?? []), c]);
    const pin = pinned(c.tags);
    if (pin) {
      const earlier = fixed.get(g);
      if (earlier && earlier !== pin) throw new Error(`group ${g} is pinned to both ${earlier} and ${pin}`);
      fixed.set(g, pin);
    }
  }
  const free = [...groups.keys()].filter((g) => !fixed.has(g)).sort((a, b) => rank(a, seed).localeCompare(rank(b, seed)));
  const assigned = new Map(fixed);
  const groupFails = (g: string): boolean => (groups.get(g) ?? []).some((c) => failing?.has(c.id));
  const strata = failing ? [free.filter(groupFails), free.filter((g) => !groupFails(g))] : [free];
  for (const stratum of strata) {
    // at least one group in val and one in test when there is room for it, so a small set still gates and measures
    const nVal = stratum.length >= 3 ? Math.max(1, Math.round(stratum.length * valRatio)) : stratum.length === 2 ? 1 : 0;
    const nTest = stratum.length >= 4 ? Math.max(1, Math.round(stratum.length * testRatio)) : 0;
    stratum.forEach((g, i) => assigned.set(g, i < nVal ? 'val' : i < nVal + nTest ? 'test' : 'train'));
  }
  return cases.map((c) => {
    const g = sessionOf(c.tags) ?? c.id;
    const sid = sessionOf(c.tags);
    return { id: c.id, prompt: c.prompt, assert: c.assert, split: assigned.get(g) ?? 'train', origin: 'real', ...(sid ? { sessionId: sid } : {}) };
  });
}

/** Cases of one or more specs. Ids are made unique across files by prefixing the spec when two files reuse one. */
export function casesFromSpecs(specs: ReadonlyArray<{ name: string; spec: EvalSpec }>): { cases: RawCase[]; skipped: string[] } {
  const cases: RawCase[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  for (const { name, spec } of specs) {
    for (const tc of spec.test_cases) {
      if (!tc.prompt.trim() || tc.assert.length === 0) {
        skipped.push(`${name}:${tc.id}`);
        continue;
      }
      const id = seen.has(tc.id) ? `${name}:${tc.id}` : tc.id;
      seen.add(id);
      cases.push({ id, prompt: tc.prompt, assert: tc.assert, ...(tc.tags ? { tags: tc.tags } : {}) });
    }
  }
  return { cases, skipped };
}

/** A directory stands for all its `*.eval.yaml` files (sorted), so a dataset can grow by adding a file. */
export function expandDatasetPaths(paths: readonly string[]): string[] {
  return paths.flatMap((p) => (statSync(p).isDirectory() ? readdirSync(p).filter((f) => /\.eval\.ya?ml$/i.test(f)).sort().map((f) => join(p, f)) : [p]));
}

/** The cases of the specs, not yet split (the caller may need the baseline before it can split them). */
export function loadRawCases(paths: readonly string[]): { cases: RawCase[]; skipped: string[] } {
  const files = expandDatasetPaths(paths);
  if (files.length === 0) throw new Error(`no *.eval.yaml files found in: ${paths.join(', ')}`);
  const specs = files.map((f) => ({ name: f.replace(/\\/g, '/').split('/').pop()!.replace(/\.eval\.ya?ml$/i, ''), spec: loadEvalSpec(f) }));
  return casesFromSpecs(specs);
}

export function loadDatasetFromSpecs(paths: readonly string[], options: SplitOptions = {}): { tasks: TrainTask[]; skipped: string[] } {
  const { cases, skipped } = loadRawCases(paths);
  return { tasks: splitCases(cases, options), skipped };
}
