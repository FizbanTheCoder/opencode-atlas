import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LlmClient } from 'llm-providers';
import { runTrain } from '../../src/cli/train.js';
import { checkDataset, type TrainTask } from '../../src/train/dataset.js';
import { estimateRuns } from '../../src/train/estimate.js';
import { trainDocument, type Evaluate, type TaskScore } from '../../src/train/loop.js';
import { splitCases, type RawCase } from '../../src/train/spec-dataset.js';
import type { AgentRunner } from '../../src/runner/interface.js';

const raw = (id: string): RawCase => ({ id, prompt: `p ${id}`, assert: [{ type: 'contains', value: id }] });
const ids = Array.from({ length: 30 }, (_, i) => `c${String(i).padStart(2, '0')}`);

describe('stratified split', () => {
  it('spreads the failing tasks over train, val and test, so val keeps room to improve', () => {
    const failing = new Set(ids.filter((_, i) => i % 3 === 0)); // 10 of 30
    const plain = splitCases(ids.map(raw));
    const strat = splitCases(ids.map(raw), {}, failing);
    const failIn = (t: TrainTask[], s: string): number => t.filter((x) => x.split === s && failing.has(x.id)).length;
    for (const s of ['train', 'val', 'test']) expect(failIn(strat, s)).toBeGreaterThan(0);
    expect(failIn(strat, 'val')).toBe(3); // 30% of 10 failing
    expect(failIn(strat, 'test')).toBe(2); // 20% of 10 failing
    expect(checkDataset(strat).errors).toEqual([]);
    // same sizes either way: only who is where changes
    expect(strat.filter((t) => t.split === 'val').length).toBe(plain.filter((t) => t.split === 'val').length);
  });

  it('still keeps one session together', () => {
    const cases = [...ids.map(raw), { ...raw('s1'), tags: ['session-7'] }, { ...raw('s2'), tags: ['session-7'] }];
    const out = splitCases(cases, {}, new Set(['s1', 'c00', 'c05']));
    expect(new Set(out.filter((t) => t.sessionId === '7').map((t) => t.split)).size).toBe(1);
  });

  it('is deterministic', () => {
    const failing = new Set(['c01', 'c02', 'c03', 'c04', 'c05', 'c06']);
    expect(splitCases(ids.map(raw), {}, failing)).toEqual(splitCases(ids.map(raw), {}, failing));
  });

  it('the estimate counts one baseline pass over every task', () => {
    const plain = estimateRuns({ train: 10, val: 6, test: 4, steps: 2, batchSize: 5, repeats: 2 });
    const strat = estimateRuns({ train: 10, val: 6, test: 4, steps: 2, batchSize: 5, repeats: 2, stratified: true });
    expect(plain.baseline).toBe(20);
    expect(strat.baseline).toBe(40);
    expect(strat.max - plain.max).toBe(20);
  });
});

const sc = (id: string, passed: boolean): TaskScore => ({ id, passed, score: passed ? 1 : 0, output: '', failures: [] });

describe('a baseline measured up front', () => {
  const tasks: TrainTask[] = [
    ...['t1', 't2'].map((id): TrainTask => ({ id, prompt: id, assert: [{ type: 'contains', value: id }], split: 'train' })),
    ...['v1', 'v2'].map((id): TrainTask => ({ id, prompt: id, assert: [{ type: 'contains', value: id }], split: 'val' })),
    { id: 'x1', prompt: 'x1', assert: [{ type: 'contains', value: 'x1' }], split: 'test' },
  ];

  it('is reused for val and test, and counted against the budget', async () => {
    let runs = 0;
    const evaluate: Evaluate = async (_d, ts) => {
      runs += ts.length;
      return ts.map((t) => sc(t.id, false));
    };
    const baseline = new Map(tasks.map((t) => [t.id, sc(t.id, false)]));
    const r = await trainDocument({ doc: 'doc', tasks, evaluate, reflect: async () => [], steps: 0, baseline, runsAlreadyUsed: 5 });
    expect(runs).toBe(0); // nothing measured again
    expect(r.runsUsed).toBe(5);
    expect(r.val.baseline).toBe(0);
    expect(r.baselineScores.val.map((s) => s.id)).toEqual(['v1', 'v2']);
  });

  it('is only used when it covers every task of the split', async () => {
    let runs = 0;
    const evaluate: Evaluate = async (_d, ts) => {
      runs += ts.length;
      return ts.map((t) => sc(t.id, true));
    };
    const partial = new Map([['v1', sc('v1', false)]]); // v2 and x1 unknown
    await trainDocument({ doc: 'doc', tasks, evaluate, reflect: async () => [], steps: 0, baseline: partial });
    expect(runs).toBe(3); // val (2) + test (1) were measured, not guessed
  });

  it('the run budget includes what the baseline already cost', async () => {
    const evaluate: Evaluate = async (_d, ts) => ts.map((t) => sc(t.id, false));
    const baseline = new Map(tasks.map((t) => [t.id, sc(t.id, false)]));
    const r = await trainDocument({ doc: 'doc', tasks, evaluate, reflect: async () => [{ op: 'append', content: 'x' }], steps: 3, batchSize: 2, baseline, runsAlreadyUsed: 5, maxRuns: 9 });
    expect(r.stopped).toBe('budget'); // a step needs 2 + 2 + 1 = 5 more: 5 + 5 > 9
    expect(r.runsUsed).toBe(5);
  });
});

