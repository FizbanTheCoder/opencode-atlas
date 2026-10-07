import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { isInsideProject, isReadOnlyProject } from '../../../../lib/allowed-project';
import { errorMessage, voiceScope, type VoiceScope } from '../../../../lib/voice-server';
import { VOICE_SPEC_TEMPLATE, deleteVoiceSpecFile, listVoiceSpecs, readVoiceSpecText, saveVoiceSpecText, validateVoiceSpecText } from '../../../../../../dist/addons/voice/service.js';
import { ASSERTION_TYPES } from '../../../../../../dist/addons/voice/assertions.js';

export const dynamic = 'force-dynamic';

/** Writing into a read-only project is refused (same rule as the eval editor); specs kept outside the repo (`specsDir`) stay writable. */
function writeBlocked(scope: VoiceScope): NextResponse | null {
  if (isInsideProject(scope.specsDir, scope.project) && isReadOnlyProject(scope.project)) {
    return NextResponse.json({ error: 'The project is read-only for the dashboard; set an add-on specsDir outside the repository to edit voice specs here' }, { status: 403 });
  }
  return null;
}

/**
 * Editor of voice specs — exists only while the add-on is on for the project (403 otherwise).
 * GET    /api/voice/specs?project=<p>               -> { specs, template, assertionTypes, specsDir, writable }
 * GET    /api/voice/specs?project=<p>&name=<file>   -> { name, content }
 * POST   /api/voice/specs  { project, name, content, overwrite?, dryRun? }  -> validation result; saves unless dryRun / errors
 * DELETE /api/voice/specs?project=<p>&name=<file>
 */
export function GET(request: NextRequest) {
  const scope = voiceScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  try {
    const name = request.nextUrl.searchParams.get('name');
    if (name) return NextResponse.json({ name, content: readVoiceSpecText(scope.specsDir, name) });
    return NextResponse.json({ specs: listVoiceSpecs(scope.specsDir), template: VOICE_SPEC_TEMPLATE, assertionTypes: ASSERTION_TYPES, specsDir: scope.specsDir, writable: writeBlocked(scope) === null });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 404 });
  }
}

export async function POST(request: NextRequest) {
  let body: { project?: string; name?: string; content?: string; overwrite?: boolean; dryRun?: boolean };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const scope = voiceScope(body.project);
  if (scope instanceof NextResponse) return scope;
  const name = String(body.name ?? '');
  const content = String(body.content ?? '');
  try {
    if (body.dryRun) return NextResponse.json({ ...validateVoiceSpecText(name, content, scope.specsDir), saved: false });
    const blocked = writeBlocked(scope);
    if (blocked) return blocked;
    const r = saveVoiceSpecText(scope.specsDir, name, content, { overwrite: body.overwrite === true });
    return NextResponse.json({ ...r, saved: r.ok }, { status: r.ok ? 200 : r.error?.includes('already exists') ? 409 : 400 });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 400 });
  }
}

export function DELETE(request: NextRequest) {
  const scope = voiceScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  const blocked = writeBlocked(scope);
  if (blocked) return blocked;
  try {
    return deleteVoiceSpecFile(scope.specsDir, request.nextUrl.searchParams.get('name') ?? '') ? NextResponse.json({ removed: true }) : NextResponse.json({ error: 'Spec not found' }, { status: 404 });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 400 });
  }
}
