import type Database from 'better-sqlite3';
import { buildRunScope } from './project-filter';
import { ACTIVE_RUN_SQL, ARCHIVED_RUN_SQL, formatTarget, parseStringList, SUITE_SQL } from './suite';

export const DEFAULT_RUNS_LIMIT = 50;
export const MAX_RUNS_LIMIT = 200;
export const RUN_STATUSES = ['pass', 'fail', 'error'] as const;

export type RunStatus = (typeof RUN_STATUSES)[number];

export interface RunsListQuery {
  suite: string;
  status: string;
  runner: string;
  agent: string;
  skill: string;
  command: string;
  model: string;
  q: string;
  project: string;
  branch: string;
  page: number;
  limit: number;
  /** Column to sort by. Only keys of SORT_COLUMNS are honoured. */
  sort: string;
  /** 'asc' or 'desc'; anything else falls back to 'desc'. */
  dir: string;
  /** When true, list archived runs only. Default is active runs only. */
  archived: boolean;
}

/**
 * Allow-list mapping a public sort key to its SQL expression. `ORDER BY`
 * cannot be parameterised, so the column name must come from this constant
 * map and never from user input — anything else is ignored (SQL injection).
 */
const SORT_COLUMNS: Record<string, string> = {
  timestamp: 'timestamp',
  duration: 'total_duration',
  cost: 'total_cost',
  status: 'status',
  tokens: '(total_input_tokens + total_output_tokens)',
};
const DEFAULT_SORT = 'timestamp';

export interface RunsListFacets {
  suites: string[];
  statuses: string[];
  runners: string[];
  agents: string[];
  skills: string[];
  commands: string[];
  models: string[];
}

export interface RunsListResponse {
  runs: Record<string, unknown>[];
  total: number;
  limit: number;
  offset: number;
  page: number;
  pageCount: number;
  filters: RunsListFacets;
}

function trimParam(value: string | null | undefined): string {
  return (value ?? '').trim();
}

function parsePositiveInt(value: string | null, fallback: number, max?: number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return fallback;
  const floored = Math.floor(n);
  return max != null ? Math.min(max, floored) : floored;
}

/** Escape LIKE wildcards so a search for `foo_bar` is literal. */
export function likeContains(value: string): string {
  return `%${value.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_')}%`;
}

export function parseRunsListSearchParams(
  params: Pick<URLSearchParams, 'get'>,
): RunsListQuery {
  const status = trimParam(params.get('status')).toLowerCase();
  return {
    suite: trimParam(params.get('suite')),
    status: (RUN_STATUSES as readonly string[]).includes(status) ? status : '',
    runner: trimParam(params.get('runner')),
    agent: trimParam(params.get('agent')),
    skill: trimParam(params.get('skill')),
    command: trimParam(params.get('command')),
    model: trimParam(params.get('model')),
    q: trimParam(params.get('q')),
    project: trimParam(params.get('project')),
    branch: trimParam(params.get('branch')),
    page: parsePositiveInt(params.get('page'), 1),
    limit: parsePositiveInt(params.get('limit'), DEFAULT_RUNS_LIMIT, MAX_RUNS_LIMIT),
    sort: trimParam(params.get('sort')),
    dir: trimParam(params.get('dir')).toLowerCase() === 'asc' ? 'asc' : 'desc',
    archived: ['1', 'true', 'yes'].includes(trimParam(params.get('archived')).toLowerCase()),
  };
}

function jsonArrayContains(column: string): string {
  return `EXISTS (SELECT 1 FROM json_each(COALESCE(NULLIF(TRIM(${column}), ''), '[]')) WHERE json_each.value = ?)`;
}

function andJoin(parts: string[]): string {
  return parts.filter(Boolean).join(' AND ');
}

