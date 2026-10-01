import type { NextRequest } from 'next/server';
import { existingAllowedProject } from '../../../../lib/allowed-project';
import { subscribeGraph, withRuntime } from '../../../../lib/atlas-server';

export const dynamic = 'force-dynamic';

const HEARTBEAT_MS = 15_000;

/**
 * GET /api/map/events?project=<path> — Server-Sent Events.
 *  event: graph   data: { graph, runtime?, overlayApplied, changedPaths }   (initial + after every rebuild)
 *  event: error   data: { message }
 * Backed by `watchProject` of opencode-atlas (one watcher per project, see lib/atlas-server.ts).
 */
export async function GET(request: NextRequest) {
  const rawProject = request.nextUrl.searchParams.get('project');
  const project = rawProject ? existingAllowedProject(rawProject) : null;
  if (!project) {
    return new Response(JSON.stringify({ error: 'Invalid or missing project' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
  }

  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | undefined;
  let heartbeat: NodeJS.Timeout | undefined;
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          cleanup();
        }
      };
      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (heartbeat) clearInterval(heartbeat);
        unsubscribe?.();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      request.signal.addEventListener('abort', cleanup);
      try {
        const sub = await subscribeGraph(
          project,
          (graph, changedPaths) => {
            void withRuntime(graph, project).then((payload) => send('graph', { ...payload, changedPaths }));
          },
          (err) => send('error', { message: err.message }),
        );
        unsubscribe = sub.unsubscribe;
        if (closed) {
          unsubscribe();
          return;
        }
        send('graph', { ...(await withRuntime(sub.graph, project)), changedPaths: [] });
      } catch (err) {
        send('error', { message: err instanceof Error ? err.message : String(err) });
        cleanup();
        return;
      }
      heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`: ping ${Date.now()}\n\n`));
        } catch {
          cleanup();
        }
      }, HEARTBEAT_MS);
    },
    cancel() {
      closed = true;
      if (heartbeat) clearInterval(heartbeat);
      unsubscribe?.();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
