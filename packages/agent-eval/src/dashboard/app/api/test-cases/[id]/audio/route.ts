import { readFileSync } from 'node:fs';
import { NextResponse } from 'next/server';
import { openDashboardDb } from '../../../../../lib/db';
import { evalAudioFile, readEvalAudioMeta } from '../../../../../../../dist/audio/eval-audio-store.js';

export const dynamic = 'force-dynamic';

/**
 * GET /api/test-cases/<id>/audio                 the audio facts of a classic eval case (what was said, what was heard, which files exist)
 * GET /api/test-cases/<id>/audio?kind=input|reply  the stored wav (the sample sent to the agent / the audio the agent answered with)
 * 404 when the case has no audio. The id must be a stored test case; the file name is fixed (no path from the client).
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const db = openDashboardDb({ readonly: true });
    const known = db.prepare('SELECT 1 FROM test_cases WHERE id = ?').get(id);
    db.close();
    if (!known) return NextResponse.json({ error: 'Test case not found' }, { status: 404 });
    const kind = new URL(request.url).searchParams.get('kind');
    if (kind) {
      const file = evalAudioFile(id, kind);
      if (!file) return NextResponse.json({ error: 'Audio not found' }, { status: 404 });
      return new NextResponse(new Uint8Array(readFileSync(file)), { headers: { 'content-type': 'audio/wav', 'cache-control': 'private, max-age=300', 'x-content-type-options': 'nosniff' } });
    }
    const meta = readEvalAudioMeta(id);
    if (!meta) return NextResponse.json({ error: 'No audio for this test case' }, { status: 404 });
    return NextResponse.json(meta);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
