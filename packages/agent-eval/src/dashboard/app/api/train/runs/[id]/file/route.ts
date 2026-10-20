import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorText, trainScope, withTrainDb } from '../../../../../../lib/train-server';
import { getRunDetail } from '../../../../../../../../dist/train/review.js';

export const dynamic = 'force-dynamic';

const safe = (s: string): string => s.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || 'document';

/**
 * GET /api/train/runs/<id>/file?project=<path>&kind=trained|report -> the trained document (or the report) as a download.
 * The file stays where the run wrote it; this only hands a copy to the browser, so it can be saved anywhere (also for a read-only
 * project, where nothing can be adopted). Another project's run is a 404.
 */
export async function GET(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const scope = trainScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  const kind = request.nextUrl.searchParams.get('kind') ?? 'trained';
  if (kind !== 'trained' && kind !== 'report') return NextResponse.json({ error: 'kind must be trained or report' }, { status: 400 });
  try {
    const { id } = await ctx.params;
    const detail = withTrainDb((db) => getRunDetail(db, id));
    const norm = (p: string | null): string => (p ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    if (!detail || norm(detail.run.project_path) !== norm(scope.project)) return NextResponse.json({ error: 'Run not found' }, { status: 404 });
    const text = kind === 'trained' ? detail.trained : detail.report;
    if (text === undefined) return NextResponse.json({ error: `The ${kind} file of this run is not on disk any more` }, { status: 404 });
    const name = `${safe(detail.run.target_name)}.${kind === 'trained' ? 'trained' : 'report'}.${safe(detail.run.model ?? 'default-model')}.md`;
    return new NextResponse(text, { headers: { 'content-type': 'text/markdown; charset=utf-8', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store' } });
  } catch (e) {
    return NextResponse.json({ error: errorText(e) }, { status: 500 });
  }
}
