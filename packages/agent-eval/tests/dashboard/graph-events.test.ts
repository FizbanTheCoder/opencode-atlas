import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { AtlasGraph } from 'opencode-atlas';
import { createGraphEventStream, graphEventText, type GraphEventDeps } from '../../src/dashboard/lib/graph-events.js';
import { loadRuntime } from '../../src/dashboard/lib/atlas-server.js';
import { MAX_JOB_LOG_CHARS, MAX_PENDING_CHARS, appendJobOutput, createJobRecord, toPublicJob } from '../../src/dashboard/lib/run-jobs.js';

const tick = (ms = 0) => new Promise<void>((r) => setTimeout(r, ms));
const graphOf = (n: number): AtlasGraph => ({ marker: n, nodes: [], edges: [], issues: [] }) as unknown as AtlasGraph;

/** Fake watcher registry: the test fires rebuilds by hand. */
function fakeDeps(opts: { overlayDelay?: (n: number) => number } = {}) {
  const listeners = new Set<(g: AtlasGraph, changed: string[]) => void>();
  const unsubscribe = vi.fn();
  const overlayCalls: number[] = [];
  const deps: GraphEventDeps = {
    subscribe: (async (_project: string, onGraph: (g: AtlasGraph, c: string[]) => void) => {
      listeners.add(onGraph);
      return { graph: graphOf(0), unsubscribe: () => { unsubscribe(); listeners.delete(onGraph); } };
    }) as unknown as GraphEventDeps['subscribe'],
    withRuntime: async (graph) => {
      const n = (graph as unknown as { marker: number }).marker;
      overlayCalls.push(n);
      const delay = opts.overlayDelay?.(n) ?? 0;
      if (delay) await tick(delay);
      return { graph, overlayApplied: false } as never;
    },
  };
  const fire = (n: number, changed: string[] = [`f${n}`], graph = graphOf(n)) => { for (const l of [...listeners]) l(graph, changed); return graph; };
  return { deps, fire, unsubscribe, overlayCalls, listeners };
}

/**
 * Pump around a reader: `read(idleMs)` returns what is delivered until the stream is quiet for `idleMs`. The pending
 * `reader.read()` survives between calls — abandoning it would swallow the next chunk.
 */
function pump(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const dec = new TextDecoder();
  let pending: Promise<ReadableStreamReadResult<Uint8Array>> | undefined;
  const state = { closed: false };
  const read = async (idleMs = 25): Promise<string[]> => {
    const out: string[] = [];
    while (!state.closed) {
      pending ??= reader.read();
      const r = await Promise.race([pending, tick(idleMs).then(() => 'idle' as const)]);
      if (r === 'idle') break;
      pending = undefined;
      if (r.done) { state.closed = true; break; }
      out.push(dec.decode(r.value));
    }
    return out;
  };
  return { read, state, cancel: () => reader.cancel() };
}
const markers = (chunks: string[]) => chunks.filter((c) => c.startsWith('event: graph')).map((c) => (JSON.parse(c.split('\ndata: ')[1]!.trim()) as { graph: { marker: number } }).graph.marker);

