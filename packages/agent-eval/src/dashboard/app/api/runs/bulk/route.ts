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
 */
export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      runIds?: unknown;
      action?: unknown;
    };
    const action = body.action;
    if (action !== 'archive' && action !== 'delete') {
      return NextResponse.json({ error: 'action must be archive or delete' }, { status: 400 });
    }
    const runIds = body.runIds;
    if (!Array.isArray(runIds) || runIds.length === 0) {
      return NextResponse.json({ error: 'runIds must be a non-empty array' }, { status: 400 });
    }
    const ids = runIds.filter((id): id is string => typeof id === 'string');
    if (ids.length !== runIds.length) {
      return NextResponse.json({ error: 'runIds must contain only strings' }, { status: 400 });
    }

    const db = openDashboardDb({ readonly: false });
    const result = action === 'archive' ? bulkArchiveRuns(db, ids) : bulkDeleteRuns(db, ids);
    db.close();

    return NextResponse.json({
      action,
      affected: result.affected,
      missing: result.missing,
      count: result.affected.length,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}