import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { isReadOnlyProject } from '../../../../lib/allowed-project';
import { errorText, trainDataDir, trainScope, withTrainDb } from '../../../../lib/train-server';
import { collapseDiff } from '../../../../../../dist/train/diff.js';
import { adoptEdits, buildAdoption, getRunDetail } from '../../../../../../dist/train/review.js';

export const dynamic = 'force-dynamic';

/**
 * POST /api/train/adopt  body { project, runId, editIds: string[], preview?: boolean, force?: boolean }
 * `preview` returns what the file would look like with the ticked edits (a diff) and writes nothing. Without it the ticked edits are
 * written into the project's file: never into a read-only project, never over a file that changed since the run (unless `force`),
 * with a backup of the previous file kept outside the project.
 */
export async function POST(request: NextRequest) {
  let body: { project?: string; runId?: string; editIds?: unknown; preview?: boolean; force?: boolean };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const scope = trainScope(body.project);
  if (scope instanceof NextResponse) return scope;
  if (typeof body.runId !== 'string' || !Array.isArray(body.editIds) || !body.editIds.every((x) => typeof x === 'string')) return NextResponse.json({ error: 'runId and editIds (strings) are required' }, { status: 400 });
  try {
    const detail = withTrainDb((db) => getRunDetail(db, body.runId as string));
    const norm = (p: string | null): string => (p ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    if (!detail || norm(detail.run.project_path) !== norm(scope.project)) return NextResponse.json({ error: 'Run not found' }, { status: 404 });
    const ids = body.editIds as string[];
    if (body.preview === true) {
      const a = buildAdoption(detail, ids);
      return NextResponse.json({ preview: true, applied: a.applied, skipped: a.skipped, stats: a.stats, diff: collapseDiff(a.diff, 3) });
    }
    const readOnly = isReadOnlyProject(scope.project);
    const res = adoptEdits(scope.project, detail, ids, { dataDir: trainDataDir(), readOnly, force: body.force === true });
    return NextResponse.json({ adopted: true, file: res.file, backup: res.backup, applied: res.applied, skipped: res.skipped });
  } catch (e) {
    // every refusal is a plain message the screen shows as it is
    return NextResponse.json({ error: errorText(e) }, { status: 400 });
  }
}
