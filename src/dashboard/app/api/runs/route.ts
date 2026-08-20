import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import Database from 'better-sqlite3';

const DB_PATH = process.env['AGENT_EVAL_DB'] ?? 'agent-eval.db';

export function GET(request: NextRequest) {
  const agent = request.nextUrl.searchParams.get('agent');
  const limit = Number(request.nextUrl.searchParams.get('limit')) || 50;

  try {
    const db = new Database(DB_PATH, { readonly: true });
    let sql = `SELECT run_id as id, agent, eval_spec, status, timestamp,
      total_input_tokens, total_output_tokens, total_cost, total_duration,
      git_branch, git_commit FROM runs`;
    const params: unknown[] = [];

    if (agent) {
      sql += ' WHERE agent = ?';
      params.push(agent);
    }
    sql += ' ORDER BY timestamp DESC LIMIT ?';
    params.push(limit);

    const runs = db.prepare(sql).all(...params);
    db.close();
    return NextResponse.json(runs);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
