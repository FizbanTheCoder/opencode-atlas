import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LlmClient } from 'llm-providers';
import { runTrain } from '../../src/cli/train.js';
import { hashKey, memoryCache, sqliteCache } from '../../src/train/cache.js';
import type { TrainTask } from '../../src/train/dataset.js';
import { runnerEvaluator } from '../../src/train/evaluate.js';
import type { ReflectInput, TaskScore } from '../../src/train/loop.js';
import { availableMemoryMb, createMemoryGuard, MemoryPressureError, parseMeminfoMb, parseVmStatMb, resolveResources, type MemoryReaders, type WaitState } from '../../src/train/memory.js';
import { cachedReflector } from '../../src/train/reflect.js';
import { ensureTrainSchema } from '../../src/train/store.js';
import type { AgentRunner } from '../../src/runner/interface.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'train-res-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('memory guard', () => {
  const sleeps: number[] = [];
  const instant = async (ms: number): Promise<void> => { sleeps.push(ms); };
  beforeEach(() => { sleeps.length = 0; });

  it('lets an execution start at once when enough memory is free', async () => {
    const g = createMemoryGuard({ minFreeMb: 2000, freeMb: () => 5000, sleep: instant, settleMs: 0 });
    await g.ready();
    expect(g.stats.waits).toBe(0);
    expect(sleeps).toEqual([]);
  });

  it('waits until memory comes back, and says so', async () => {
    const readings = [500, 800, 1900, 2600];
    const states: WaitState[] = [];
    const g = createMemoryGuard({ minFreeMb: 2000, pollMs: 1000, settleMs: 0, freeMb: () => readings.shift() ?? 9999, sleep: instant, onWait: (s) => states.push(s) });
    await g.ready();
    expect(sleeps).toEqual([1000, 1000, 1000]);
    expect(g.stats).toEqual({ waits: 1, waitedMs: 3000 });
    expect(states.map((s) => s.state)).toEqual(['waiting', 'waiting', 'waiting', 'ready']);
    expect(states[0]).toMatchObject({ freeMb: 500, minFreeMb: 2000 });
  });

  it('stops with a message that says nothing is lost when memory never comes back', async () => {
    const g = createMemoryGuard({ minFreeMb: 2000, pollMs: 1000, maxWaitMs: 3000, freeMb: () => 100, sleep: instant });
    await expect(g.ready()).rejects.toThrow(MemoryPressureError);
    await expect(g.ready()).rejects.toThrow(/run the same command again/);
  });

  it('is off with 0 MB', async () => {
    const g = createMemoryGuard({ minFreeMb: 0, freeMb: () => 1, sleep: instant });
    await g.ready();
    expect(sleeps).toEqual([]);
  });

  it('admits one execution at a time, with a settle time, so a recovery does not start everyone at once', async () => {
    const order: string[] = [];
    const g = createMemoryGuard({ minFreeMb: 1, freeMb: () => 9999, settleMs: 50, sleep: async (ms) => { order.push(`settle ${ms}`); } });
    await Promise.all([1, 2, 3].map(async (n) => { await g.ready(); order.push(`go ${n}`); }));
    expect(order).toEqual(['settle 50', 'go 1', 'settle 50', 'go 2', 'settle 50', 'go 3']);
  });

  it('rests between executions only when asked to', async () => {
    const rest = createMemoryGuard({ minFreeMb: 1, pauseMs: 3000, freeMb: () => 9999, sleep: instant, settleMs: 0 });
    await rest.after();
    expect(sleeps).toEqual([3000]);
    sleeps.length = 0;
    await createMemoryGuard({ minFreeMb: 1, freeMb: () => 9999, sleep: instant }).after();
    expect(sleeps).toEqual([]);
  });

  it('keeps working after one waiter gave up', async () => {
    let free = 100;
    const g = createMemoryGuard({ minFreeMb: 2000, pollMs: 1000, maxWaitMs: 1000, settleMs: 0, freeMb: () => free, sleep: instant });
    await expect(g.ready()).rejects.toThrow();
    free = 5000;
    await expect(g.ready()).resolves.toBeUndefined();
  });
});

