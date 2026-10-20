import { describe, expect, it } from 'vitest';
import { applyEdits, sameFrontmatter, splitDocument, LOCKED_END, LOCKED_START } from '../../src/train/document.js';
import { checkDataset, type TrainTask } from '../../src/train/dataset.js';
import { decideGate } from '../../src/train/gate.js';
import { trainDocument, type Evaluate, type Reflect, type TaskScore } from '../../src/train/loop.js';
import { parseEdits, buildReflectPrompt } from '../../src/train/reflect.js';
import { runConfigFor, safeFailure } from '../../src/train/evaluate.js';

const FM = '---\nname: demo\ndescription: Does a thing\ntools: [read]\n---\n';
const DOC = `${FM}# Demo\n\nBe brief.\n\n## Rules\n- Answer in Polish.\n`;

describe('document edits', () => {
  it('splits the frontmatter and keeps it byte for byte', () => {
    const d = splitDocument(DOC);
    expect(d.frontmatter).toBe(FM);
    const r = applyEdits(DOC, [{ op: 'append', content: '- Cite sources.' }, { op: 'replace', target: 'Be brief.', content: 'Be concise.' }]);
    expect(r.applied).toBe(2);
    expect(sameFrontmatter(r.doc, DOC)).toBe(true);
    expect(r.doc).toContain('Be concise.');
    expect(r.doc.endsWith('- Cite sources.\n')).toBe(true);
  });

  it('cannot edit text that only exists in the frontmatter', () => {
    const r = applyEdits(DOC, [{ op: 'replace', target: 'tools: [read]', content: 'tools: [bash]' }]);
    expect(r.applied).toBe(0);
    expect(r.reports[0]!.status).toBe('skipped_target_not_found');
    expect(r.doc).toBe(DOC);
  });

  it('never touches a locked region and strips forged markers', () => {
    const doc = `${FM}Intro\n${LOCKED_START}\nSECRET RULE\n${LOCKED_END}\nTail\n`;
    const r = applyEdits(doc, [
      { op: 'delete', target: 'SECRET RULE' },
      { op: 'replace', target: 'Intro\n<!--', content: 'x' },
      { op: 'append', content: `new ${LOCKED_START} rule` },
    ]);
    expect(r.reports.map((x) => x.status)).toEqual(['skipped_locked', 'skipped_locked', 'applied']);
    expect(r.doc).toContain('SECRET RULE');
    expect(r.doc.match(new RegExp(LOCKED_START, 'g'))).toHaveLength(1);
    const del = applyEdits(doc, [{ op: 'delete', target: `${LOCKED_START}\nSECRET RULE\n${LOCKED_END}` }]);
    expect(del.reports[0]!.status).toBe('skipped_locked');
  });

  it('reports unknown ops, missing targets and empty content instead of guessing', () => {
    const r = applyEdits(DOC, [{ op: 'rewrite' as never }, { op: 'replace', content: 'x' }, { op: 'append', content: '  ' }, { op: 'insert_after', target: 'nope', content: 'x' }]);
    expect(r.reports.map((x) => x.status)).toEqual(['skipped_unknown_op', 'skipped_missing_target', 'skipped_empty_content', 'skipped_target_not_found']);
    expect(r.applied).toBe(0);
  });

  it('inserts after the line of the target', () => {
    const r = applyEdits(DOC, [{ op: 'insert_after', target: '## Rules', content: '- Be polite.' }]);
    expect(r.doc).toContain('## Rules\n\n- Be polite.\n- Answer in Polish.');
  });
});

const task = (id: string, split: TrainTask['split'], extra: Partial<TrainTask> = {}): TrainTask => ({ id, prompt: `do ${id}`, assert: [{ type: 'contains', value: id }], split, ...extra });

