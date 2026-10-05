import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorMessage, sessionsScope } from '../../../../lib/sessions-server';
import { fixTextStored } from '../../../../../../dist/sessions/service.js';

export const dynamic = 'force-dynamic';

/**
 * POST /api/sessions/fixprompt  body { project, ids?, format: 'prompt' | 'issue', lang?: 'en' | 'pl', minSeverity?, findingIds? }
 * -> { text, problems, omitted, tokens }: a compact, paste-ready prompt for Claude / OpenCode, or an issue description for a tracker.
 * Nothing is sent anywhere; the text is built from the analysis (evidence is secret-masked).
 */
export async function POST(request: NextRequest) {
  let body: { project?: string; ids?: string[]; format?: string; lang?: string; minSeverity?: string; findingIds?: string[] };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const scope = sessionsScope(body.project);
  if (scope instanceof NextResponse) return scope;
  try {
    const sev = body.minSeverity === 'error' || body.minSeverity === 'info' ? body.minSeverity : 'warning';
    const r = await fixTextStored(
      scope.dir,
      scope.key,
      {
        ...(Array.isArray(body.ids) ? { ids: body.ids.map(String) } : {}),
        format: body.format === 'issue' ? 'issue' : 'prompt',
        lang: body.lang === 'pl' ? 'pl' : 'en',
        minSeverity: sev,
        ...(Array.isArray(body.findingIds) ? { findingIds: body.findingIds.map(String).slice(0, 200) } : {}),
      },
      { project: scope.project, ...(scope.atlasConfig ? { atlasConfig: scope.atlasConfig } : {}), ...(scope.thresholds ? { thresholds: scope.thresholds } : {}), ...(scope.expect ? { expect: scope.expect } : {}) },
    );
    return NextResponse.json(r);
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 400 });
  }
}
