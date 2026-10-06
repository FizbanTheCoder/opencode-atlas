import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorMessage, startJob, voiceScope } from '../../../../lib/voice-server';
import { listVoiceSpecs } from '../../../../../../dist/addons/voice/service.js';

export const dynamic = 'force-dynamic';

/**
 * POST /api/voice/run  body { project, spec, judge?: boolean, only?: string[] }
 * Starts a spoken eval in the background (it takes minutes with local models) and returns the job; poll /api/voice/status.
 * `judge: false` skips the model-based content checks (no tokens spent).
 */
export async function POST(request: NextRequest) {
  let body: { project?: string; spec?: string; judge?: boolean; only?: string[] };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const scope = voiceScope(body.project);
  if (scope instanceof NextResponse) return scope;
  try {
    const spec = String(body.spec ?? '');
    if (!listVoiceSpecs(scope.specsDir).includes(spec)) return NextResponse.json({ error: `Unknown spec "${spec.slice(0, 80)}"` }, { status: 400 });
    const only = Array.isArray(body.only) ? body.only.map(String).filter((c) => /^[A-Za-z0-9._-]{1,80}$/.test(c)).slice(0, 50) : undefined;
    return NextResponse.json({ job: startJob({ project: scope.project, spec, judge: body.judge !== false, ...(only?.length ? { only } : {}) }) }, { status: 202 });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 409 });
  }
}