describe('dataset checks', () => {
  it('demands train and val, warns about a small val and a missing test', () => {
    expect(checkDataset([task('a', 'train')]).errors).toContain('no val tasks — the gate has nothing to compare on');
    const ok = checkDataset([task('a', 'train'), task('b', 'val')]);
    expect(ok.errors).toEqual([]);
    expect(ok.warnings.join(' ')).toMatch(/only 1 val/);
    expect(ok.warnings.join(' ')).toMatch(/no test tasks/);
  });

  it('rejects leaks: one session in two splits, synthetic outside train, duplicate ids, empty assertions', () => {
    const errors = checkDataset([
      task('a', 'train', { sessionId: 's1' }),
      task('b', 'val', { sessionId: 's1' }),
      task('c', 'val', { origin: 'synthetic' }),
      task('a', 'train'),
      { id: 'e', prompt: 'x', assert: [], split: 'train' },
    ]).errors.join('\n');
    expect(errors).toMatch(/session s1 is in both train and val/);
    expect(errors).toMatch(/synthetic tasks may only be in train/);
    expect(errors).toMatch(/duplicate task id: a/);
    expect(errors).toMatch(/task e: no assertions/);
  });
});

const sc = (id: string, passed: boolean): TaskScore => ({ id, passed, score: passed ? 1 : 0, output: '', failures: [] });

describe('gate', () => {
  it('needs a strict improvement', () => {
    expect(decideGate([sc('a', true), sc('b', false)], [sc('a', true), sc('b', false)]).accept).toBe(false);
    expect(decideGate([sc('a', true), sc('b', false)], [sc('a', true), sc('b', true)]).accept).toBe(true);
  });
  it('can refuse a regression even when the mean rises', () => {
    const cur = [sc('a', true), sc('b', false), sc('c', false)];
    const cand = [sc('a', false), sc('b', true), sc('c', true)];
    expect(decideGate(cur, cand).accept).toBe(true);
    const d = decideGate(cur, cand, { noRegression: true });
    expect(d.accept).toBe(false);
    expect(d.regressions).toEqual(['a']);
  });
  it('rejects a candidate scored on different tasks', () => {
    expect(decideGate([sc('a', false)], [sc('a', true), sc('b', true)]).accept).toBe(false);
  });
});

/** A fake agent: a task passes when the document contains the rule "LEARN <id>". */
const fakeEvaluate = (counter?: { runs: number }): Evaluate => async (doc, tasks) => {
  if (counter) counter.runs += tasks.length;
  return tasks.map((t) => ({ id: t.id, passed: doc.includes(`LEARN ${t.id}`) || doc.includes('LEARN ALL'), score: doc.includes(`LEARN ${t.id}`) || doc.includes('LEARN ALL') ? 1 : 0, output: 'out', failures: ['missing behaviour'] }));
};
const dataset = (): TrainTask[] => [
  ...['t1', 't2', 't3', 't4'].map((id) => task(id, 'train')),
  ...['v1', 'v2'].map((id) => task(id, 'val')),
  task('x1', 'test'),
];

describe('trainDocument', () => {
  it('accepts an edit only when val improves, and reports the test delta', async () => {
    // helpful edit: "LEARN ALL" fixes everything; useless edit: noise
    const reflect: Reflect = async ({ failures }) => (failures.length ? [{ op: 'append', content: 'LEARN ALL' }] : []);
    const r = await trainDocument({ doc: DOC, tasks: dataset(), evaluate: fakeEvaluate(), reflect, steps: 3, batchSize: 2 });
    expect(r.val.baseline).toBe(0);
    expect(r.val.best).toBe(1);
    expect(r.steps[0]!.status).toBe('accepted');
    expect(r.steps.slice(1).every((s) => s.status === 'no-failures')).toBe(true);
    expect(r.test).toEqual({ baseline: 0, final: 1 });
    expect(r.best).toContain('LEARN ALL');
    expect(sameFrontmatter(r.best, DOC)).toBe(true);
  });

  it('rejects an edit that does not help and keeps the original', async () => {
    const reflect: Reflect = async () => [{ op: 'append', content: 'Some plausible but useless advice.' }];
    const r = await trainDocument({ doc: DOC, tasks: dataset(), evaluate: fakeEvaluate(), reflect, steps: 2, batchSize: 2 });
    expect(r.steps.every((s) => s.status === 'rejected')).toBe(true);
    expect(r.best).toBe(DOC);
    expect(r.test).toEqual({ baseline: 0, final: 0 });
  });

  it('stops cleanly at the run budget without a half-scored candidate', async () => {
    const counter = { runs: 0 };
    const reflect: Reflect = async () => [{ op: 'append', content: 'noise' }];
    // baseline = 2 val + 1 test = 3; one full step needs 2 + 2 + 1 = 5 more
    const r = await trainDocument({ doc: DOC, tasks: dataset(), evaluate: fakeEvaluate(counter), reflect, steps: 5, batchSize: 2, maxRuns: 9 });
    expect(r.stopped).toBe('budget');
    expect(r.steps.at(-1)!.status).toBe('budget');
    expect(counter.runs).toBeLessThanOrEqual(9);
    expect(r.runsUsed).toBe(counter.runs);
  });

  it('drops an over-long candidate before paying to score it', async () => {
    const counter = { runs: 0 };
    const reflect: Reflect = async () => [{ op: 'append', content: 'x'.repeat(500) }];
    const r = await trainDocument({ doc: DOC, tasks: dataset(), evaluate: fakeEvaluate(counter), reflect, steps: 1, batchSize: 2, maxChars: DOC.length + 100 });
    expect(r.steps[0]!.status).toBe('too-long');
    // baseline val (2) + test (1) + the batch (2); the candidate is never scored and the unchanged doc reuses the baseline test score
    expect(counter.runs).toBe(5);
  });

  it('refuses an unusable dataset before any run', async () => {
    const counter = { runs: 0 };
    await expect(trainDocument({ doc: DOC, tasks: [task('a', 'train')], evaluate: fakeEvaluate(counter), reflect: async () => [] })).rejects.toThrow(/no val tasks/);
    expect(counter.runs).toBe(0);
  });

  it('cuts edits to the budget and reports no-change when none could be applied', async () => {
    const reflect: Reflect = async () => [{ op: 'replace', target: 'not in the document', content: 'x' }];
    const r = await trainDocument({ doc: DOC, tasks: dataset(), evaluate: fakeEvaluate(), reflect, steps: 1, batchSize: 2 });
    expect(r.steps[0]!.status).toBe('no-change');
    expect(r.steps[0]!.reports[0]!.status).toBe('skipped_target_not_found');
  });
});