describe('resource presets', () => {
  it('defaults: a guard of 1.5 GB, results saved, as many runs as asked', () => {
    const r = resolveResources({ parallel: 3 }, {});
    expect(r).toMatchObject({ parallel: 3, minFreeMb: 1536, useCache: true, pauseMs: 0, maxWaitMs: 60 * 60_000 });
  });
  it('low-memory mode: one run at a time, a bigger guard, a rest and a longer wait — whatever --parallel says', () => {
    const r = resolveResources({ lowMemory: true, parallel: 6 }, {});
    expect(r).toMatchObject({ parallel: 1, minFreeMb: 3072, pauseMs: 3000, maxWaitMs: 180 * 60_000 });
    expect(r.summary).toMatch(/low-memory mode: 1 run at a time/);
  });
  it('explicit values win, 0 switches the guard off, --no-cache switches saving off', () => {
    const r = resolveResources({ lowMemory: true, minFreeMem: 0, pause: 0, maxWait: 5, cache: false }, {});
    expect(r).toMatchObject({ minFreeMb: 0, pauseMs: 0, maxWaitMs: 5 * 60_000, useCache: false });
    expect(r.summary).toMatch(/memory guard off/);
    expect(r.summary).toMatch(/not saved/);
  });
});

describe('machine-wide default', () => {
  it('AGENT_EVAL_MIN_FREE_MEM sets the default guard, the option still wins, junk is ignored', () => {
    expect(resolveResources({}, { AGENT_EVAL_MIN_FREE_MEM: '4096' }).minFreeMb).toBe(4096);
    expect(resolveResources({}, { AGENT_EVAL_MIN_FREE_MEM: '0' }).minFreeMb).toBe(0);
    expect(resolveResources({ minFreeMem: 512 }, { AGENT_EVAL_MIN_FREE_MEM: '4096' }).minFreeMb).toBe(512);
    expect(resolveResources({}, { AGENT_EVAL_MIN_FREE_MEM: 'lots' }).minFreeMb).toBe(1536);
    expect(resolveResources({ lowMemory: true }, { AGENT_EVAL_MIN_FREE_MEM: '-5' }).minFreeMb).toBe(3072);
  });
});

describe('saved results', () => {
  it('memory cache counts hits, misses and writes and separates kinds', () => {
    const c = memoryCache();
    expect(c.get('exec', 'k')).toBeUndefined();
    c.set('exec', 'k', { a: 1 });
    expect(c.get('exec', 'k')).toEqual({ a: 1 });
    expect(c.get('reflect', 'k')).toBeUndefined();
    expect(c.stats).toEqual({ hits: 1, misses: 2, writes: 1 });
  });

  it('sqlite cache survives a new connection (that is what a restart is), and forgets what is too old', () => {
    const file = join(dir, 'c.db');
    let now = 1_000_000;
    let db = new Database(file);
    ensureTrainSchema(db);
    sqliteCache(db, { now: () => now }).set('exec', 'k', { v: 1 });
    db.close();
    db = new Database(file);
    ensureTrainSchema(db);
    const c = sqliteCache(db, { now: () => now + 86_400_000, ttlDays: 2 });
    expect(c.get('exec', 'k')).toEqual({ v: 1 });
    const stale = sqliteCache(db, { now: () => now + 3 * 86_400_000, ttlDays: 2 });
    expect(stale.get('exec', 'k')).toBeUndefined();
    db.prepare(`UPDATE train_cache SET value = '{broken'`).run();
    expect(c.get('exec', 'k')).toBeUndefined();
    db.close();
  });

  it('a key depends on every part', () => {
    expect(hashKey('a', 1, { x: 1 })).toBe(hashKey('a', 1, { x: 1 }));
    expect(hashKey('a', 1, { x: 1 })).not.toBe(hashKey('a', 1, { x: 2 }));
    expect(hashKey('a', '1')).not.toBe(hashKey('a1'));
  });
});

