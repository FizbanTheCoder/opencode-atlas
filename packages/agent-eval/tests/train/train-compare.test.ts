import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCompare } from '../../src/cli/train-compare.js';
import { compareScores, renderComparison } from '../../src/train/compare.js';
import type { AgentRunner } from '../../src/runner/interface.js';
import type { TaskScore } from '../../src/train/loop.js';

let root: string;
let project: string;
let data: string;
const ORIGINAL = '---\nname: demo\ndescription: demo\n---\n# Demo\n\nBe brief.\n';
const TRAINED = `${ORIGINAL}\nAlways say MAGIC.\n`;

const spec = (prefix: string, n: number): string => ['skill: demo', 'mode: skill', 'test_cases:', ...Array.from({ length: n }, (_, i) => `  - id: ${prefix}${i}\n    prompt: "${prefix} task ${i}"\n    assert:\n      - type: contains\n        value: "MAGIC"`)].join('\n');
const runner: AgentRunner = {
  invoke: async (_p, config) => {
    const skill = config.skillPath && existsSync(config.skillPath) ? readFileSync(config.skillPath, 'utf-8') : '';
    return { output: skill.includes('say MAGIC') ? 'MAGIC' : 'nothing', tokens: { input: 1, output: 1 }, cost: 0, duration: 1, trace: [] };
  },
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'train-compare-'));
  project = join(root, 'project');
  data = join(root, 'data');
  mkdirSync(join(project, '.opencode', 'skills', 'demo'), { recursive: true });
  writeFileSync(join(project, '.opencode', 'skills', 'demo', 'SKILL.md'), ORIGINAL);
  writeFileSync(join(root, 'trained.md'), TRAINED);
  writeFileSync(join(root, 'fresh.eval.yaml'), spec('new', 12));
  writeFileSync(join(root, 'training.eval.yaml'), spec('old', 12));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const base = () => ({ projectDir: project, target: 'skill:demo', datasets: [join(root, 'fresh.eval.yaml')], trained: join(root, 'trained.md'), repeats: 2 });

describe('train compare', () => {
  it('prints the cost and runs nothing without --yes', async () => {
    const lines: string[] = [];
    const out = await runCompare(base(), { runner, dbPath: join(data, 'e.db'), log: (l) => lines.push(l) });
    expect(out.started).toBe(false);
    expect(out.estimatedRuns).toBe(12 * 2 * 2);
    expect(lines.join('\n')).toMatch(/12 tasks × 2 repeats × 2 documents = 48 agent runs/);
    expect(lines.join('\n')).toMatch(/add --yes/);
    expect(existsSync(data)).toBe(false);
  });

  it('compares the original with the trained text on the same tasks and writes a report outside the project', async () => {
    let calls = 0;
    const counting: AgentRunner = { invoke: async (p, c) => { calls++; return runner.invoke(p, c); } };
    const lines: string[] = [];
    const out = await runCompare({ ...base(), yes: true, trainedOn: [join(root, 'training.eval.yaml')] }, { runner: counting, dbPath: join(data, 'e.db'), log: (l) => lines.push(l) });
    expect(calls).toBe(48);
    expect(out.comparison!.n).toBe(12);
    expect(out.comparison!.aMean).toBe(0);
    expect(out.comparison!.bMean).toBe(1);
    expect(out.comparison!.verdict).toBe('better');
    const report = readFileSync(out.reportPath!, 'utf-8');
    expect(report).toContain('Trained is better');
    expect(report).toContain('| new0 | 0.0% | 100.0% | fixed |');
    expect(out.reportPath!.startsWith(project)).toBe(false);
    expect(readFileSync(join(project, '.opencode', 'skills', 'demo', 'SKILL.md'), 'utf-8')).toBe(ORIGINAL);
  });

  it('refuses a check set that overlaps with the training dataset', async () => {
    writeFileSync(join(root, 'mixed.eval.yaml'), `${spec('old', 3)}\n${spec('x', 0).split('test_cases:')[1] ?? ''}`.replace(/\n$/, ''));
    await expect(runCompare({ ...base(), datasets: [join(root, 'mixed.eval.yaml')], trainedOn: [join(root, 'training.eval.yaml')], yes: true }, { runner, dbPath: join(data, 'e.db'), log: () => {} })).rejects.toThrow(/also in the training dataset/);
  });

  it('refuses identical documents and a missing trained file', async () => {
    writeFileSync(join(root, 'same.md'), ORIGINAL);
    await expect(runCompare({ ...base(), trained: join(root, 'same.md') }, { runner, log: () => {} })).rejects.toThrow(/identical/);
    await expect(runCompare({ ...base(), trained: join(root, 'nope.md') }, { runner, log: () => {} })).rejects.toThrow(/not found/);
  });

  it('warns when it cannot check that the tasks are new', async () => {
    const lines: string[] = [];
    await runCompare(base(), { runner, log: (l) => lines.push(l) });
    expect(lines.join('\n')).toMatch(/--trained-on was not given/);
  });
});

