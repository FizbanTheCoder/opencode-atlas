import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { testProvider } from 'llm-providers';
import { HttpError, parseProject, parseTool, resolveForTool } from '../../lib';

export const dynamic = 'force-dynamic';

/** POST /api/settings/providers/test  body: { tool, project?, provider, model? } — one "pong" completion, logged with caller `dashboard`. */
export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as { tool?: string; project?: string; provider?: string; model?: string };
    const tool = parseTool(body.tool ?? null);
    const project = parseProject(body.project ?? null);
    if (!body.provider) throw new HttpError(400, 'provider is required');
    const resolved = resolveForTool(tool, project);
    const result = await testProvider(resolved, body.provider, { ...(body.model ? { model: body.model } : {}), caller: `dashboard (${tool})`, usage: { caller: `dashboard (${tool})`, project } });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
