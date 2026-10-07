import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorMessage, sessionsScope } from '../../../../lib/sessions-server';
import { fetchMissingChildren, findMissingChildren } from '../../../../../../dist/sessions/missing.js';

export const dynamic = 'force-dynamic';

/** GET /api/sessions/fetch-missing?project=<p>  -> { missing: [{ id, parentId, depth }] } (referenced subagent sessions that are not stored) */
export function GET(request: NextRequest) {
  const scope = sessionsScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  try {
    return NextResponse.json({ missing: findMissingChildren(scope.dir, scope.key) });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}

/**
 * POST /api/sessions/fetch-missing  body { project, rootIds?: string[], ids?: string[] }
 * Fetches the missing subagent sessions at every level with the local `opencode export <id>` (read-only) and links them to the
 * session that delegated to them. -> { fetched, failed, remaining }. Only the session store is written.
 */
export async function POST(request: NextRequest) {
  let body: { project?: string; rootIds?: string[]; ids?: string[] };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const scope = sessionsScope(body.project);
  if (scope instanceof NextResponse) return scope;
  try {
    return NextResponse.json(await fetchMissingChildren(scope.dir, scope.key, scope.project, {
      ...(Array.isArray(body.rootIds) ? { rootIds: body.rootIds.map(String) } : {}),
      ...(Array.isArray(body.ids) ? { ids: body.ids.map(String) } : {}),
    }));
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 400 });
  }
}
