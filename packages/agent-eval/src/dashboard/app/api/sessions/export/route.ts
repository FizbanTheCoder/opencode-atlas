import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorMessage, sessionsScope } from '../../../../lib/sessions-server';
import { exportSessionsZip } from '../../../../../../dist/sessions/export.js';

export const dynamic = 'force-dynamic';

/**
 * GET /api/sessions/export?project=<p>&ids=a,b[&analysis=0]  -> a ZIP of Markdown files: per main session an overview with the
 * agent -> subagent tree, one file per session of the tree and (unless analysis=0) the analysis. Reads only the session store.
 */
export async function GET(request: NextRequest) {
  const scope = sessionsScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  const ids = (request.nextUrl.searchParams.get('ids') ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  if (ids.length === 0) return NextResponse.json({ error: 'ids is required' }, { status: 400 });
  try {
    const r = await exportSessionsZip(scope.dir, scope.key, ids, {
      project: scope.project,
      withAnalysis: request.nextUrl.searchParams.get('analysis') !== '0',
      ...(scope.atlasConfig ? { atlasConfig: scope.atlasConfig } : {}),
      ...(scope.thresholds ? { thresholds: scope.thresholds } : {}),
      ...(scope.expect ? { expect: scope.expect } : {}),
      ...(scope.prices ? { prices: scope.prices } : {}),
    });
    return new NextResponse(new Uint8Array(r.zip), { headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${r.fileName}"`, 'x-missing-sessions': String(r.missing.length), 'cache-control': 'no-store' } });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 400 });
  }
}
