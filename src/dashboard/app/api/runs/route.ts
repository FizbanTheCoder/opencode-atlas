import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { buildRunScope } from '../../../lib/project-filter';
import { openDashboardDb } from '../../../lib/db';

export function GET(request: NextRequest) {
  const agent = request.nextUrl.searchParams.get('agent');
  const project = request.nextUrl.searchParams.get('project');
  const branch = request.nextUrl.searchParams.get('branch');
  const limit = Number(request.nextUrl.searchParams.get('limit')) || 50;

  try {
    const db = openDashboardDb({ readonly: true });
    let sql = `SELECT run_id as id, agent, eval_spec, description, status, timestamp,
      project, project_path, runner,
      total_input_tokens, total_output_tokens, total_cost, total_duration,
      git_branch, git_commit FROM runs`;
    const params: unknown[] = [];

    const conditions: string[] = [];
    if (agent) {
      conditions.push('agent = ?');
      params.push(agent);
    }
    const scope = buildRunScope(project, branch);
    if (scope.clause) {
      conditions.push(scope.clause);
      params.push(...scope.params);
    }
    if (conditions.length > 0) {
      sql += ' WHERE ' + conditions.join(' AND ');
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
