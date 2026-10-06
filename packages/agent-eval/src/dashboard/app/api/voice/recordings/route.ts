import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { readFileSync } from 'node:fs';
import { isInsideProject, isReadOnlyProject } from '../../../../lib/allowed-project';
import { errorMessage, voiceScope, type VoiceScope } from '../../../../lib/voice-server';
import { MAX_RECORDING_BYTES, deleteRecording, listRecordings, recordingPath, saveRecording } from '../../../../../../dist/addons/voice/service.js';

export const dynamic = 'force-dynamic';

function writeBlocked(scope: VoiceScope): NextResponse | null {
  return isInsideProject(scope.specsDir, scope.project) && isReadOnlyProject(scope.project)
    ? NextResponse.json({ error: 'The project is read-only for the dashboard; set an add-on specsDir outside the repository to store recordings here' }, { status: 403 })
    : null;
}

/**
 * Recordings of spoken questions for `audio:` cases — stored in `<specsDir>/recordings/`, only while the add-on is on (403 otherwise).
 * GET    /api/voice/recordings?project=<p>              -> { recordings: [{ name, durationMs, bytes }] }
 * GET    /api/voice/recordings?project=<p>&name=x.wav   -> the WAV (for playback)
 * POST   /api/voice/recordings { project, name, wavBase64, overwrite? }   (16-bit PCM WAV, <= 20 MB, 0.2–120 s; the dashboard converts any audio file / microphone take to it)
 * DELETE /api/voice/recordings?project=<p>&name=x.wav
 */
export function GET(request: NextRequest) {
  const scope = voiceScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  try {
    const name = request.nextUrl.searchParams.get('name');
    if (!name) return NextResponse.json({ recordings: listRecordings(scope.specsDir) });
    const file = recordingPath(scope.specsDir, name);
    if (!file) return NextResponse.json({ error: 'Recording not found' }, { status: 404 });
    return new NextResponse(new Uint8Array(readFileSync(file)), { headers: { 'content-type': 'audio/wav', 'cache-control': 'private, max-age=60', 'x-content-type-options': 'nosniff' } });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 400 });
  }
}

export async function POST(request: NextRequest) {
  let body: { project?: string; name?: string; wavBase64?: string; overwrite?: boolean };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const scope = voiceScope(body.project);
  if (scope instanceof NextResponse) return scope;
  const blocked = writeBlocked(scope);
  if (blocked) return blocked;
  try {
    const b64 = String(body.wavBase64 ?? '');
    if (b64.length > Math.ceil((MAX_RECORDING_BYTES * 4) / 3) + 8) return NextResponse.json({ error: 'The recording is too large' }, { status: 413 });
    const info = saveRecording(scope.specsDir, String(body.name ?? ''), Buffer.from(b64, 'base64'), { overwrite: body.overwrite === true });
    return NextResponse.json({ recording: info }, { status: 201 });
  } catch (e) {
    const msg = errorMessage(e);
    return NextResponse.json({ error: msg }, { status: msg.includes('already exists') ? 409 : 400 });
  }
}

export function DELETE(request: NextRequest) {
  const scope = voiceScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  const blocked = writeBlocked(scope);
  if (blocked) return blocked;
  return deleteRecording(scope.specsDir, request.nextUrl.searchParams.get('name') ?? '') ? NextResponse.json({ removed: true }) : NextResponse.json({ error: 'Recording not found' }, { status: 404 });
}
