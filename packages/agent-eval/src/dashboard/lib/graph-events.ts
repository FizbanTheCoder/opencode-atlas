/**
 * Server-Sent Events stream of graph rebuilds for one project (S15).
 *
 * The first version enqueued every rebuild into every client's stream and serialised the whole graph once per client.
 * With a stalled client (a background tab, a sleeping laptop, a proxy that stopped reading) the stream's internal queue
 * grew without bound — one multi-megabyte graph per file change — and N clients meant N overlays and N JSON.stringify
 * calls per change. Now:
 *  - **latest wins**: while the client is not consuming (`desiredSize <= 0`) only the newest graph is kept and sent on
 *    the next `pull`; older ones are dropped (the client only ever needs the current graph);
 *  - **serialised once**: the SSE text of a (graph, changedPaths) pair is cached in a WeakMap shared by every client of
 *    the project and freed with the graph;
 *  - **ordered**: an overlay that finishes late never overwrites a newer graph that was already sent;
 *  - heartbeats are not queued behind a stalled client.
 */
import type { AtlasGraph } from 'opencode-atlas';
import { subscribeGraph, withRuntime } from './atlas-server';
import type { MapPayload } from './atlas-client';

export interface GraphEventDeps {
  subscribe: typeof subscribeGraph;
  withRuntime: (graph: AtlasGraph, project: string) => Promise<MapPayload>;
}

export interface GraphEventOptions {
  project: string;
  signal?: AbortSignal;
  heartbeatMs?: number;
  deps?: GraphEventDeps;
}

const DEFAULT_HEARTBEAT_MS = 15_000;
const encoder = new TextEncoder();

const textCache = new WeakMap<object, Map<string, Promise<string>>>();

/** SSE `graph` event text for (graph, changedPaths); computed once and shared by all clients of the graph. */
export function graphEventText(graph: AtlasGraph, project: string, changedPaths: string[], overlay: GraphEventDeps['withRuntime'] = withRuntime): Promise<string> {
  let byKey = textCache.get(graph);
  if (!byKey) {
    byKey = new Map();
    textCache.set(graph, byKey);
  }
  const key = `${project}\u0000${changedPaths.join('|')}`;
  let text = byKey.get(key);
  if (!text) {
    text = overlay(graph, project).then((payload) => `event: graph\ndata: ${JSON.stringify({ ...payload, changedPaths })}\n\n`);
    byKey.set(key, text);
    text.catch(() => byKey!.delete(key));
  }
  return text;
}

export function createGraphEventStream(opts: GraphEventOptions): ReadableStream<Uint8Array> {
  const deps: GraphEventDeps = opts.deps ?? { subscribe: subscribeGraph, withRuntime };
  const heartbeatMs = opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  let ctl: ReadableStreamDefaultController<Uint8Array> | undefined;
  let unsubscribe: (() => void) | undefined;
  let heartbeat: NodeJS.Timeout | undefined;
  let closed = false;
  let pending: string | undefined; // newest graph event not yet handed to the consumer
  let issued = 0; // sequence numbers handed out to rebuilds
  let delivered = 0; // newest sequence already sent or parked

  const cleanup = (closeController: boolean): void => {
    if (closed) return;
    closed = true;
    pending = undefined;
    if (heartbeat) clearInterval(heartbeat);
    unsubscribe?.();
    if (closeController) {
      try {
        ctl?.close();
      } catch {
        /* already closed */
      }
    }
  };

  const write = (text: string): void => {
    if (closed || !ctl) return;
    try {
      ctl.enqueue(encoder.encode(text));
    } catch {
      cleanup(false);
    }
  };

  const offerGraph = (seq: number, text: string): void => {
    if (closed || seq < delivered) return; // a newer graph is already out
    delivered = seq;
    if ((ctl?.desiredSize ?? 1) <= 0) {
      pending = text; // consumer is behind: keep only the newest
      return;
    }
    pending = undefined;
    write(text);
  };

  const rebuild = (project: string, graph: AtlasGraph, changedPaths: string[]): void => {
    const seq = ++issued;
    void graphEventText(graph, project, changedPaths, deps.withRuntime).then((text) => offerGraph(seq, text), () => undefined);
  };

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      ctl = controller;
      const { project } = opts;
      const sendError = (message: string): void => write(`event: error\ndata: ${JSON.stringify({ message })}\n\n`);
      if (opts.signal?.aborted) {
        cleanup(true);
        return;
      }
      opts.signal?.addEventListener('abort', () => cleanup(true), { once: true });
      try {
        const sub = await deps.subscribe(
          project,
          (graph, changedPaths) => rebuild(project, graph, changedPaths),
          (err) => sendError(err.message),
        );
        unsubscribe = sub.unsubscribe;
        if (closed) {
          unsubscribe();
          return;
        }
        rebuild(project, sub.graph, []);
      } catch (err) {
        sendError(err instanceof Error ? err.message : String(err));
        cleanup(true);
        return;
      }
      heartbeat = setInterval(() => {
        if (closed || (ctl?.desiredSize ?? 1) <= 0) return; // never queue pings behind a stalled client
        write(`: ping ${Date.now()}\n\n`);
      }, heartbeatMs);
      heartbeat.unref?.();
    },
    pull() {
      if (pending !== undefined && !closed) {
        const text = pending;
        pending = undefined;
        write(text);
      }
    },
    cancel() {
      cleanup(false);
    },
  });
}