describe('optimizer side', () => {
  it('parses an object or an array and drops malformed edits', () => {
    expect(parseEdits({ edits: [{ op: 'Append', content: 'a' }, { op: 'nope' }, 'x', { op: 'delete', target: 't' }] })).toEqual([{ op: 'append', content: 'a' }, { op: 'delete', target: 't' }]);
    expect(parseEdits([{ op: 'replace', target: 'a', content: 'b' }])).toHaveLength(1);
    expect(parseEdits('garbage')).toEqual([]);
  });

  it('shows the optimizer behaviour, not the verifier internals', () => {
    expect(safeFailure({ type: 'contains', expected: 'SECRET-TOKEN-42', actual: '', passed: false })).not.toContain('SECRET-TOKEN-42');
    expect(safeFailure({ type: 'regex', expected: '^ROUTE:', actual: '', passed: false })).not.toContain('ROUTE');
    expect(safeFailure({ type: 'invocation', expected: undefined, actual: undefined, passed: false, message: 'did not load skill x' })).toBe('did not load skill x');
    const prompt = buildReflectPrompt({ doc: DOC, budget: 3, successes: [], failures: [{ task: task('t1', 'train'), score: { ...sc('t1', false), failures: ['the reply is missing required content'] } }] });
    expect(prompt).toContain('at most 3 edits');
    expect(prompt).toContain('missing required content');
  });
});

describe('runner wiring', () => {
  it('inlines a skill, installs it, or selects an agent', () => {
    const ws = '/ws';
    expect(runConfigFor({ kind: 'skill', name: 's', relPath: '.opencode/skills/s/SKILL.md' }, ws, 'p/m', 60)).toMatchObject({ mode: 'skill', model: 'p/m', timeout: 60 });
    expect(runConfigFor({ kind: 'skill', name: 's', relPath: 'x.md', wiring: 'installed' }, ws, undefined, undefined)).toEqual({ cwd: ws, mode: 'standalone' });
    expect(runConfigFor({ kind: 'agent', name: 'a', relPath: '.opencode/agents/a.md' }, ws, undefined, undefined)).toMatchObject({ mode: 'standalone', agent: 'a' });
  });
});

import { casesFromSpecs, splitCases, type RawCase } from '../../src/train/spec-dataset.js';

const raw = (id: string, tags?: string[]): RawCase => ({ id, prompt: `p ${id}`, assert: [{ type: 'contains', value: id }], ...(tags ? { tags } : {}) });

