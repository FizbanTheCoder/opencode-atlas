import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorText, trainScope, withTrainDb } from '../../../../../lib/train-server';
import { assertDatasetName, listDrafts, updateDraft, type DraftStatus } from '../../../../../../../dist/train/drafts.js';

export const dynamic = 'force-dynamic';

/** GET /api/train/wizard/drafts?project=<path>&dataset=<name> -> { drafts } */
export function GET(request: NextRequest) {
  const scope = trainScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  const dataset = request.nextUrl.searchParams.get('dataset');
  try {
    if (dataset) assertDatasetName(dataset);
    return NextResponse.json({ drafts: withTrainDb((db) => listDrafts(db, scope.project, dataset ?? undefined)) });
  } catch (e) {
    return NextResponse.json({ error: errorText(e) }, { status: 400 });
  }
}

const isAssertion = (a: unknown): a is { type: string } => !!a && typeof a === 'object' && typeof (a as { type?: unknown }).type === 'string';

/**
 * PATCH /api/train/wizard/drafts  body { project, dataset, id, prompt?, assertions?, note?, status?: 'proposed'|'accepted'|'rejected', allowSurfaceOnly? }
 * Edits a draft. Accepting is refused (with the reason) when the checks would let an optimizer pass by writing text instead of doing the task.
 */
export async function PATCH(request: NextRequest) {
  let body: { project?: string; dataset?: string; id?: string; prompt?: unknown; assertions?: unknown; note?: unknown; status?: unknown; allowSurfaceOnly?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const scope = trainScope(body.project);
  if (scope instanceof NextResponse) return scope;
  try {
    const dataset = String(body.dataset ?? '');
    assertDatasetName(dataset);
    if (typeof body.id !== 'string') return NextResponse.json({ error: 'id is required' }, { status: 400 });
    if (body.status !== undefined && body.status !== 'proposed' && body.status !== 'accepted' && body.status !== 'rejected') return NextResponse.json({ error: 'status must be proposed, accepted or rejected' }, { status: 400 });
    if (body.assertions !== undefined && !(Array.isArray(body.assertions) && body.assertions.every(isAssertion))) return NextResponse.json({ error: 'assertions must be a list of objects with a "type"' }, { status: 400 });
    const draft = withTrainDb((db) =>
      updateDraft(db, scope.project, dataset, body.id as string, {
        ...(typeof body.prompt === 'string' ? { prompt: body.prompt } : {}),
        ...(body.assertions !== undefined ? { assertions: body.assertions as never } : {}),
        ...(typeof body.note === 'string' ? { note: body.note.slice(0, 500) } : {}),
        ...(body.status !== undefined ? { status: body.status as DraftStatus } : {}),
        ...(body.allowSurfaceOnly === true ? { allowSurfaceOnly: true } : {}),
      }),
    );
    return NextResponse.json({ draft });
  } catch (e) {
    return NextResponse.json({ error: errorText(e) }, { status: 400 });
  }
}
