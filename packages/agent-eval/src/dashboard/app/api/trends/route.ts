import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { buildRunScope } from '../../../lib/project-filter';
import { openDashboardDb } from '../../../lib/db';
import { ACTIVE_RUN_SQL, SUITE_SQL } from '../../../lib/suite';

export function GET(request: NextRequest) {
  const suite = request.nextUrl.searchParams.get('suite');
  const agent = request.nextUrl.searchParams.get('agent');
  const model = request.nextUrl.searchParams.get('model');
  const project = request.nextUrl.searchParams.get('project');
  const branch = request.nextUrl.searchParams.get('branch');

  try {
    const db = openDashboardDb({ readonly: true });
    let sql = `
      SELECT
        date(timestamp) as date,
        AVG(total_input_tokens) as avgTokensIn,
        AVG(total_output_tokens) as avgTokensOut,
        AVG(total_cost) as avgCost,
        AVG(total_duration) as avgDuration,
        AVG(CASE WHEN status = 'pass' THEN 1.0 ELSE 0.0 END) as passRate,
        -- NULL for days where no run recorded a threshold; AVG skips NULLs.
        AVG(COALESCE(
          json_extract(meta, '$.passThreshold'),
          json_extract(meta, '$.repeatResults[0].passThreshold')
        )) as avgPassThreshold,
        COUNT(*) as runCount
      FROM runs
    `;
    const params: unknown[] = [];
    const conditions: string[] = [ACTIVE_RUN_SQL];
    if (suite) {
      conditions.push(`${SUITE_SQL} = ?`);
      params.push(suite);
    } else if (agent) {
      conditions.push('agent = ?');
      params.push(agent);
    }
    if (model) {
      conditions.push(
        `EXISTS (SELECT 1 FROM json_each(COALESCE(NULLIF(TRIM(used_models), ''), '[]')) WHERE json_each.value = ?)`,
      );
      params.push(model);
    }
    const scope = buildRunScope(project, branch);
    if (scope.clause) {
      conditions.push(scope.clause);
      params.push(...scope.params);
    }
    if (conditions.length > 0) {
      sql += ' WHERE ' + conditions.join(' AND ');
    }
    sql += ' GROUP BY date(timestamp) ORDER BY date(timestamp)';

    const trends = db.prepare(sql).all(...params);
    db.close();
    return NextResponse.json(trends);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
