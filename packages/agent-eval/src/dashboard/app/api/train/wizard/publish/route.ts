import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorText, trainScope, withTrainDb } from '../../../../../lib/train-server';
import { publishDataset } from '../../../../../../../dist/train/drafts.js';

export const dynamic = 'force-dynamic';

/**
 * POST /api/train/wizard/publish  body { project, dataset, kind: 'agent'|'skill', name }
 * Writes the ACCEPTED drafts of the dataset as `<datasets folder>/<dataset>/from-sessions.eval.yaml`, an ordinary eval spec the trainer
 * reads. Nothing is written into the project's own files; the datasets folder is the add-on's (default evals/train).
 */
export async function POST(request: NextRequest) {
  let body: { project?: string; dataset?: string; kind?: string; name?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const scope = trainScope(body.project);
  if (scope instanceof NextResponse) return scope;
  try {
    if (body.kind !== 'agent' && body.kind !== 'skill') return NextResponse.json({ error: 'kind must be agent or skill' }, { status: 400 });
    if (typeof body.name !== 'string' || !/^[A-Za-z0-9][\w.-]*$/.test(body.name)) return NextResponse.json({ error: 'name must be the name of the agent or skill' }, { status: 400 });
    const res = withTrainDb((db) => publishDataset(db, scope.project, scope.datasetsDir, String(body.dataset ?? ''), { kind: body.kind as 'agent' | 'skill', name: body.name as string }));
    return NextResponse.json({ published: true, file: res.file, cases: res.cases });
  } catch (e) {
    return NextResponse.json({ error: errorText(e) }, { status: 400 });
  }
}
