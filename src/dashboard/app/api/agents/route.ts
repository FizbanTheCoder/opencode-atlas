import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import Database from 'better-sqlite3';
import { buildRunScope } from '../../../lib/project-filter';

const DB_PATH = process.env['AGENT_EVAL_DB'] ?? 'agent-eval.db';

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
        AVG(CASE WHEN status = 'pass' THEN 1.0 ELSE 0.0 END) as passRate,
        AVG(total_cost) as avgCost,
        AVG(total_duration) as avgDuration,
        MAX(timestamp) as lastRunAt,
        (SELECT status FROM runs r2 WHERE r2.agent = runs.agent ${lastStatusScope} ORDER BY timestamp DESC LIMIT 1) as lastStatus
      FROM runs ${where} GROUP BY agent ORDER BY agent
    `).all(...scope.params, ...scope.params);
    db.close();
    return NextResponse.json(summaries);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
