import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorMessage, sessionsScope } from '../../../../lib/sessions-server';
import { compareStored, suggestGroups } from '../../../../../../dist/sessions/service.js';

export const dynamic = 'force-dynamic';

/** GET /api/sessions/compare?project=<path> -> { groups } stored root sessions that look like the same task (suggestions only) */
export function GET(request: NextRequest) {
  const scope = sessionsScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  try {
    return NextResponse.json({ groups: suggestGroups(scope.dir, scope.key) });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}

/**
 * POST /api/sessions/compare  body { project, ids?: string[] } | { project, tags: string[] } | { project, groups: [{ name, ids }] }
 * Columns = sessions (ids), tag groups (tags) or explicit groups. At most 10 root sessions in total. -> { analysis, comparison }
 */
export async function POST(request: NextRequest) {
  let body: { project?: string; ids?: string[]; tags?: string[]; groups?: Array<{ name?: string; ids?: string[] }> };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const scope = sessionsScope(body.project);
  if (scope instanceof NextResponse) return scope;
  try {
    const r = await compareStored(
      scope.dir,
      scope.key,
      {
        ...(Array.isArray(body.ids) ? { ids: body.ids.map(String) } : {}),
        ...(Array.isArray(body.tags) ? { tags: body.tags.map(String) } : {}),
        ...(Array.isArray(body.groups) ? { groups: body.groups.map((g) => ({ ...(g.name ? { name: String(g.name) } : {}), ids: (g.ids ?? []).map(String) })) } : {}),
      },
      { project: scope.project, ...(scope.atlasConfig ? { atlasConfig: scope.atlasConfig } : {}), ...(scope.thresholds ? { thresholds: scope.thresholds } : {}), ...(scope.expect ? { expect: scope.expect } : {}) },
    );
    return NextResponse.json(r);
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 400 });
  }
}
