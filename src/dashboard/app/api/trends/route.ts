import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import Database from 'better-sqlite3';
import { projectFilter } from '../../../lib/project-filter';

const DB_PATH = process.env['AGENT_EVAL_DB'] ?? 'agent-eval.db';

export function GET(request: NextRequest) {
  const agent = request.nextUrl.searchParams.get('agent');
  const project = request.nextUrl.searchParams.get('project');

  try {
    const db = new Database(DB_PATH, { readonly: true });
    let sql = `
      SELECT
        date(timestamp) as date,
        AVG(total_input_tokens) as avgTokensIn,
        AVG(total_output_tokens) as avgTokensOut,
        AVG(total_cost) as avgCost,
        AVG(total_duration) as avgDuration,
        AVG(CASE WHEN status = 'pass' THEN 1.0 ELSE 0.0 END) as passRate,
        COUNT(*) as runCount
      FROM runs
    `;
    const params: unknown[] = [];
    const conditions: string[] = [];
    if (agent) {
      conditions.push('agent = ?');
      params.push(agent);
    }
    const pf = projectFilter(project);
    if (pf.clause) {
      conditions.push(pf.clause);
      params.push(...pf.params);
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
