import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import Database from 'better-sqlite3';

const DB_PATH = process.env['AGENT_EVAL_DB'] ?? 'agent-eval.db';

export function GET(request: NextRequest) {
  const agent = request.nextUrl.searchParams.get('agent');

  try {
    const db = new Database(DB_PATH, { readonly: true });
    let sql = `
      SELECT
        date(started_at) as date,
        AVG(total_tokens_in) as avgTokensIn,
        AVG(total_tokens_out) as avgTokensOut,
        AVG(total_cost) as avgCost,
        AVG(total_duration) as avgDuration,
        AVG(CASE WHEN status = 'pass' THEN 1.0 ELSE 0.0 END) as passRate,
        COUNT(*) as runCount
      FROM runs
    `;
    const params: unknown[] = [];
    if (agent) {
      sql += ' WHERE agent = ?';
      params.push(agent);
    }
    sql += ' GROUP BY date(started_at) ORDER BY date(started_at)';

    const trends = db.prepare(sql).all(...params);
    db.close();
    return NextResponse.json(trends);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