/** WHERE fragment for list filters. Scope (project/branch) is always included. */
export function buildRunsListWhere(
  query: Pick<
    RunsListQuery,
    'suite' | 'status' | 'runner' | 'agent' | 'skill' | 'command' | 'model' | 'q' | 'project' | 'branch' | 'archived'
  >,
  opts: { includeFilters?: boolean } = {},
): { clause: string; params: unknown[] } {
  const includeFilters = opts.includeFilters !== false;
  const conditions: string[] = [];
  const params: unknown[] = [];

  conditions.push(query.archived ? ARCHIVED_RUN_SQL : ACTIVE_RUN_SQL);

  const scope = buildRunScope(query.project, query.branch);
  if (scope.clause) {
    conditions.push(scope.clause);
    params.push(...scope.params);
  }

  if (!includeFilters) {
    return { clause: andJoin(conditions), params };
  }

  if (query.suite) {
    conditions.push(`${SUITE_SQL} = ?`);
    params.push(query.suite);
  }
  if (query.status) {
    conditions.push('status = ?');
    params.push(query.status);
  }
  if (query.runner) {
    conditions.push('runner = ?');
    params.push(query.runner);
  }
  if (query.agent) {
    conditions.push(`(agent = ? OR ${jsonArrayContains('used_agents')})`);
    params.push(query.agent, query.agent);
  }
  if (query.skill) {
    conditions.push(`(skill = ? OR ${jsonArrayContains('used_skills')})`);
    params.push(query.skill, query.skill);
  }
  if (query.command) {
    conditions.push(`(command = ? OR ${jsonArrayContains('used_commands')})`);
    params.push(query.command, query.command);
  }
  if (query.model) {
    conditions.push(jsonArrayContains('used_models'));
    params.push(query.model);
  }
  if (query.q) {
    const like = likeContains(query.q);
    conditions.push(
      `(${SUITE_SQL} LIKE ? ESCAPE '\\' OR IFNULL(eval_spec, '') LIKE ? ESCAPE '\\' OR IFNULL(description, '') LIKE ? ESCAPE '\\' OR run_id LIKE ? ESCAPE '\\' OR IFNULL(agent, '') LIKE ? ESCAPE '\\' OR IFNULL(skill, '') LIKE ? ESCAPE '\\' OR IFNULL(command, '') LIKE ? ESCAPE '\\' OR IFNULL(git_branch, '') LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM json_each(COALESCE(NULLIF(TRIM(used_models), ''), '[]')) WHERE json_each.value LIKE ? ESCAPE '\\'))`,
    );
    params.push(like, like, like, like, like, like, like, like, like);
  }

  return { clause: andJoin(conditions), params };
}

function whereSql(clause: string): string {
  return clause ? `WHERE ${clause}` : '';
}

function distinctValues(
  db: Database.Database,
  sql: string,
  params: unknown[],
): string[] {
  return (db.prepare(sql).all(...params) as Array<{ v: unknown }>)
    .map((row) => (typeof row.v === 'string' ? row.v.trim() : ''))
    .filter(Boolean);
}

function distinctNames(
  db: Database.Database,
  declaredCol: string,
  usedCol: string,
  scope: { clause: string; params: unknown[] },
): string[] {
  const declaredExtra = `${declaredCol} IS NOT NULL AND TRIM(${declaredCol}) != '' AND ${declaredCol} != 'unknown'`;
  const declaredWhere = whereSql(andJoin([scope.clause, declaredExtra]));
  const usedWhere = whereSql(scope.clause);
  const sql = `
    SELECT v FROM (
      SELECT DISTINCT TRIM(${declaredCol}) AS v FROM runs ${declaredWhere}
      UNION
      SELECT DISTINCT json_each.value AS v
      FROM runs, json_each(COALESCE(NULLIF(TRIM(${usedCol}), ''), '[]'))
      ${usedWhere}
    )
    WHERE v IS NOT NULL AND TRIM(v) != ''
    ORDER BY v COLLATE NOCASE
  `;
  return distinctValues(db, sql, [...scope.params, ...scope.params]);
}

