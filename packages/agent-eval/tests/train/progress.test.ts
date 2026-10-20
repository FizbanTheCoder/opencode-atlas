import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LlmClient } from 'llm-providers';
import { runTrain } from '../../src/cli/train.js';
import { initDatabase } from '../../src/storage/database.js';
import { runnerEvaluator } from '../../src/train/evaluate.js';
import { trainDocument, type Evaluate, type TaskScore } from '../../src/train/loop.js';
import { listRunsFor, runState, STALLED_AFTER_MS } from '../../src/train/review.js';
import { ensureTrainSchema, finishTrainRun, startTrainRun, updateProgress } from '../../src/train/store.js';
import type { TrainTask } from '../../src/train/dataset.js';
import type { AgentRunner } from '../../src/runner/interface.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'train-progress-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('store progress', () => {
  it('adds the progress columns to a database made before they existed', () => {
    const db = new Database(join(dir, 'old.db'));
    db.exec(`CREATE TABLE train_runs (id TEXT PRIMARY KEY, project_path TEXT, target_kind TEXT NOT NULL, target_name TEXT NOT NULL, model TEXT, optimizer TEXT, started_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL, stopped TEXT, val_baseline REAL, val_best REAL, test_baseline REAL, test_final REAL, runs_used INTEGER, config TEXT, warnings TEXT, output_path TEXT)`);
    db.prepare(`INSERT INTO train_runs (id, target_kind, target_name, started_at, status) VALUES ('old', 'skill', 'x', '2026-10-01T10:00:00Z', 'finished')`).run();
    ensureTrainSchema(db);
    ensureTrainSchema(db); // idempotent
    const cols = (db.prepare(`PRAGMA table_info(train_runs)`).all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(['phase', 'runs_done', 'runs_cap', 'updated_at']));
    expect(db.prepare(`SELECT id FROM train_runs`).all()).toEqual([{ id: 'old' }]);
    db.close();
  });

  it('a run is "running" with its phase and count, and the heartbeat moves updated_at', () => {
    const db = initDatabase(join(dir, 'e.db'));
    const t0 = new Date('2026-10-20T10:00:00Z');
    const id = startTrainRun(db, { projectPath: '/p', targetKind: 'skill', targetName: 's', config: {} }, t0);
    updateProgress(db, id, { phase: 'baseline', runsDone: 7, runsCap: 100 }, new Date('2026-10-20T10:05:00Z'));
    const [row] = listRunsFor(db, '/p', 50, Date.parse('2026-10-20T10:06:00Z'));
    expect(row).toMatchObject({ state: 'running', phase: 'baseline', runs_done: 7, runs_cap: 100, updated_at: '2026-10-20T10:05:00.000Z' });
    // a heartbeat without a phase keeps the phase
    updateProgress(db, id, { runsDone: 8 });
    expect(listRunsFor(db, '/p')[0]).toMatchObject({ phase: 'baseline', runs_done: 8 });
    db.close();
  });

  it('a run that stopped reporting is stalled, a finished one cannot be changed any more', () => {
    const db = initDatabase(join(dir, 'e.db'));
    const t0 = new Date('2026-10-20T10:00:00Z');
    const id = startTrainRun(db, { projectPath: '/p', targetKind: 'skill', targetName: 's', config: {} }, t0);
    expect(listRunsFor(db, '/p', 50, t0.getTime() + STALLED_AFTER_MS - 1000)[0]!.state).toBe('running');
    expect(listRunsFor(db, '/p', 50, t0.getTime() + STALLED_AFTER_MS + 1000)[0]!.state).toBe('stalled');
    finishTrainRun(db, id, { best: 'b', original: 'o', steps: [], val: { baseline: 0, best: 0 }, baselineScores: { val: [] }, runsUsed: 1, stopped: 'completed', warnings: [] });
    updateProgress(db, id, { phase: 'late write' });
    expect(listRunsFor(db, '/p')[0]).toMatchObject({ state: 'finished', phase: 'finished' });
    db.close();
  });

  it('runState tells error from finished and handles a missing heartbeat', () => {
    expect(runState({ status: 'error', started_at: '2026-10-20T10:00:00Z', updated_at: null })).toBe('error');
    expect(runState({ status: 'running', started_at: '2026-10-20T10:00:00Z', updated_at: null }, Date.parse('2026-10-20T10:01:00Z'))).toBe('running');
    expect(runState({ status: 'running', started_at: '2026-10-20T10:00:00Z', updated_at: null }, Date.parse('2026-10-20T11:00:00Z'))).toBe('stalled');
  });
});

