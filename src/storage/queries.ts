import type BetterSqlite3 from 'better-sqlite3';
import { ACTIVE_RUN_SQL, SUITE_EXPR } from './database.js';
import { mergeStringLists, parseStringList } from './json-list.js';
import { formatDeclaredTarget } from '../eval/suite.js';

/** A single data point in a time-series trend. */
export interface TrendPoint {
  date: string;
  passRate: number;
  avgDuration: number;
  avgCost: number;
  runCount: number;
}

/** Aggregated summary for a single agent (legacy grouping). */
export interface AgentSummary {
  agent: string;
  totalRuns: number;
  passCount: number;
  failCount: number;
  errorCount: number;
  passRate: number;
  avgDuration: number;
  avgCost: number;
  totalTokensInput: number;
  totalTokensOutput: number;
}

/** Aggregated summary for one eval suite (YAML file). */
export interface SuiteSummary {
  suite: string;
  totalRuns: number;
  passCount: number;
  failCount: number;
  errorCount: number;
  passRate: number;
  avgDuration: number;
  avgCost: number;
  totalTokensInput: number;
  totalTokensOutput: number;
}

export interface TrendFilter {
  agent?: string;
  suite?: string;
  /** Distinct model id stored in `used_models` (e.g. `opencode/gpt-5.5`). */
  model?: string;
}

/**
 * Get daily trend data, optionally filtered by suite (eval file), agent, or model.
 * Returns one TrendPoint per day ordered chronologically.
 */
export function getTrends(db: BetterSqlite3.Database, filter?: string | TrendFilter): TrendPoint[] {
  const opts: TrendFilter = typeof filter === 'string' ? { agent: filter } : (filter ?? {});
  const conditions: string[] = [];
  const params: Record<string, unknown> = {};
  conditions.push(ACTIVE_RUN_SQL);
  if (opts.suite) {
    conditions.push(`${SUITE_EXPR} = @suite`);
    params['suite'] = opts.suite;
  } else if (opts.agent) {
    conditions.push('agent = @agent');
    params['agent'] = opts.agent;
  }
  if (opts.model) {
    conditions.push(
      `EXISTS (SELECT 1 FROM json_each(COALESCE(NULLIF(TRIM(used_models), ''), '[]')) WHERE json_each.value = @model)`,
    );
    params['model'] = opts.model;
  }
  const where = `WHERE ${conditions.join(' AND ')}`;

  const sql = `
    SELECT
      DATE(timestamp) AS date,
      ROUND(SUM(CASE WHEN status = 'pass' THEN 1.0 ELSE 0.0 END) / COUNT(*) * 100, 2) AS passRate,
      ROUND(AVG(total_duration), 2) AS avgDuration,
      ROUND(AVG(total_cost), 6) AS avgCost,
      COUNT(*) AS runCount
    FROM runs
    ${where}
    GROUP BY DATE(timestamp)
    ORDER BY date ASC
  `;

  return db.prepare(sql).all(params) as TrendPoint[];
}

/**
 * Get aggregated summaries grouped by agent.
 * Returns one AgentSummary per distinct agent, ordered by total runs descending.
 */
export function getAgentSummaries(db: BetterSqlite3.Database): AgentSummary[] {
  const sql = `
    SELECT
      agent,
      COUNT(*) AS totalRuns,
      SUM(CASE WHEN status = 'pass' THEN 1 ELSE 0 END) AS passCount,
      SUM(CASE WHEN status = 'fail' THEN 1 ELSE 0 END) AS failCount,
      SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS errorCount,
      ROUND(SUM(CASE WHEN status = 'pass' THEN 1.0 ELSE 0.0 END) / COUNT(*) * 100, 2) AS passRate,
      ROUND(AVG(total_duration), 2) AS avgDuration,
      ROUND(AVG(total_cost), 6) AS avgCost,
      SUM(total_input_tokens) AS totalTokensInput,
      SUM(total_output_tokens) AS totalTokensOutput
    FROM runs
    WHERE ${ACTIVE_RUN_SQL}
    GROUP BY agent
    ORDER BY totalRuns DESC
  `;

  return db.prepare(sql).all() as AgentSummary[];
}