export function queryRunsFacets(
  db: Database.Database,
  query: Pick<RunsListQuery, 'project' | 'branch' | 'archived'>,
): RunsListFacets {
  const scope = buildRunsListWhere(
    {
      suite: '',
      status: '',
      runner: '',
      agent: '',
      skill: '',
      command: '',
      model: '',
      q: '',
      project: query.project,
      branch: query.branch,
      archived: query.archived,
    },
    { includeFilters: false },
  );

  const suites = distinctValues(
    db,
    `SELECT DISTINCT ${SUITE_SQL} AS v FROM runs ${whereSql(
      andJoin([scope.clause, `${SUITE_SQL} IS NOT NULL AND TRIM(${SUITE_SQL}) != ''`]),
    )} ORDER BY v COLLATE NOCASE`,
    scope.params,
  );
  const runners = distinctValues(
    db,
    `SELECT DISTINCT runner AS v FROM runs ${whereSql(
      andJoin([scope.clause, `runner IS NOT NULL AND TRIM(runner) != ''`]),
    )} ORDER BY v COLLATE NOCASE`,
    scope.params,
  );
  const presentStatuses = new Set(
    distinctValues(
      db,
      `SELECT DISTINCT status AS v FROM runs ${whereSql(scope.clause)} ORDER BY v`,
      scope.params,
    ),
  );

  return {
    suites,
    statuses: RUN_STATUSES.filter((s) => presentStatuses.has(s)),
    runners,
    agents: distinctNames(db, 'agent', 'used_agents', scope),
    skills: distinctNames(db, 'skill', 'used_skills', scope),
    commands: distinctNames(db, 'command', 'used_commands', scope),
    models: distinctValues(
      db,
      `SELECT DISTINCT json_each.value AS v
       FROM runs, json_each(COALESCE(NULLIF(TRIM(used_models), ''), '[]'))
       ${whereSql(
         andJoin([scope.clause, `json_each.value IS NOT NULL AND TRIM(json_each.value) != ''`]),
       )}
       ORDER BY v COLLATE NOCASE`,
      scope.params,
    ),
  };
}

const RUN_SELECT = `SELECT run_id as id, agent, eval_spec, description, status, timestamp,
      project, project_path, runner,
      total_input_tokens, total_output_tokens, total_cost, total_duration,
      git_branch, git_commit,
      job_id,
      ${SUITE_SQL} as suite,
      skill, parent, mode, command,
      used_agents, used_skills, used_commands, used_models,
      archived_at,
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

export function mapRunListRow(row: Record<string, unknown>): Record<string, unknown> {
  return {
    ...row,
    // #50: `job_id` is the batch id shared by every run one Run-tab invocation
    // wrote, and the Runs table's grouping key. NULL is passed through as-is:
    // it means "this run predates batching", and a fabricated id here would
    // group unrelated old runs under a batch that never existed (and make a
    // bulk action on it expand to runs from different invocations). Older
    // consumers of this row are unaffected — the key simply reads as absent.
    job_id: (row['job_id'] as string | null) ?? null,
    archived: !!row['archived_at'],
    usedAgents: parseStringList(row['used_agents']),
    usedSkills: parseStringList(row['used_skills']),
    usedCommands: parseStringList(row['used_commands']),
    usedModels: parseStringList(row['used_models']),
    target: formatTarget({
      agent: row['agent'] as string | null,
      skill: row['skill'] as string | null,
      command: row['command'] as string | null,
      mode: row['mode'] as string | null,
      parent: row['parent'] as string | null,
    }),
  };
}

/**
 * Build the ORDER BY clause for the runs list. The column is looked up in
 * SORT_COLUMNS (unknown keys fall back to the default) because the identifier
 * cannot be bound as a parameter; the direction is coerced to a literal ASC/DESC.
 */
export function buildRunsListOrderBy(
  query: Pick<RunsListQuery, 'sort' | 'dir'>,
): string {
  const sortColumn = SORT_COLUMNS[query.sort] ?? SORT_COLUMNS[DEFAULT_SORT];
  const sortDir = query.dir === 'asc' ? 'ASC' : 'DESC';
  // run_id tiebreaker keeps pagination stable: without it, rows with equal
  // cost/duration can reorder between pages and a row appears twice or not at all.
  return `ORDER BY ${sortColumn} ${sortDir}, run_id ASC`;
}

export function queryRunsList(db: Database.Database, query: RunsListQuery): RunsListResponse {
  const where = buildRunsListWhere(query);
  const orderBy = buildRunsListOrderBy(query);
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS n FROM runs ${whereSql(where.clause)}`)
    .get(...where.params) as { n: number };
  const total = Number(totalRow.n) || 0;
  const pageCount = Math.max(1, Math.ceil(total / query.limit));
  const page = Math.min(query.page, pageCount);
  const offset = (page - 1) * query.limit;

  const runs = (
    db
      .prepare(`${RUN_SELECT} ${whereSql(where.clause)} ${orderBy} LIMIT ? OFFSET ?`)
      .all(...where.params, query.limit, offset) as Array<Record<string, unknown>>
  ).map(mapRunListRow);

  return {
    runs,
    total,
    limit: query.limit,
    offset,
    page,
    pageCount,
    filters: queryRunsFacets(db, query),
  };
}
