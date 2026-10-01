import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { isTool } from 'llm-providers';
import { usagePayload } from '../settings/lib';

export const dynamic = 'force-dynamic';

/** GET /api/usage?days=7[&tool=atlas|agent-eval] — LLM token/cost totals from the shared usage log, by tool/role/provider/model. */
export async function GET(request: NextRequest) {
  try {
    const p = request.nextUrl.searchParams;
    const toolParam = p.get('tool');
    if (toolParam && !isTool(toolParam)) return NextResponse.json({ error: 'tool must be atlas or agent-eval' }, { status: 400 });
    const days = p.get('days') ? Number(p.get('days')) : 7;
    return NextResponse.json(usagePayload({ days, ...(toolParam && isTool(toolParam) ? { tool: toolParam } : {}) }));
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
