import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { findProvider, listModels } from 'llm-providers';
import { HttpError, parseProject, parseTool, resolveForTool } from '../lib';

export const dynamic = 'force-dynamic';

/** GET /api/settings/models?tool=&provider=[&project=] — model ids for the role dropdowns. */
export async function GET(request: NextRequest) {
  try {
    const p = request.nextUrl.searchParams;
    const tool = parseTool(p.get('tool'));
    const project = parseProject(p.get('project'));
    const providerId = p.get('provider');
    if (!providerId) throw new HttpError(400, 'provider is required');
    const resolved = resolveForTool(tool, project);
    const provider = findProvider(resolved, providerId);
    const list = await listModels(provider);
    return NextResponse.json(list);
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}