describe('runTrain --stratify', () => {
  let root: string;
  let project: string;
  let data: string;
  const SKILL = '---\nname: demo\ndescription: demo\n---\n# Demo\n';
  const specYaml = (n: number): string =>
    ['skill: demo', 'mode: skill', 'test_cases:', ...Array.from({ length: n }, (_, i) => `  - id: c${i}\n    prompt: "task ${i}"\n    assert:\n      - type: contains\n        value: "MAGIC"`)].join('\n');
  let invocations = 0;
  const runner: AgentRunner = {
    invoke: async (_p, config) => {
      invocations++;
      const skill = config.skillPath && existsSync(config.skillPath) ? readFileSync(config.skillPath, 'utf-8') : '';
      return { output: skill.includes('say MAGIC') ? 'MAGIC' : 'nothing', tokens: { input: 1, output: 1 }, cost: 0, duration: 1, trace: [] };
    },
  };
  const optimizer: LlmClient = { provider: 'fake', model: 'fake', type: 'fake', complete: async () => ({ text: '{"edits":[]}', provider: 'fake', model: 'fake', stopReason: 'end', usage: { inputTokens: 0, outputTokens: 0 }, durationMs: 1 }) as never };

  beforeEach(() => {
    invocations = 0;
    root = mkdtempSync(join(tmpdir(), 'train-strat-'));
    project = join(root, 'project');
    data = join(root, 'data');
    mkdirSync(join(project, '.opencode', 'skills', 'demo'), { recursive: true });
    writeFileSync(join(project, '.opencode', 'skills', 'demo', 'SKILL.md'), SKILL);
    writeFileSync(join(root, 'cases.eval.yaml'), specYaml(20));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('measures every task once, reuses it for val/test and reports the failing share per split', async () => {
    const lines: string[] = [];
    const out = await runTrain({ projectDir: project, target: 'skill:demo', datasets: [join(root, 'cases.eval.yaml')], steps: 0, stratify: true, yes: true }, { runner, optimizer, dbPath: join(data, 'e.db'), log: (l) => lines.push(l) });
    expect(invocations).toBe(20); // one pass over all tasks; the loop did not re-run val and test
    expect(out.result!.runsUsed).toBe(20);
    expect(lines.join('\n')).toMatch(/baseline: 0\/20 pass; failing tasks → train \d+\/\d+, val \d+\/\d+, test \d+\/\d+/);
    expect(out.tasks).toEqual({ train: 10, val: 6, test: 4 });
  });

  it('says so when val has nothing left to improve', async () => {
    writeFileSync(join(project, '.opencode', 'skills', 'demo', 'SKILL.md'), `${SKILL}\nsay MAGIC\n`); // everything passes
    const out = await runTrain({ projectDir: project, target: 'skill:demo', datasets: [join(root, 'cases.eval.yaml')], steps: 0, stratify: true, yes: true }, { runner, optimizer, dbPath: join(data, 'e.db'), log: () => {} });
    expect(out.warnings.join(' ')).toMatch(/every val task already passes/);
  });
});