describe('createGraphEventStream (S15)', () => {
  it('a healthy consumer gets the initial graph and every rebuild, in order', async () => {
    const f = fakeDeps();
    const reader = pump(createGraphEventStream({ project: 'p', deps: f.deps, heartbeatMs: 10_000 }).getReader());
    expect(markers(await reader.read())).toEqual([0]);
    for (const n of [1, 2, 3]) {
      f.fire(n);
      expect(markers(await reader.read())).toEqual([n]);
    }
    await reader.cancel();
    expect(f.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('a stalled consumer never accumulates a backlog: only the newest graph is kept and delivered when it catches up', async () => {
    const f = fakeDeps();
    const reader = pump(createGraphEventStream({ project: 'p', deps: f.deps, heartbeatMs: 10_000 }).getReader());
    await tick(10); // initial graph is enqueued, nobody reads it
    for (let n = 1; n <= 200; n++) {
      f.fire(n);
      await tick(0);
    }
    const chunks = await reader.read();
    // the initial graph already sat in the queue; everything between was dropped; the newest follows
    expect(markers(chunks)).toEqual([0, 200]);
    await reader.cancel();
  });

  it('serialises a graph once for all clients of the project', async () => {
    const f = fakeDeps();
    const a = pump(createGraphEventStream({ project: 'p', deps: f.deps, heartbeatMs: 10_000 }).getReader());
    const b = pump(createGraphEventStream({ project: 'p', deps: f.deps, heartbeatMs: 10_000 }).getReader());
    await Promise.all([a.read(), b.read()]);
    f.overlayCalls.length = 0;
    f.fire(7); // the same graph object goes to both listeners
    const [ca, cb] = await Promise.all([a.read(), b.read()]);
    expect(markers(ca)).toEqual([7]);
    expect(markers(cb)).toEqual([7]);
    expect(f.overlayCalls).toEqual([7]); // overlay + JSON.stringify ran once, not once per client
    await a.cancel();
    await b.cancel();
  });

  it('an overlay that finishes late never overwrites a newer graph that was already sent', async () => {
    const f = fakeDeps({ overlayDelay: (n) => (n === 1 ? 60 : 0) });
    const reader = pump(createGraphEventStream({ project: 'p', deps: f.deps, heartbeatMs: 10_000 }).getReader());
    await reader.read();
    f.fire(1); // slow overlay
    f.fire(2); // fast overlay, finishes first
    const chunks = await reader.read(120);
    expect(markers(chunks)).toEqual([2]);
    await reader.cancel();
  });

  it('abort and cancel unsubscribe exactly once and close the stream; heartbeats are not queued behind a stalled client', async () => {
    const f = fakeDeps();
    const ac = new AbortController();
    const reader = pump(createGraphEventStream({ project: 'p', signal: ac.signal, deps: f.deps, heartbeatMs: 5 }).getReader());
    await tick(80); // initial graph is queued and unread → pings must be skipped
    // idle window (2 ms) < heartbeat (5 ms): once the client reads again pings flow every 5 ms and a longer window would never end
    const chunks = await reader.read(2);
    expect(markers(chunks)).toEqual([0]);
    expect(chunks.filter((c) => c.startsWith(': ping')).length).toBeLessThanOrEqual(1); // ~16 heartbeats were due while it stalled
    ac.abort();
    ac.abort();
    await tick(10);
    expect(f.unsubscribe).toHaveBeenCalledTimes(1);
    await reader.read();
    expect(reader.state.closed).toBe(true);
  });

  it('reports a failing subscription as an error event and closes', async () => {
    const deps: GraphEventDeps = { subscribe: (async () => { throw new Error('boom'); }) as unknown as GraphEventDeps['subscribe'], withRuntime: async (graph) => ({ graph }) as never };
    const reader = pump(createGraphEventStream({ project: 'p', deps }).getReader());
    const chunks = await reader.read();
    expect(chunks.join('')).toContain('event: error\ndata: {"message":"boom"}');
    await reader.read();
    expect(reader.state.closed).toBe(true);
  });

  it('graphEventText is cached per (graph, changedPaths) and does not keep the graph alive (WeakMap)', async () => {
    const calls: number[] = [];
    const overlay = async (graph: AtlasGraph) => { calls.push(1); return { graph, overlayApplied: false } as never; };
    const g = graphOf(1);
    const t1 = await graphEventText(g, 'p', ['a'], overlay);
    const t2 = await graphEventText(g, 'p', ['a'], overlay);
    expect(t1).toBe(t2);
    await graphEventText(g, 'p', ['b'], overlay);
    expect(calls).toHaveLength(2);
  });
});

describe('runtime file cache and job log limits (S15)', () => {
  let dir: string;
  const prev = process.env['ATLAS_RUNTIME_FILE'];
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 's15-')); });
  afterEach(() => {
    if (prev === undefined) delete process.env['ATLAS_RUNTIME_FILE'];
    else process.env['ATLAS_RUNTIME_FILE'] = prev;
    rmSync(dir, { recursive: true, force: true });
  });

  it('loadRuntime re-reads atlas-runtime.json only when mtime or size changed', () => {
    const file = join(dir, 'rt.json');
    process.env['ATLAS_RUNTIME_FILE'] = file;
    writeFileSync(file, JSON.stringify({ version: 1, nodes: { a: {} }, edges: {} }));
    const first = loadRuntime(dir).runtime;
    expect(first?.nodes).toHaveProperty('a');
    expect(loadRuntime(dir).runtime).toBe(first); // same parsed object: served from the cache
    writeFileSync(file, JSON.stringify({ version: 1, nodes: { a: {}, b: {} }, edges: {} }));
    const second = loadRuntime(dir).runtime;
    expect(second).not.toBe(first);
    expect(second?.nodes).toHaveProperty('b');
    rmSync(file);
    expect(loadRuntime(dir).runtime).toBeUndefined();
  });

  it('a job log keeps only its tail with a visible marker; a never-ending line is cut instead of buffered', () => {
    const job = createJobRecord({ projectPath: dir, evalsDir: dir });
    for (let i = 0; i < 20_000; i++) appendJobOutput(job, `line ${i} ${'x'.repeat(60)}\n`);
    const lastLine = 'line 19999 ' + 'x'.repeat(60) + '\n';
    // every line is "line " + <index> + " " + 60 x + newline: 67 characters besides the digits of the index
    const appended = 20_000 * 67 + [...Array(20_000).keys()].reduce((n, i) => n + String(i).length, 0);
    const pub = toPublicJob(job);
    const marker = pub.log.indexOf(']\n');
    const shown = pub.log.length - marker - 2;
    expect(pub.log.startsWith('[… ')).toBe(true);
    expect(shown).toBeLessThanOrEqual(MAX_JOB_LOG_CHARS); // what the UI sees is bounded
    expect(job.log.length).toBeLessThanOrEqual(MAX_JOB_LOG_CHARS + 50_000); // the stored log is cut back in batches, not once per line
    expect(pub.log.endsWith(lastLine)).toBe(true);
    expect(job.logTruncated).toBeGreaterThan(0);
    // nothing is lost silently: the dropped count in the marker + what is shown = everything that was appended
    expect(Number(/^\[… (\d+) earlier characters dropped/.exec(pub.log)?.[1]) + shown).toBe(appended);
    // short logs are untouched
    const small = createJobRecord({ projectPath: dir, evalsDir: dir });
    appendJobOutput(small, 'hello\nworld\n');
    expect(toPublicJob(small).log).toBe('hello\nworld\n');
    // output without a newline
    const blob = createJobRecord({ projectPath: dir, evalsDir: dir });
    appendJobOutput(blob, 'y'.repeat(MAX_PENDING_CHARS + 10));
    expect(blob.pending).toBe('');
    expect(blob.log.length).toBeGreaterThan(MAX_PENDING_CHARS - 1);
  });
});
