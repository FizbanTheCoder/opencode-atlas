import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorText, trainScope, withTrainDb } from '../../../../lib/train-server';
import { listRunsFor } from '../../../../../../dist/train/review.js';

export const dynamic = 'force-dynamic';

/** GET /api/train/runs?project=<path> -> { runs } — the training runs of this project, newest first (403 when the add-on is off). */
export function GET(request: NextRequest) {
  const scope = trainScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  try {
    return NextResponse.json({ runs: withTrainDb((db) => listRunsFor(db, scope.project)) });
  } catch (e) {
    return NextResponse.json({ error: errorText(e) }, { status: 500 });
  }
}