describe('evaluator: one pool, saved results, guard', () => {
  let project: string;
  const task = (id: string): TrainTask => ({ id, prompt: `p ${id}`, assert: [{ type: 'contains', value: 'OK' }], split: 'train' });
  const target = { kind: 'skill' as const, name: 's', relPath: '.opencode/skills/s/SKILL.md' };
  const out = (text: string) => ({ output: text, tokens: { input: 1, output: 1 }, cost: 0, duration: 1, trace: [] });
  beforeEach(() => {
    project = join(dir, 'project');
    mkdirSync(join(project, '.opencode', 'skills', 's'), { recursive: true });
    writeFileSync(join(project, '.opencode', 'skills', 's', 'SKILL.md'), '# s\n');
  });

  /** Counts how many executions are in flight at once. */
  const tracking = (): { runner: AgentRunner; calls: () => number; peak: () => number } => {
    let calls = 0;
    let live = 0;
    let peak = 0;
    return {
      calls: () => calls,
      peak: () => peak,
      runner: { invoke: async () => { calls++; live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 15)); live--; return out('OK'); } },
    };
  };

  it('--parallel is the real number of agent processes: repeats do not add to it (this was the memory hog)', async () => {
    for (const [parallel, repeats] of [[1, 3], [2, 3]] as const) {
      const t = tracking();
      await runnerEvaluator({ runner: t.runner, projectDir: project, target, parallel, repeats })('doc', [task('a'), task('b'), task('c')]);
      expect(t.calls()).toBe(9);
      expect(t.peak()).toBeLessThanOrEqual(parallel);
    }
  });

  it('reuses what was already done for the same document, task and repeat, and runs only what is new', async () => {
    const cache = memoryCache();
    const t = tracking();
    const ev = runnerEvaluator({ runner: t.runner, projectDir: project, target, repeats: 2, cache });
    await ev('doc v1', [task('a'), task('b')]);
    expect(t.calls()).toBe(4);
    await ev('doc v1', [task('a'), task('b')]);
    expect(t.calls()).toBe(4); // all reused
    await ev('doc v1', [task('a'), task('b'), task('c')]);
    expect(t.calls()).toBe(6); // only the new task
    await ev('doc v2', [task('a')]);
    expect(t.calls()).toBe(8); // a different document is never a hit
  });

  it('a different model, judge context or repeat count is a miss', async () => {
    const cache = memoryCache();
    const t = tracking();
    await runnerEvaluator({ runner: t.runner, projectDir: project, target, repeats: 1, cache, model: 'm1' })('doc', [task('a')]);
    await runnerEvaluator({ runner: t.runner, projectDir: project, target, repeats: 1, cache, model: 'm2' })('doc', [task('a')]);
    await runnerEvaluator({ runner: t.runner, projectDir: project, target, repeats: 1, cache, model: 'm1', cacheContext: { judge: 'other' } })('doc', [task('a')]);
    expect(t.calls()).toBe(3);
    await runnerEvaluator({ runner: t.runner, projectDir: project, target, repeats: 1, cache, model: 'm1' })('doc', [task('a')]);
    expect(t.calls()).toBe(3); // the first one is still saved
  });

  it('does not save a run that could not complete, nor one that failed to start', async () => {
    const cache = memoryCache();
    let mode: 'net' | 'spawn' | 'ok' = 'net';
    const runner: AgentRunner = { invoke: async () => { if (mode === 'net') throw new Error('Transport: socket closed'); if (mode === 'spawn') throw new Error('spawn opencode ENOENT'); return out('OK'); } };
    const ev = runnerEvaluator({ runner, projectDir: project, target, cache, retries: 0 });
    expect((await ev('doc', [task('a')]))[0]!.errored).toBe(true);
    mode = 'spawn';
    expect((await ev('doc', [task('a')]))[0]!.passed).toBe(false);
    mode = 'ok';
    expect((await ev('doc', [task('a')]))[0]!.passed).toBe(true); // both earlier outcomes were forgotten
    expect(cache.stats.writes).toBe(1);
  });

  it('asks the guard before an execution that has to run, not before one that is reused', async () => {
    const cache = memoryCache();
    const t = tracking();
    let asked = 0;
    let rested = 0;
    const guard = { ready: async () => { asked++; }, after: async () => { rested++; }, stats: { waits: 0, waitedMs: 0 } };
    const ev = runnerEvaluator({ runner: t.runner, projectDir: project, target, repeats: 2, cache, guard });
    await ev('doc', [task('a'), task('b')]);
    expect([asked, rested]).toEqual([4, 4]);
    await ev('doc', [task('a'), task('b')]);
    expect([asked, rested]).toEqual([4, 4]);
  });

  it('a run that is stopped half way continues: nothing already done is done again', async () => {
    const cache = memoryCache();
    const t = tracking();
    let admitted = 0;
    const dying = { ready: async () => { if (++admitted > 4) throw new MemoryPressureError('not enough memory'); }, after: async () => undefined, stats: { waits: 0, waitedMs: 0 } };
    const tasks = ['a', 'b', 'c', 'd', 'e', 'f'].map(task);
    await expect(runnerEvaluator({ runner: t.runner, projectDir: project, target, cache, guard: dying })('doc', tasks)).rejects.toThrow(MemoryPressureError);
    const done = t.calls();
    expect(done).toBe(4);
    await runnerEvaluator({ runner: t.runner, projectDir: project, target, cache })('doc', tasks);
    expect(t.calls()).toBe(6); // 4 + the 2 that were missing, never 4 + 6
  });
});