describe('spec dataset', () => {
  const ids = Array.from({ length: 20 }, (_, i) => `c${i}`);

  it('splits deterministically and covers train, val and test', () => {
    const a = splitCases(ids.map((i) => raw(i)));
    const b = splitCases(ids.map((i) => raw(i)));
    expect(a).toEqual(b);
    const count = (s: string) => a.filter((t) => t.split === s).length;
    expect(count('val')).toBe(6);
    expect(count('test')).toBe(4);
    expect(count('train')).toBe(10);
    expect(checkDataset(a).errors).toEqual([]);
  });

  it('a different seed moves cases, the same seed never does', () => {
    const a = splitCases(ids.map((i) => raw(i)), { seed: 'x' });
    const b = splitCases(ids.map((i) => raw(i)), { seed: 'y' });
    expect(a.map((t) => t.split)).not.toEqual(b.map((t) => t.split));
  });

  it('keeps one session in one split and honours a pin', () => {
    const cases = [...ids.map((i) => raw(i)), raw('s-a', ['session-9']), raw('s-b', ['session-9']), raw('s-c', ['session-9']), raw('pin', ['split:test'])];
    const out = splitCases(cases);
    const s = out.filter((t) => t.sessionId === '9').map((t) => t.split);
    expect(new Set(s).size).toBe(1);
    expect(out.find((t) => t.id === 'pin')!.split).toBe('test');
    expect(checkDataset(out).errors).toEqual([]);
  });

  it('small sets still get a gate; conflicting pins fail loudly', () => {
    expect(splitCases([raw('a'), raw('b')]).map((t) => t.split).sort()).toEqual(['train', 'val']);
    expect(() => splitCases([raw('a', ['session-1', 'split:val']), raw('b', ['session-1', 'split:train'])])).toThrow(/pinned to both/);
  });

  it('skips cases without assertions and de-duplicates ids across specs', () => {
    const spec = (ids: Array<[string, boolean]>) => ({ test_cases: ids.map(([id, has]) => ({ id, prompt: 'p', assert: has ? [{ type: 'contains' as const, value: 'x' }] : [] })) });
    const { cases, skipped } = casesFromSpecs([{ name: 'one', spec: spec([['a', true], ['b', false]]) }, { name: 'two', spec: spec([['a', true]]) }]);
    expect(cases.map((c) => c.id)).toEqual(['a', 'two:a']);
    expect(skipped).toEqual(['one:b']);
  });
});

import { aggregateRepeats } from '../../src/train/evaluate.js';
import { estimateRuns } from '../../src/train/estimate.js';

describe('repeats', () => {
  const run = (passed: boolean, failures: string[] = [], output = 'o'): TaskScore => ({ id: 't', passed, score: passed ? 1 : 0, output, failures, tokens: 10 });

  it('passes a task only when every execution passed, and averages the score', () => {
    const r = aggregateRepeats('t', [run(true), run(false, ['missing'], 'bad'), run(true)]);
    expect(r.passed).toBe(false);
    expect(r.score).toBeCloseTo(2 / 3);
    expect(r.output).toBe('bad');
    expect(r.failures).toEqual(['missing']);
    expect(r.tokens).toBe(30);
    expect(aggregateRepeats('t', [run(true), run(true)]).passed).toBe(true);
  });

  it('a single execution is returned unchanged', () => {
    const one = run(false, ['x']);
    expect(aggregateRepeats('t', [one])).toBe(one);
  });

  it('scales the estimate and the run budget by the repeats', async () => {
    expect(estimateRuns({ train: 10, val: 6, test: 4, steps: 3, batchSize: 8, repeats: 3 })).toEqual({ baseline: 30, perStep: 42, max: 3 * (10 + 42 + 4), min: 3 * (10 + 24), optimizerCalls: 3 });
    const counter = { runs: 0 };
    const r = await trainDocument({ doc: DOC, tasks: dataset(), evaluate: fakeEvaluate(counter), reflect: async () => [{ op: 'append', content: 'noise' }], steps: 5, batchSize: 2, repeats: 3, maxRuns: 24 });
    // baseline = (2 val + 1 test) × 3 = 9; one step = (2 + 2 + 1) × 3 = 15 more → 24 fits exactly once, the second step does not
    expect(r.runsUsed).toBeLessThanOrEqual(24);
    expect(r.stopped).toBe('budget');
    expect(r.steps.filter((s) => s.status === 'rejected')).toHaveLength(1);
  });
});
