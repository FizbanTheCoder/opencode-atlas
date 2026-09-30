import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { buildRunScope } from '../../../lib/project-filter';
import { openDashboardDb } from '../../../lib/db';
import {
  ACTIVE_RUN_SQL,
  SUITE_SQL,
  formatTarget,
  mergeStringLists,
  parseStringList,
} from '../../../lib/suite';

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

interface SuiteRunRow {
  suite: string;
  agent: string;
  skill: string | null;
  parent: string | null;
  mode: string | null;
  command: string | null;
  used_agents: string | null;
  used_skills: string | null;
  used_commands: string | null;
  used_models: string | null;
  status: string;
  timestamp: string;
  total_cost: number;
  total_duration: number;
  caseCount: number;
  casesPassed: number;
}

export function GET(request: NextRequest) {
  const project = request.nextUrl.searchParams.get('project');
  const branch = request.nextUrl.searchParams.get('branch');
  try {
    const db = openDashboardDb({ readonly: true });
    const scope = buildRunScope(project, branch);
    const where = scope.clause
      ? `WHERE ${ACTIVE_RUN_SQL} AND ${scope.clause}`
      : `WHERE ${ACTIVE_RUN_SQL}`;
    const rows = db.prepare(`
      SELECT
        ${SUITE_SQL} as suite,
        agent, skill, parent, mode, command,
        used_agents, used_skills, used_commands, used_models,
        status, timestamp, total_cost, total_duration,
        ${CASE_COUNT_SQL} as caseCount,
        ${CASES_PASSED_SQL} as casesPassed
      FROM runs ${where}
      ORDER BY timestamp DESC
    `).all(...scope.params) as SuiteRunRow[];
    db.close();

    const bySuite = new Map<string, SuiteRunRow[]>();
    for (const row of rows) {
      const list = bySuite.get(row.suite) ?? [];
      list.push(row);
      bySuite.set(row.suite, list);
    }

    const summaries = [...bySuite.entries()]
      .map(([suite, list]) => {
        const newest = list[0]!;
        const totalRuns = list.length;
        const passRuns = list.filter((r) => r.status === 'pass').length;
        const totalCases = list.reduce((s, r) => s + (Number(r.caseCount) || 0), 0);
        const passedCases = list.reduce((s, r) => s + (Number(r.casesPassed) || 0), 0);
        return {
          // `suite` is the grouping key. `agent` is kept as an alias so older
          // clients that still read `agent` see one row per eval file.
          suite,
          agent: suite,
          target: formatTarget(newest),
          mode: newest.mode,
          usedAgents: mergeStringLists(...list.map((r) => parseStringList(r.used_agents))),
          usedSkills: mergeStringLists(...list.map((r) => parseStringList(r.used_skills))),
          usedCommands: mergeStringLists(...list.map((r) => parseStringList(r.used_commands))),
          usedModels: mergeStringLists(...list.map((r) => parseStringList(r.used_models))),
          totalRuns,
          lastStatus: newest.status,
          totalCases,
          passedCases,
          passRate: totalCases > 0 ? passedCases / totalCases : 0,
          runPassRate: passRuns / totalRuns,
          avgCost: list.reduce((s, r) => s + (Number(r.total_cost) || 0), 0) / totalRuns,
          avgDuration: list.reduce((s, r) => s + (Number(r.total_duration) || 0), 0) / totalRuns,
          lastRunAt: newest.timestamp,
        };
      })
      .sort((a, b) => a.suite.localeCompare(b.suite));

    return NextResponse.json(summaries);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