/**
 * Get aggregated summaries grouped by eval suite (YAML file stem).
 * Older rows without `suite` fall back to `eval_spec`.
 */
export function getSuiteSummaries(db: BetterSqlite3.Database): SuiteSummary[] {
  const sql = `
    SELECT
      ${SUITE_EXPR} AS suite,
      COUNT(*) AS totalRuns,
      SUM(CASE WHEN status = 'pass' THEN 1 ELSE 0 END) AS passCount,
      SUM(CASE WHEN status = 'fail' THEN 1 ELSE 0 END) AS failCount,
      SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS errorCount,
      ROUND(SUM(CASE WHEN status = 'pass' THEN 1.0 ELSE 0.0 END) / COUNT(*) * 100, 2) AS passRate,
      ROUND(AVG(total_duration), 2) AS avgDuration,
      ROUND(AVG(total_cost), 6) AS avgCost,
      SUM(total_input_tokens) AS totalTokensInput,
      SUM(total_output_tokens) AS totalTokensOutput
    FROM runs
    WHERE ${ACTIVE_RUN_SQL}
    GROUP BY ${SUITE_EXPR}
    ORDER BY totalRuns DESC
  `;

  return db.prepare(sql).all() as SuiteSummary[];
}

export interface SuiteDashboardRow {
  suite: string;
  totalRuns: number;
  passRate: number;
  runPassRate: number;
  totalCases: number;
  passedCases: number;
  avgCost: number;
  avgDuration: number;
  lastRunAt: string | null;
  lastStatus: string | null;
  target: string;
  mode: string | null;
  usedAgents: string[];
  usedSkills: string[];
  usedCommands: string[];
  usedModels: string[];
}

interface RawSuiteRun {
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

/** Fold per-run rows into one dashboard summary per eval suite. */
export function aggregateSuiteDashboard(rows: RawSuiteRun[]): SuiteDashboardRow[] {
  const bySuite = new Map<string, RawSuiteRun[]>();
  for (const row of rows) {
    const list = bySuite.get(row.suite) ?? [];
    list.push(row);
    bySuite.set(row.suite, list);
  }

  const out: SuiteDashboardRow[] = [];
  for (const [suite, list] of bySuite) {
    const newest = list.reduce((a, b) => (a.timestamp > b.timestamp ? a : b));
    const totalRuns = list.length;
    const passRuns = list.filter((r) => r.status === 'pass').length;
    const totalCases = list.reduce((s, r) => s + (Number(r.caseCount) || 0), 0);
    const passedCases = list.reduce((s, r) => s + (Number(r.casesPassed) || 0), 0);
    const avgCost = list.reduce((s, r) => s + (Number(r.total_cost) || 0), 0) / totalRuns;
    const avgDuration = list.reduce((s, r) => s + (Number(r.total_duration) || 0), 0) / totalRuns;
    out.push({
      suite,
      totalRuns,
      passRate: totalCases > 0 ? passedCases / totalCases : 0,
      runPassRate: passRuns / totalRuns,
      totalCases,
      passedCases,
      avgCost,
      avgDuration,
      lastRunAt: newest.timestamp,
      lastStatus: newest.status,
      target: formatDeclaredTarget({
        agent: newest.agent === 'unknown' ? undefined : newest.agent,
        skill: newest.skill ?? undefined,
        command: newest.command ?? undefined,
        mode: (newest.mode as 'standalone' | 'subagent' | 'skill' | 'command' | undefined) ?? undefined,
        parent: newest.parent ?? undefined,
      }),
      mode: newest.mode,
      usedAgents: mergeStringLists(...list.map((r) => parseStringList(r.used_agents))),
      usedSkills: mergeStringLists(...list.map((r) => parseStringList(r.used_skills))),
      usedCommands: mergeStringLists(...list.map((r) => parseStringList(r.used_commands))),
      usedModels: mergeStringLists(...list.map((r) => parseStringList(r.used_models))),
    });
  }
  out.sort((a, b) => a.suite.localeCompare(b.suite));
  return out;
}