const task = (id: string, split: TrainTask['split']): TrainTask => ({ id, prompt: id, assert: [{ type: 'contains', value: id }], split });
const sc = (id: string, passed: boolean): TaskScore => ({ id, passed, score: passed ? 1 : 0, output: '', failures: ['missing'] });

describe('loop progress', () => {
  it('reports each stage in order, with the executions counted so far', async () => {
    const tasks = [task('t1', 'train'), task('t2', 'train'), task('v1', 'val'), task('x1', 'test')];
    const evaluate: Evaluate = async (_d, ts) => ts.map((t) => sc(t.id, false));
    const seen: Array<{ phase: string; runsUsed: number }> = [];
    await trainDocument({ doc: 'd', tasks, evaluate, reflect: async () => [{ op: 'append', content: 'x' }], steps: 1, batchSize: 2, onProgress: (p) => seen.push(p) });
    expect(seen.map((p) => p.phase)).toEqual([
      'baseline',
      'baseline done',
      'step 1/1: trying the document on 2 training tasks',
      'step 1/1: optimizer is proposing edits',
      'step 1/1: scoring the candidate on 1 validation tasks',
      'final check on the test tasks',
    ]);
    expect(seen[0]!.runsUsed).toBe(0);
    expect(seen[1]!.runsUsed).toBe(2); // val + test baseline
    expect(seen.map((p) => p.runsUsed)).toEqual([...seen.map((p) => p.runsUsed)].sort((a, b) => a - b));
  });
});

describe('evaluator heartbeat', () => {
  it('fires once per finished execution, repeats included', async () => {
    const project = join(dir, 'project');
    mkdirSync(join(project, '.opencode', 'skills', 's'), { recursive: true });
    writeFileSync(join(project, '.opencode', 'skills', 's', 'SKILL.md'), '# s\n');
    const runner: AgentRunner = { invoke: async () => ({ output: 'OK', tokens: { input: 1, output: 1 }, cost: 0, duration: 1, trace: [] }) };
    let beats = 0;
    const t: TrainTask = { id: 't', prompt: 'p', assert: [{ type: 'contains', value: 'OK' }], split: 'train' };
    const ev = runnerEvaluator({ runner, projectDir: project, target: { kind: 'skill', name: 's', relPath: '.opencode/skills/s/SKILL.md' }, repeats: 3, onRun: () => beats++ });
    await ev('doc', [t, { ...t, id: 't2' }]);
    expect(beats).toBe(6);
  });
});

describe('runTrain keeps the database up to date while it runs', () => {
  it('ends with the executions counted, a phase and a finished state', async () => {
    const project = join(dir, 'p');
    mkdirSync(join(project, '.opencode', 'skills', 'demo'), { recursive: true });
    writeFileSync(join(project, '.opencode', 'skills', 'demo', 'SKILL.md'), '---\nname: demo\n---\n# Demo\n');
    writeFileSync(join(dir, 'cases.eval.yaml'), ['skill: demo', 'mode: skill', 'test_cases:', ...Array.from({ length: 20 }, (_, i) => `  - id: c${i}\n    prompt: "task ${i}"\n    assert:\n      - type: contains\n        value: "MAGIC"`)].join('\n'));
    let invocations = 0;
    const runner: AgentRunner = { invoke: async (_p, c) => { invocations++; const s = c.skillPath && existsSync(c.skillPath) ? readFileSync(c.skillPath, 'utf-8') : ''; return { output: s.includes('say MAGIC') ? 'MAGIC' : 'no', tokens: { input: 1, output: 1 }, cost: 0, duration: 1, trace: [] }; } };
    const optimizer: LlmClient = { provider: 'f', model: 'f', type: 'f', complete: async () => ({ text: '{"edits":[{"op":"append","content":"say MAGIC"}]}', provider: 'f', model: 'f', stopReason: 'end', usage: { inputTokens: 0, outputTokens: 0 }, durationMs: 1 }) as never };
    const dbPath = join(dir, 'data', 'e.db');
    await runTrain({ projectDir: project, target: 'skill:demo', datasets: [join(dir, 'cases.eval.yaml')], steps: 1, batch: 3, maxRuns: 200, yes: true }, { runner, optimizer, dbPath, log: () => {} });
    const db = initDatabase(dbPath);
    const row = listRunsFor(db, project)[0]!;
    db.close();
    expect(row).toMatchObject({ state: 'finished', phase: 'finished', runs_cap: 200 });
    expect(row.runs_done).toBe(invocations);
    expect(row.runs_done).toBeGreaterThan(0);
  });
});
