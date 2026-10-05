import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorMessage, sessionsScope } from '../../../../lib/sessions-server';
import { clearTriage, loadTriage, setTriage } from '../../../../../../dist/sessions/triage.js';

export const dynamic = 'force-dynamic';

/** GET /api/sessions/triage?project=<path> -> { entries } the decisions about kinds of finding (per rule / agent / tool) */
export function GET(request: NextRequest) {
  const scope = sessionsScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  return NextResponse.json({ entries: loadTriage(scope.dir, scope.key) });
}

/**
 * POST /api/sessions/triage  body { project, rule, agent?, tool?, status: 'dismissed' | 'accepted', note? }
 * dismissed = false alarm (removed from analyses and eval drafts), accepted = known real problem (kept, marked).
 */
export async function POST(request: NextRequest) {
  let body: { project?: string; rule?: string; agent?: string; tool?: string; status?: string; note?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const scope = sessionsScope(body.project);
  if (scope instanceof NextResponse) return scope;
  try {
    const entry = setTriage(scope.dir, scope.key, {
      rule: String(body.rule ?? ''),
      status: body.status as 'dismissed' | 'accepted',
      ...(body.agent ? { agent: String(body.agent) } : {}),
      ...(body.tool ? { tool: String(body.tool) } : {}),
      ...(body.note ? { note: String(body.note) } : {}),
    });
    return NextResponse.json({ entry }, { status: 201 });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 400 });
  }
}

/** DELETE /api/sessions/triage?project=<path>&key=<rule|agent|tool> */
export function DELETE(request: NextRequest) {
  const scope = sessionsScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  const key = request.nextUrl.searchParams.get('key') ?? '';
  return clearTriage(scope.dir, scope.key, key) ? NextResponse.json({ cleared: key }) : NextResponse.json({ error: 'No such decision' }, { status: 404 });
}
