import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorText, storedRootSessions, trainScope, withTrainDb } from '../../../../../lib/train-server';
import { listDrafts } from '../../../../../../../dist/train/drafts.js';
import { extractCandidates } from '../../../../../../../dist/train/wizard.js';

export const dynamic = 'force-dynamic';

const MAX_CANDIDATES = 100;

/**
 * GET /api/train/wizard/candidates?project=<path>&dataset=<name> -> { sessions, candidates, drafts }
 * The tasks that can be made from the sessions stored for the project (import them on the Sessions page), most worth a look first.
 * Nothing leaves the machine here: it only reads what is already stored.
 */
export function GET(request: NextRequest) {
  const scope = trainScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  const dataset = request.nextUrl.searchParams.get('dataset') ?? '';
  try {
    const sessions = storedRootSessions(scope.project);
    const all = extractCandidates(sessions);
    const drafts = dataset ? withTrainDb((db) => listDrafts(db, scope.project, dataset)) : [];
    const drafted = new Set(drafts.map((d) => d.id));
    return NextResponse.json({ sessions: sessions.length, total: all.length, candidates: all.slice(0, MAX_CANDIDATES).map((c) => ({ ...c, drafted: drafted.has(c.id) })), drafts });
  } catch (e) {
    return NextResponse.json({ error: errorText(e) }, { status: 500 });
  }
}
