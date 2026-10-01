import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { HttpError, applySettingsUpdate, parseProject, parseTool, settingsPayload, type SettingsUpdate } from '../lib';

export const dynamic = 'force-dynamic';

function fail(err: unknown) {
  if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
  return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
}

/** GET /api/settings/providers?tool=atlas|agent-eval[&project=<allow-listed path>] — resolved settings (keys masked) + doctor findings. */
export async function GET(request: NextRequest) {
  try {
    const p = request.nextUrl.searchParams;
    return NextResponse.json(settingsPayload(parseTool(p.get('tool')), parseProject(p.get('project'))));
  } catch (err) {
    return fail(err);
  }
}

/**
 * PUT /api/settings/providers?tool=&project=  body: { scope: "project"|"user", roles?: { [role]: { provider?, model? } }, providers?: ProviderConfig[] }
 * Writes the tool's project (default) or user YAML and returns the re-resolved settings.
 */
export async function PUT(request: NextRequest) {
  try {
    const p = request.nextUrl.searchParams;
    const tool = parseTool(p.get('tool'));
    const project = parseProject(p.get('project'));
    const body = (await request.json()) as SettingsUpdate;
    const result = applySettingsUpdate(tool, project, body ?? {});
    return NextResponse.json({ ...result, ...settingsPayload(tool, project) });
  } catch (err) {
    return fail(err);
  }
}
