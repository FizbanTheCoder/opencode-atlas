import { NextResponse } from 'next/server';
import Database from 'better-sqlite3';

const DB_PATH = process.env['AGENT_EVAL_DB'] ?? 'agent-eval.db';

export function GET() {
  try {
    const db = new Database(DB_PATH, { readonly: true });
    const summaries = db.prepare(`
      SELECT
        agent,
        COUNT(*) as totalRuns,
        AVG(CASE WHEN status = 'pass' THEN 1.0 ELSE 0.0 END) as passRate,
        AVG(total_cost) as avgCost,
        AVG(total_duration) as avgDuration,
        MAX(started_at) as lastRunAt,
        (SELECT status FROM runs r2 WHERE r2.agent = runs.agent ORDER BY started_at DESC LIMIT 1) as lastStatus
      FROM runs GROUP BY agent ORDER BY agent
    `).all();
    db.close();
    return NextResponse.json(summaries);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