describe('saved optimizer replies', () => {
  const input = (output: string): ReflectInput => ({ doc: 'D', budget: 3, successes: [], failures: [{ task: { id: 't', prompt: 'p', assert: [], split: 'train' }, score: { id: 't', passed: false, score: 0, output, failures: ['missing'] } as TaskScore }] });

  it('asks once for the same document and failures, and again when they differ', async () => {
    let calls = 0;
    const inner = async () => { calls++; return [{ op: 'append' as const, content: 'x' }]; };
    const r = cachedReflector(inner, memoryCache(), 'opt-1');
    await r(input('o1'));
    await r(input('o1'));
    expect(calls).toBe(1);
    await r(input('o2'));
    expect(calls).toBe(2);
  });

  it('does not save an empty answer: it is asked again', async () => {
    let calls = 0;
    const r = cachedReflector(async () => { calls++; return []; }, memoryCache(), 'opt');
    await r(input('o'));
    await r(input('o'));
    expect(calls).toBe(2);
  });

  it('another optimizer is a different key', async () => {
    const cache = memoryCache();
    let calls = 0;
    const inner = async () => { calls++; return [{ op: 'append' as const, content: 'x' }]; };
    await cachedReflector(inner, cache, 'opt-A')(input('o'));
    await cachedReflector(inner, cache, 'opt-B')(input('o'));
    expect(calls).toBe(2);
  });
});

describe('runTrain resumes and can be forced to start over', () => {
  const SKILL = '---\nname: demo\n---\n# Demo\n';
  let project: string;
  let calls: number;
  const runner: AgentRunner = { invoke: async (_p, c) => { calls++; const s = c.skillPath && existsSync(c.skillPath) ? readFileSync(c.skillPath, 'utf-8') : ''; return { output: s.includes('say MAGIC') ? 'MAGIC' : 'no', tokens: { input: 1, output: 1 }, cost: 0, duration: 1, trace: [] }; } };
  let asked = 0;
  const optimizer: LlmClient = { provider: 'f', model: 'f', type: 'f', complete: async () => { asked++; return { text: '{"edits":[{"op":"append","content":"say MAGIC"}]}', provider: 'f', model: 'f', stopReason: 'end', usage: { inputTokens: 0, outputTokens: 0 }, durationMs: 1 } as never; } };
  const opts = () => ({ projectDir: project, target: 'skill:demo', datasets: [join(dir, 'cases.eval.yaml')], steps: 2, batch: 3, repeats: 2, yes: true as const });

  beforeEach(() => {
    calls = 0;
    asked = 0;
    project = join(dir, 'p');
    mkdirSync(join(project, '.opencode', 'skills', 'demo'), { recursive: true });
    writeFileSync(join(project, '.opencode', 'skills', 'demo', 'SKILL.md'), SKILL);
    writeFileSync(join(dir, 'cases.eval.yaml'), ['skill: demo', 'mode: skill', 'test_cases:', ...Array.from({ length: 20 }, (_, i) => `  - id: c${i}\n    prompt: "task ${i}"\n    assert:\n      - type: contains\n        value: "MAGIC"`)].join('\n'));
  });

  it('the same command again repeats nothing it already did', async () => {
    const dbPath = join(dir, 'data', 'e.db');
    const first = await runTrain(opts(), { runner, optimizer, dbPath, log: () => {} });
    const firstCalls = calls;
    const firstAsked = asked;
    expect(firstCalls).toBeGreaterThan(0);
    const second = await runTrain(opts(), { runner, optimizer, dbPath, log: () => {} });
    expect(calls).toBe(firstCalls); // no agent run at all the second time
    expect(asked).toBe(firstAsked); // and the optimizer was not asked again
    expect(second.result!.val).toEqual(first.result!.val);
    expect(second.result!.best).toBe(first.result!.best);
  });

  it('--no-cache runs everything again', async () => {
    const dbPath = join(dir, 'data', 'e.db');
    await runTrain(opts(), { runner, optimizer, dbPath, log: () => {} });
    const firstCalls = calls;
    await runTrain({ ...opts(), cache: false }, { runner, optimizer, dbPath, log: () => {} });
    expect(calls).toBe(firstCalls * 2);
  });

  it('low-memory mode runs one at a time and says so', async () => {
    let live = 0;
    let peak = 0;
    const slow: AgentRunner = { invoke: async (p, c) => { live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 5)); live--; return runner.invoke(p, c); } };
    const lines: string[] = [];
    await runTrain({ ...opts(), steps: 0, parallel: 4, lowMemory: true, minFreeMem: 0, pause: 0 }, { runner: slow, optimizer, dbPath: join(dir, 'data', 'e.db'), log: (l) => lines.push(l) });
    expect(peak).toBe(1);
    expect(lines.join('\n')).toMatch(/resources: low-memory mode: 1 run at a time/);
  });
});

