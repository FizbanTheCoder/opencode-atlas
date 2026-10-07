import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorMessage, sessionsScope } from '../../../../lib/sessions-server';
import { analyzeStored } from '../../../../../../dist/sessions/service.js';

export const dynamic = 'force-dynamic';

/** POST /api/sessions/analyze  body { project, ids?: string[] (1-10 root sessions; default the newest roots) } -> { analysis, warning? } */
export async function POST(request: NextRequest) {
  let body: { project?: string; ids?: string[] };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const scope = sessionsScope(body.project);
  if (scope instanceof NextResponse) return scope;
  try {
    const { analysis, warning } = await analyzeStored(scope.dir, scope.key, {
      project: scope.project,
      ...(Array.isArray(body.ids) ? { ids: body.ids.map(String) } : {}),
      ...(scope.atlasConfig ? { atlasConfig: scope.atlasConfig } : {}),
      ...(scope.thresholds ? { thresholds: scope.thresholds } : {}),
      ...(scope.expect ? { expect: scope.expect } : {}),
      ...(scope.prices ? { prices: scope.prices } : {}),
    });
    return NextResponse.json({ analysis, ...(warning ? { warning } : {}) });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 400 });
  }
}
