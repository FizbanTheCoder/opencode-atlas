import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorMessage, voiceScope } from '../../../../lib/voice-server';
import { deleteRun, listRuns } from '../../../../../../dist/addons/voice/store.js';

export const dynamic = 'force-dynamic';

/** GET /api/voice/runs?project=<path> -> { runs } newest first */
export function GET(request: NextRequest) {
  const scope = voiceScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  try {
    return NextResponse.json({ runs: listRuns(scope.env.voiceDir, scope.project) });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}

/** DELETE /api/voice/runs?project=<path>&id=<runId> */
export function DELETE(request: NextRequest) {
  const scope = voiceScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  try {
    const id = request.nextUrl.searchParams.get('id') ?? '';
    return deleteRun(scope.env.voiceDir, scope.project, id) ? NextResponse.json({ removed: id }) : NextResponse.json({ error: 'Run not found' }, { status: 404 });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 400 });
  }
}
