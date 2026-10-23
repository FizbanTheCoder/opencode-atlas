import { NextResponse } from 'next/server';
import { openDashboardDb } from '../../../../lib/db';
import { bulkArchiveRuns, bulkDeleteRuns } from '../../../../lib/run-lifecycle';

/**
 * Apply one lifecycle action to a set of selected runs (#46).
 *
 * POST rather than DELETE because the action is a body field and `DELETE`
 * with a body is awkward for some clients to send. Archive is the cheap
 * reversible action; delete is the destructive one and the UI must confirm it
 * before calling.
 *
 * The work itself lives in `lib/run-lifecycle` alongside `archiveRun` /
 * `deleteRun` so bulk and single-run stay in lockstep; this file only decodes
 * the request and shapes the response.
 *
 * #50: the client sends `{ runIds, jobIds, action }`. One row in the Runs table
 * is one batch that may be many `run_id`s, so a batch id expands to every run it
 * covers. The response reports what was asked for and what was actually touched.
 */
export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      runIds?: unknown;
      jobIds?: unknown;
      action?: unknown;
    };
    const action = body.action;
    if (action !== 'archive' && action !== 'delete') {
      return NextResponse.json({ error: 'action must be archive or delete' }, { status: 400 });
    }
    const runIds = body.runIds ?? [];
    if (!Array.isArray(runIds)) {
      return NextResponse.json({ error: 'runIds must be an array' }, { status: 400 });
    }
    const jobIds = body.jobIds ?? [];
    if (!Array.isArray(jobIds)) {
      return NextResponse.json({ error: 'jobIds must be an array' }, { status: 400 });
    }
    const ids = runIds.filter((id): id is string => typeof id === 'string');
    if (ids.length !== runIds.length) {
      return NextResponse.json({ error: 'runIds must contain only strings' }, { status: 400 });
    }
    const jobs = jobIds.filter((id): id is string => typeof id === 'string');
    if (jobs.length !== jobIds.length) {
      return NextResponse.json({ error: 'jobIds must contain only strings' }, { status: 400 });
    }
    // Both empty is a no-op, never a wildcard — refuse it outright rather than
    // relying on the helper, so a bad request can never reach the writer.
    if (ids.length === 0 && jobs.length === 0) {
      return NextResponse.json(
        { error: 'runIds and jobIds must not both be empty' },
        { status: 400 },
      );
    }

    const db = openDashboardDb({ readonly: false });
    const selection = { runIds: ids, jobIds: jobs };
    const result = action === 'archive' ? bulkArchiveRuns(db, selection) : bulkDeleteRuns(db, selection);
    db.close();

    return NextResponse.json({
      action,
      requestedRunIds: result.requestedRunIds,
      requestedJobIds: result.requestedJobIds,
      expandedRunIds: result.expandedRunIds,
      affected: result.affected,
      missing: result.missing,
      count: result.affected.length,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}