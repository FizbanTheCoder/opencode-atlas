import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { openDashboardDb } from '../../../../lib/db';
import { queryCompareBatches } from '../../../../lib/compare-batches';
import {
  buildRunsListWhere,
  MAX_RUNS_LIMIT,
  parseRunsListSearchParams,
} from '../../../../lib/runs-query';

/**
 * GET /api/compare/batches -> { batches, total }
 *
 * One entry per *batch* — one Run-tab invocation — not one per row (#50).
 * A 20-spec invocation is a single entry whose `runIds` holds all 20 runs.
 *
 * Runs with `job_id IS NULL` predate batching; each is its own entry keyed by
 * `run_id` so old history stays comparable.
 *
 * Only the *scope* filters (project / branch / archived) are honoured. List-only
 * filters (q, status, suite, agent, ...) are deliberately dropped: a batch is a
 * set of specs, and filtering out any one of its runs would shrink the batch to
 * a partial and therefore false comparison.
 */
export function GET(request: NextRequest) {
  try {
    const query = parseRunsListSearchParams(request.nextUrl.searchParams);
    const raw = Number(request.nextUrl.searchParams.get('limit'));
    const limit = Number.isFinite(raw) && raw >= 1 ? Math.min(Math.floor(raw), MAX_RUNS_LIMIT) : MAX_RUNS_LIMIT;
    const scope = { project: query.project, branch: query.branch, archived: query.archived };

    const db = openDashboardDb({ readonly: true });
    // `buildRunsListWhere` takes the full RunsListQuery shape and returns "" for
    // every filter this route deliberately does not honour — a batch is a set of
    // specs, so filtering one of its runs out would make the comparison partial.
    // Passing the whole parsed query (not a 3-field subset) is what satisfies its
    // type; the extra fields are inert by construction.
    const batches = queryCompareBatches(db, query, buildRunsListWhere, limit);
    db.close();
    return NextResponse.json({ batches, total: batches.length });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}