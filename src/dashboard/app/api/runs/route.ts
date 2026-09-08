import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { buildRunScope } from '../../../lib/project-filter';
import { openDashboardDb } from '../../../lib/db';
import { formatTarget, parseStringList, SUITE_SQL } from '../../../lib/suite';

export function GET(request: NextRequest) {
  const suite = request.nextUrl.searchParams.get('suite');
  const agent = request.nextUrl.searchParams.get('agent');
  const project = request.nextUrl.searchParams.get('project');
  const branch = request.nextUrl.searchParams.get('branch');
  const limit = Number(request.nextUrl.searchParams.get('limit')) || 50;

  try {
    const db = openDashboardDb({ readonly: true });
    // Threshold columns come from `runs.meta`. Runs written before the meta
    // summary existed fall back to counting test_case rows, which counts
    // repetitions rather than cases — close enough for a list column.
    let sql = `SELECT run_id as id, agent, eval_spec, description, status, timestamp,
      project, project_path, runner,
      total_input_tokens, total_output_tokens, total_cost, total_duration,
      git_branch, git_commit,
      ${SUITE_SQL} as suite,
      skill, parent, mode, command,
      used_agents, used_skills, used_commands,
      COALESCE(
        json_extract(meta, '$.passThreshold'),
        json_extract(meta, '$.repeatResults[0].passThreshold')
      ) as pass_threshold,
      COALESCE(
        json_extract(meta, '$.caseCount'),
        (SELECT COUNT(*) FROM test_cases tc WHERE tc.run_id = runs.run_id)
      ) as case_count,
      COALESCE(
        json_extract(meta, '$.casesPassed'),
        (SELECT COUNT(*) FROM test_cases tc WHERE tc.run_id = runs.run_id
           AND COALESCE(tc.manual_status, tc.status) = 'pass')
      ) as cases_passed
      FROM runs`;
    const params: unknown[] = [];

    const conditions: string[] = [];
    if (suite) {
      conditions.push(`${SUITE_SQL} = ?`);
      params.push(suite);
    } else if (agent) {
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

    const runs = (db.prepare(sql).all(...params) as Array<Record<string, unknown>>).map((row) => ({
      ...row,
      usedAgents: parseStringList(row['used_agents']),
      usedSkills: parseStringList(row['used_skills']),
      usedCommands: parseStringList(row['used_commands']),
      target: formatTarget({
        agent: row['agent'] as string | null,
        skill: row['skill'] as string | null,
        command: row['command'] as string | null,
        mode: row['mode'] as string | null,
        parent: row['parent'] as string | null,
      }),
    }));
    db.close();
    return NextResponse.json(runs);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
