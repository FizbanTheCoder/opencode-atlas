import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorText, trainScope, withTrainDb } from '../../../../../lib/train-server';
import { collapseDiff } from '../../../../../../../dist/train/diff.js';
import { getRunDetail } from '../../../../../../../dist/train/review.js';

export const dynamic = 'force-dynamic';

/**
 * GET /api/train/runs/<id>?project=<path> -> the run: summary, steps with their gate decisions, the edits, the diff of the trained
 * text against the original (long unchanged stretches collapsed) and the report. Another project's run is a 404.
 */
export async function GET(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const scope = trainScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  try {
    const { id } = await ctx.params;
    const detail = withTrainDb((db) => getRunDetail(db, id));
    const norm = (p: string | null): string => (p ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    if (!detail || norm(detail.run.project_path) !== norm(scope.project)) return NextResponse.json({ error: 'Run not found' }, { status: 404 });
    // the stored original and the trained text are large; the screen needs the diff, the edits and the report
    const { original, trained, diff, ...rest } = detail;
    return NextResponse.json({ ...rest, run: { ...rest.run, config: { ...rest.run.config, original: undefined } }, hasOriginal: original !== undefined, hasTrained: trained !== undefined, diff: collapseDiff(diff, 3) });
  } catch (e) {
    return NextResponse.json({ error: errorText(e) }, { status: 500 });
  }
}
