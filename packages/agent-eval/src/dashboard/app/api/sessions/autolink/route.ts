import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorMessage, sessionsScope } from '../../../../lib/sessions-server';
import { autoLinkSubagents } from '../../../../../../dist/sessions/service.js';

export const dynamic = 'force-dynamic';

/**
 * POST /api/sessions/autolink  body { project }
 * Links stored subagent sessions ("... (@agent subagent)") that have no parent to the delegation that started them (any depth).
 * -> { linked, ambiguous, unmatched }; only the session store is touched.
 */
export async function POST(request: NextRequest) {
  let body: { project?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const scope = sessionsScope(body.project);
  if (scope instanceof NextResponse) return scope;
  try {
    return NextResponse.json(autoLinkSubagents(scope.dir, scope.key));
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 400 });
  }
}
