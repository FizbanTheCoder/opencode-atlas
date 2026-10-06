import { existsSync } from 'node:fs';
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorMessage, listJobs, voiceScope } from '../../../../lib/voice-server';
import { listVoiceSpecs } from '../../../../../../dist/addons/voice/service.js';
import { pythonPath } from '../../../../../../dist/addons/voice/providers.js';

export const dynamic = 'force-dynamic';

/** GET /api/voice/status?project=<path> -> { enabled, provider, specsDir, specs, localStackReady, jobs } — 403 when the add-on is off */
export function GET(request: NextRequest) {
  const scope = voiceScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  try {
    const provider = scope.cfg.provider ?? 'local';
    return NextResponse.json({ enabled: true, provider, specsDir: scope.specsDir, specs: listVoiceSpecs(scope.specsDir), localStackReady: provider !== 'local' || existsSync(pythonPath()), jobs: listJobs(scope.project) });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}