describe('available memory on each platform', () => {
  const LINUX = ['MemTotal:       32828048 kB', 'MemFree:          812340 kB', 'MemAvailable:   21456788 kB', 'Buffers:          412000 kB', 'Cached:         19000000 kB', 'SwapTotal:       2097148 kB'].join('\n');
  const LINUX_OLD = ['MemTotal:       32828048 kB', 'MemFree:          812340 kB', 'Buffers:          412000 kB', 'Cached:         19000000 kB'].join('\n');
  const VMSTAT = ['Mach Virtual Memory Statistics: (page size of 16384 bytes)', 'Pages free:                               12345.', 'Pages active:                            500000.', 'Pages inactive:                          200000.', 'Pages speculative:                         3000.', 'Pages purgeable:                           5000.'].join('\n');

  it('Linux: MemAvailable, not MemFree (the page cache is not "used")', () => {
    expect(parseMeminfoMb(LINUX)).toBe(Math.floor(21456788 / 1024)); // ≈ 20 GB, where MemFree alone would say 0.8 GB
    expect(parseMeminfoMb(LINUX_OLD)).toBe(Math.floor((812340 + 412000 + 19000000) / 1024));
    expect(parseMeminfoMb('nothing useful')).toBeUndefined();
  });

  it('macOS: free + inactive + speculative + purgeable pages × the page size', () => {
    expect(parseVmStatMb(VMSTAT)).toBe(Math.floor((12345 + 200000 + 3000 + 5000) * 16384 / 1048576));
    expect(parseVmStatMb('garbage')).toBeUndefined();
    expect(parseVmStatMb('Mach Virtual Memory Statistics: (page size of 4096 bytes)')).toBeUndefined();
  });

  const readers = (over: Partial<MemoryReaders>): MemoryReaders => ({ platform: 'win32', readFile: () => { throw new Error('no file'); }, run: () => { throw new Error('no command'); }, osFreeMb: () => 1234, ...over });

  it('picks the right source per platform and falls back to what Node reports', () => {
    expect(availableMemoryMb(readers({ platform: 'linux', readFile: () => LINUX }))).toBe(Math.floor(21456788 / 1024));
    expect(availableMemoryMb(readers({ platform: 'darwin', run: () => VMSTAT }))).toBe(Math.floor((12345 + 200000 + 3000 + 5000) * 16384 / 1048576));
    expect(availableMemoryMb(readers({ platform: 'win32' }))).toBe(1234);
    // a platform source that fails or says nothing never breaks the run: it falls back
    expect(availableMemoryMb(readers({ platform: 'linux' }))).toBe(1234);
    expect(availableMemoryMb(readers({ platform: 'linux', readFile: () => 'nothing' }))).toBe(1234);
    expect(availableMemoryMb(readers({ platform: 'darwin' }))).toBe(1234);
    expect(availableMemoryMb(readers({ platform: 'freebsd' }))).toBe(1234);
  });

  it('the real reading on this machine is a sane number', () => {
    const mb = availableMemoryMb();
    expect(Number.isFinite(mb)).toBe(true);
    expect(mb).toBeGreaterThanOrEqual(0);
  });
});
