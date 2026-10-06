import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorMessage, sessionsScope } from '../../../../lib/sessions-server';
import { importSet } from '../../../../../../dist/sessions/set.js';

export const dynamic = 'force-dynamic';

/**
 * POST /api/sessions/batch  body { project, files: [{ name, text }], setName? }
 * Imports a whole set of session exports at once (a main session and its subagent sessions, any order) and rebuilds the tree:
 * from the child ids in the exports, `parentID`, and title + delegation time. -> { imported, failed, tag?, link, tree, loose }
 * Only the session store is written.
 */
export async function POST(request: NextRequest) {
  let body: { project?: string; files?: Array<{ name?: string; text?: string }>; setName?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const scope = sessionsScope(body.project);
  if (scope instanceof NextResponse) return scope;
  const files = (body.files ?? []).filter((f): f is { name: string; text: string } => typeof f?.text === 'string').map((f) => ({ name: String(f.name ?? 'file').slice(0, 200), text: f.text }));
  try {
    return NextResponse.json(importSet(scope.dir, scope.key, files, typeof body.setName === 'string' && body.setName.trim() ? { setName: body.setName.trim().slice(0, 60) } : {}), { status: 201 });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 400 });
  }
}
