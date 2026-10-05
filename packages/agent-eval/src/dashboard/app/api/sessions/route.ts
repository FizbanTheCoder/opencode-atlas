import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorMessage, sessionsScope } from '../../../lib/sessions-server';
import { importFromOpenCode } from '../../../../../dist/sessions/import-opencode.js';
import { importText } from '../../../../../dist/sessions/service.js';
import { deleteSession, listSessions, putSession } from '../../../../../dist/sessions/store.js';
import { MAX_SESSION_INPUT_CHARS } from '../../../../../dist/sessions/parse.js';

export const dynamic = 'force-dynamic';

/** GET /api/sessions?project=<path> -> { sessions: headers of the stored sessions (roots + children), newest first } */
export function GET(request: NextRequest) {
  const scope = sessionsScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  try {
    return NextResponse.json({ sessions: listSessions(scope.dir, scope.key) });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}

/**
 * POST /api/sessions  body { project, text }          -> imports one exported session (`opencode export` JSON or the TUI markdown)
 *                     body { project, openCodeId }    -> imports via the local `opencode export <id>` (subagent sessions included)
 * Nothing is written into the project itself, only into the session store beside the eval DB.
 */
export async function POST(request: NextRequest) {
  let body: { project?: string; text?: string; openCodeId?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const scope = sessionsScope(body.project);
  if (scope instanceof NextResponse) return scope;
  try {
    if (typeof body.text === 'string') {
      if (body.text.length > MAX_SESSION_INPUT_CHARS) return NextResponse.json({ error: `File too large (limit ${MAX_SESSION_INPUT_CHARS} characters)` }, { status: 413 });
      const { session, replaced } = importText(scope.dir, scope.key, body.text);
      return NextResponse.json({ imported: [{ id: session.id, title: session.title, replaced, warnings: session.warnings }] }, { status: 201 });
    }
    if (typeof body.openCodeId === 'string') {
      const r = await importFromOpenCode(body.openCodeId.trim(), scope.project, { withChildren: true });
      const imported = r.sessions.map((s) => ({ id: s.id, title: s.title, replaced: putSession(scope.dir, scope.key, s).replaced, warnings: s.warnings }));
      return NextResponse.json({ imported, failed: r.failed }, { status: 201 });
    }
    return NextResponse.json({ error: 'Provide "text" (an exported session) or "openCodeId"' }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 400 });
  }
}

/** DELETE /api/sessions?project=<path>&id=<sessionId> */
export function DELETE(request: NextRequest) {
  const scope = sessionsScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  const id = request.nextUrl.searchParams.get('id') ?? '';
  try {
    return deleteSession(scope.dir, scope.key, id) ? NextResponse.json({ removed: id }) : NextResponse.json({ error: 'Session not found' }, { status: 404 });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 400 });
  }
}
