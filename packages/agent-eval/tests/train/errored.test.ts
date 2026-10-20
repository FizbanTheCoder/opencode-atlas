import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { aggregateRepeats, runnerEvaluator, TRANSIENT_ERROR } from '../../src/train/evaluate.js';
import { decideGate, meanScore } from '../../src/train/gate.js';
import { trainDocument, type Evaluate, type TaskScore } from '../../src/train/loop.js';
import type { TrainTask } from '../../src/train/dataset.js';
import type { AgentRunner } from '../../src/runner/interface.js';

const ok = (id: string): TaskScore => ({ id, passed: true, score: 1, output: 'o', failures: [] });
const bad = (id: string): TaskScore => ({ id, passed: false, score: 0, output: 'o', failures: ['missing'] });
const err = (id: string): TaskScore => ({ id, passed: false, score: 0, output: '', failures: ['the run failed: socket closed'], errored: true });

describe('errored runs are not scores', () => {
  it('the mean leaves them out instead of counting a zero', () => {
    expect(meanScore([ok('a'), err('b')])).toBe(1);
    expect(meanScore([err('a')])).toBe(0);
  });

  it('the gate compares only tasks scored on both sides', () => {
    // baseline lost one task to the network; the candidate scored it: that must not look like a gain
    const current = [ok('a'), bad('b'), err('c')];
    const candidate = [ok('a'), bad('b'), ok('c')];
    const d = decideGate(current, candidate);
    expect(d.accept).toBe(false);
    expect(d.currentScore).toBe(0.5);
    expect(d.candidateScore).toBe(0.5);
  });

  it('and a real improvement still passes when other tasks errored', () => {
    const d = decideGate([bad('a'), ok('b'), err('c')], [ok('a'), ok('b'), err('c')]);
    expect(d.accept).toBe(true);
    expect(d.currentScore).toBe(0.5);
    expect(d.candidateScore).toBe(1);
  });

  it('refuses when nothing could be compared', () => {
    const d = decideGate([err('a')], [err('a')]);
    expect(d.accept).toBe(false);
    expect(d.reason).toMatch(/every run errored/);
  });

  it('repeats: errored executions are dropped, all errored → errored', () => {
    const one = aggregateRepeats('t', [{ ...ok('t') }, err('t')]);
    expect(one.errored).toBeUndefined();
    expect(one.passed).toBe(true);
    expect(aggregateRepeats('t', [err('t'), err('t')]).errored).toBe(true);
  });

  it('the loop does not reflect on an errored task and reports it', async () => {
    const tasks: TrainTask[] = [
      { id: 't1', prompt: 'p', assert: [{ type: 'contains', value: 'x' }], split: 'train' },
      { id: 'v1', prompt: 'p', assert: [{ type: 'contains', value: 'x' }], split: 'val' },
    ];
    const seen: string[] = [];
    const evaluate: Evaluate = async (_d, ts) => ts.map((t) => (t.id === 'v1' ? err(t.id) : err(t.id)));
    const r = await trainDocument({ doc: 'd', tasks, evaluate, reflect: async (i) => { seen.push(...i.failures.map((f) => f.task.id)); return []; }, steps: 1, batchSize: 1, scoreTest: false });
    expect(seen).toEqual([]); // an errored batch gives the optimizer nothing to learn from
    expect(r.warnings.join(' ')).toMatch(/could not be run at baseline/);
  });
});

describe('transient errors', () => {
  it('recognises connection and provider errors, not agent failures', () => {
    for (const m of ['Transport: The socket connection was closed unexpectedly', 'Transport: Unable to connect. Is the computer able to access the url?', 'ECONNRESET', 'fetch failed', '429 Too Many Requests', 'HTTP 503 service unavailable', 'rate limit exceeded']) expect(TRANSIENT_ERROR.test(m)).toBe(true);
    for (const m of ['assertion failed', 'the agent produced no output', 'spawn opencode ENOENT']) expect(TRANSIENT_ERROR.test(m)).toBe(false);
  });
});

describe('runnerEvaluator retries', () => {
  let project: string;
  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'train-retry-'));
    mkdirSync(join(project, '.opencode', 'skills', 's'), { recursive: true });
    writeFileSync(join(project, '.opencode', 'skills', 's', 'SKILL.md'), '# s\n');
  });
  afterEach(() => rmSync(project, { recursive: true, force: true }));

  const task: TrainTask = { id: 't', prompt: 'p', assert: [{ type: 'contains', value: 'OK' }], split: 'train' };
  const target = { kind: 'skill' as const, name: 's', relPath: '.opencode/skills/s/SKILL.md' };
  const out = (text: string) => ({ output: text, tokens: { input: 1, output: 1 }, cost: 0, duration: 1, trace: [] });

  it('retries a lost connection and then scores the run normally', async () => {
    let calls = 0;
    const runner: AgentRunner = { invoke: async () => { if (++calls < 3) throw new Error('Transport: socket closed'); return out('OK'); } };
    const [s] = await runnerEvaluator({ runner, projectDir: project, target, retryDelayMs: 0 })('doc', [task]);
    expect(calls).toBe(3);
    expect(s!.passed).toBe(true);
    expect(s!.errored).toBeUndefined();
  });

  it('marks a run errored (not failed) when the connection never comes back', async () => {
    let calls = 0;
    const runner: AgentRunner = { invoke: async () => { calls++; throw new Error('Unable to connect'); } };
    const [s] = await runnerEvaluator({ runner, projectDir: project, target, retryDelayMs: 0 })('doc', [task]);
    expect(calls).toBe(3); // 1 + 2 retries
    expect(s!.errored).toBe(true);
    expect(s!.passed).toBe(false);
  });

  it('does not retry an ordinary failure and scores it as failed', async () => {
    let calls = 0;
    const runner: AgentRunner = { invoke: async () => { calls++; throw new Error('spawn opencode ENOENT'); } };
    const [s] = await runnerEvaluator({ runner, projectDir: project, target, retryDelayMs: 0 })('doc', [task]);
    expect(calls).toBe(1);
    expect(s!.errored).toBeUndefined();
    expect(s!.passed).toBe(false);
  });
});
