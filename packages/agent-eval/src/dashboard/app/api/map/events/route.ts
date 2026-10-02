import type { NextRequest } from 'next/server';
import { existingAllowedProject } from '../../../../lib/allowed-project';
import { createGraphEventStream } from '../../../../lib/graph-events';

export const dynamic = 'force-dynamic';

/**
 * GET /api/map/events?project=<path> — Server-Sent Events.
 *  event: graph   data: { graph, runtime?, overlayApplied, changedPaths }   (initial + after every rebuild)
 *  event: error   data: { message }
 * Backed by `watchProject` of opencode-atlas (one watcher per project, see lib/atlas-server.ts). The stream keeps only the
 * newest graph for a slow client and serialises each graph once for all clients (lib/graph-events.ts, S15).
 */
export async function GET(request: NextRequest) {
  const rawProject = request.nextUrl.searchParams.get('project');
  const project = rawProject ? existingAllowedProject(rawProject) : null;
  if (!project) {
    return new Response(JSON.stringify({ error: 'Invalid or missing project' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
  }

  return new Response(createGraphEventStream({ project, signal: request.signal }), {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
