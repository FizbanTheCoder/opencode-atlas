import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import Database from 'better-sqlite3';
import { buildRunScope } from '../../../lib/project-filter';

const DB_PATH = process.env['AGENT_EVAL_DB'] ?? 'agent-eval.db';

/**
 * Cases in a run, from the meta summary written at run time. Runs recorded
 * before that summary existed fall back to counting test_case rows, which
 * counts repetitions rather than cases.
 */
const CASE_COUNT_SQL = `COALESCE(
  json_extract(meta, '$.caseCount'),
  (SELECT COUNT(*) FROM test_cases tc WHERE tc.run_id = runs.run_id)
)`;

/** Cases that met their pass_threshold, with the same fallback. */
const CASES_PASSED_SQL = `COALESCE(
  json_extract(meta, '$.casesPassed'),
  (SELECT COUNT(*) FROM test_cases tc WHERE tc.run_id = runs.run_id
     AND COALESCE(tc.manual_status, tc.status) = 'pass')
)`;

export function GET(request: NextRequest) {
  const project = request.nextUrl.searchParams.get('project');
  const branch = request.nextUrl.searchParams.get('branch');
  try {
    const db = new Database(DB_PATH, { readonly: true });
    const scope = buildRunScope(project, branch);
    const where = scope.clause ? `WHERE ${scope.clause}` : '';
    // The lastStatus subquery must respect the same scope.
    const lastStatusScope = scope.clause ? `AND ${scope.clause}` : '';
    const summaries = db.prepare(`
      SELECT
        agent,
        COUNT(*) as totalRuns,
        (SELECT status FROM runs r2 WHERE r2.agent = runs.agent ${lastStatusScope} ORDER BY timestamp DESC LIMIT 1) as lastStatus,
        SUM(${CASE_COUNT_SQL}) as totalCases,
        SUM(${CASES_PASSED_SQL}) as passedCases,
        COALESCE(
          CAST(SUM(${CASES_PASSED_SQL}) AS REAL) / NULLIF(SUM(${CASE_COUNT_SQL}), 0),
          0
        ) as passRate,
        AVG(CASE WHEN status = 'pass' THEN 1.0 ELSE 0.0 END) as runPassRate,
        AVG(total_cost) as avgCost,
        AVG(total_duration) as avgDuration,
        MAX(timestamp) as lastRunAt
      FROM runs ${where} GROUP BY agent ORDER BY agent
    `).all(...scope.params, ...scope.params);
    db.close();
    return NextResponse.json(summaries);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
