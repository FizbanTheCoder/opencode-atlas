import { readFileSync } from 'node:fs';
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorMessage, voiceScope } from '../../../../lib/voice-server';
import { audioFile } from '../../../../../../dist/addons/voice/store.js';

export const dynamic = 'force-dynamic';

/**
 * GET /api/voice/audio?project=<path>&run=<runId>&path=inputs/x.wav|replies/y.wav
 * Serves only .wav files inside the `inputs/` or `replies/` folder of a run of an allowlisted project with the add-on on.
 */
export function GET(request: NextRequest) {
  const scope = voiceScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  try {
    const file = audioFile(scope.env.voiceDir, scope.project, request.nextUrl.searchParams.get('run') ?? '', request.nextUrl.searchParams.get('path') ?? '');
    if (!file) return NextResponse.json({ error: 'Audio not found' }, { status: 404 });
    return new NextResponse(new Uint8Array(readFileSync(file)), { headers: { 'content-type': 'audio/wav', 'cache-control': 'private, max-age=300', 'x-content-type-options': 'nosniff' } });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 400 });
  }
}