describe('comparison report', () => {
  const s = (id: string, score: number, failures: string[] = []): TaskScore => ({ id, passed: score === 1, score, output: '', failures });
  it('states the verdict, the interval and what changed per task', () => {
    const c = compareScores([s('a', 1), s('b', 0, ['missing x']), s('c', 1)], [s('a', 1), s('b', 1), s('c', 0, ['now wrong'])]);
    const md = renderComparison(c, { target: 'skill:x', model: 'm', judge: 'j', repeats: 3, originalPath: '/o.md', trainedPath: '/t.md' });
    expect(md).toContain('# Held-out comparison — skill:x');
    expect(md).toContain('No clear difference');
    expect(md).toContain('| b | 0.0% | 100.0% | fixed |');
    expect(md).toContain('| c | 100.0% | 0.0% | broken |');
    expect(md).toContain('**c** (broken): now wrong');
    expect(md).toContain('95% interval');
  });
});

describe('train compare --max-runs', () => {
  it('stops after the limit with no verdict, and the same command carries on without repeating anything', async () => {
    let calls = 0;
    const counting: AgentRunner = { invoke: async (p, c) => { calls++; return runner.invoke(p, c); } };
    const lines: string[] = [];
    const dbPath = join(data, 'e.db');
    const first = await runCompare({ ...base(), yes: true, maxRuns: 5 }, { runner: counting, dbPath, log: (l) => lines.push(l) });
    expect(first.partial).toBe(true);
    expect(first.newRuns).toBe(5);
    expect(first.comparison).toBeUndefined();
    expect(first.reportPath).toBeUndefined();
    expect(calls).toBe(5);
    expect(lines.join('\n')).toMatch(/stopped after 5 new run\(s\).*run the same command again/);

    const second = await runCompare({ ...base(), yes: true }, { runner: counting, dbPath, log: () => {} });
    expect(second.partial).toBeUndefined();
    expect(calls).toBe(48); // 5 + the 43 missing, never 5 + 48
    expect(second.comparison!.verdict).toBe('better');
    expect(existsSync(second.reportPath!)).toBe(true);
  });

  it('results that are already saved do not count against the limit', async () => {
    let calls = 0;
    const counting: AgentRunner = { invoke: async (p, c) => { calls++; return runner.invoke(p, c); } };
    const dbPath = join(data, 'e.db');
    await runCompare({ ...base(), yes: true, maxRuns: 20 }, { runner: counting, dbPath, log: () => {} });
    expect(calls).toBe(20);
    const again = await runCompare({ ...base(), yes: true, maxRuns: 30 }, { runner: counting, dbPath, log: () => {} });
    expect(calls).toBe(48); // 20 reused, 28 new (below the limit of 30), so it finished
    expect(again.partial).toBeUndefined();
  });
});
