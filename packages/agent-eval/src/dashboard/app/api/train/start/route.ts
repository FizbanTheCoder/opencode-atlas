import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { errorText, listTrainJobs, startTrainJob, trainEstimate, trainScope } from '../../../../lib/train-server';
import { buildTrainArgs, type StartRequest } from '../../../../../../dist/train/args.js';

export const dynamic = 'force-dynamic';

/** GET /api/train/start?project=<path> -> { jobs } — runs started from this screen (newest first), with the tail of their log. */
export function GET(request: NextRequest) {
  const scope = trainScope(request.nextUrl.searchParams.get('project'));
  if (scope instanceof NextResponse) return scope;
  return NextResponse.json({ jobs: listTrainJobs(scope.project) });
}

/**
 * POST /api/train/start  body { project, confirm?: boolean, target, dataset, model?, steps?, repeats?, … }
 * Without `confirm` nothing is run: the CLI's `--dry-run` prints what the run would cost and the answer is that text.
 * With `confirm: true` the run starts in the background (this spends tokens) and the job is returned.
 */
export async function POST(request: NextRequest) {
  let body: StartRequest & { project?: string; confirm?: boolean };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const scope = trainScope(body.project);
  if (scope instanceof NextResponse) return scope;
  try {
    const confirm = body.confirm === true;
    const args = buildTrainArgs(body, { project: scope.project, datasetsDir: scope.datasetsDir, confirm });
    if (!confirm) return NextResponse.json({ estimate: await trainEstimate(args) });
    return NextResponse.json({ job: startTrainJob(scope.project, String(body.target), args) });
  } catch (e) {
    return NextResponse.json({ error: errorText(e) }, { status: 400 });
  }
}
