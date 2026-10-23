import type BetterSqlite3 from 'better-sqlite3';
import type { RunResult, TestCaseResult, AssertionResult, TokenUsage, TraceEntry, GitInfo, EvalSpec } from '../types.js';
import { computeEffectiveRunStatus, patchMetaCasesPassed, type ReviewCaseRow } from './review-meta.js';
import { parseStringList } from './json-list.js';
import { ACTIVE_RUN_SQL, ARCHIVED_RUN_SQL, SUITE_EXPR } from './database.js';

/** Flat run row returned by listRuns (no hydrated children). */
export interface RunRow {
  run_id: string;
  eval_spec: string;
  agent: string;
  description: string | null;
  timestamp: string;
  project: string | null;
  project_path: string | null;
  runner: string | null;
  git_branch: string | null;
  status: 'pass' | 'fail' | 'error';
  total_input_tokens: number;
  total_output_tokens: number;
  total_cost: number;
  total_duration: number;
  suite: string | null;
  skill: string | null;
  parent: string | null;
  mode: string | null;
  command: string | null;
  used_agents: string | null;
  used_skills: string | null;
  used_commands: string | null;
  used_models: string | null;
  archived_at: string | null;
  /** Batch id shared by every run of one invocation (#50); null = predates batching. */
  job_id: string | null;
}

/** Options for listRuns filtering. */
export interface ListRunsOptions {
  agent?: string;
  evalSpec?: string;
  /** Grouping key: eval YAML stem (`COALESCE(suite, eval_spec)`). */
  suite?: string;
  /**
   * Scope by project. An absolute project path filters to that project;
   * the literal `'unassigned'` filters to runs with no project attribution.
   */
  project?: string;
  /**
   * Scope by git branch. A branch name filters to that branch; the literal
   * `'none'` filters to runs with no branch recorded (git_branch IS NULL).
   */
  branch?: string;
  limit?: number;
  offset?: number;
  /**
   * `exclude` (default) — active runs only.
   * `only` — archived runs only.
   * `all` — both.
   */
  archived?: 'exclude' | 'only' | 'all';
}

/**
 * Insert a complete RunResult into the database.
 * Runs inside a single transaction — if any insert fails, all are rolled back.
 */
export function insertRun(db: BetterSqlite3.Database, run: RunResult): void {
  const insertRunStmt = db.prepare(`
    INSERT INTO runs (run_id, eval_spec, agent, description, timestamp,
      git_branch, git_commit, git_dirty, project, project_path, runner,
      total_input_tokens, total_output_tokens,
      total_cost, total_duration, status, meta,
      suite, skill, parent, mode, command,
      used_agents, used_skills, used_commands, used_models,
      job_id)
    VALUES (@run_id, @eval_spec, @agent, @description, @timestamp,
      @git_branch, @git_commit, @git_dirty, @project, @project_path, @runner,
      @total_input_tokens, @total_output_tokens,
      @total_cost, @total_duration, @status, @meta,
      @suite, @skill, @parent, @mode, @command,
      @used_agents, @used_skills, @used_commands, @used_models,
      @job_id)
  `);

  const insertTestCaseStmt = db.prepare(`
    INSERT INTO test_cases (id, run_id, case_id, description, status, prompt, output,
      duration, input_tokens, output_tokens, cost, trace)
    VALUES (@id, @run_id, @case_id, @description, @status, @prompt, @output,
      @duration, @input_tokens, @output_tokens, @cost, @trace)
  `);

  const insertAssertionStmt = db.prepare(`
    INSERT INTO assertions (test_case_id, type, expected, actual, passed, message)
    VALUES (@test_case_id, @type, @expected, @actual, @passed, @message)
  `);

  const tx = db.transaction(() => {
    insertRunStmt.run({
      run_id: run.runId,
      eval_spec: run.evalSpec,
      agent: run.agent,
      description: run.description ?? null,
      timestamp: run.timestamp.toISOString(),
      git_branch: run.git?.branch ?? null,
      git_commit: run.git?.commit ?? null,
      git_dirty: run.git ? (run.git.dirty ? 1 : 0) : null,
      project: run.project ?? null,
      project_path: run.projectPath ?? null,
      runner: run.runner ?? null,
      total_input_tokens: run.totalTokens.input,
      total_output_tokens: run.totalTokens.output,
      total_cost: run.totalCost,
      total_duration: run.totalDuration,
      status: run.status,
      meta: run.meta ? JSON.stringify(run.meta) : null,
      suite: run.suite ?? null,
      skill: run.skill ?? null,
      parent: run.parent ?? null,
      mode: run.mode ?? null,
      command: run.command ?? null,
      used_agents: run.usedAgents ? JSON.stringify(run.usedAgents) : null,
      used_skills: run.usedSkills ? JSON.stringify(run.usedSkills) : null,
      used_commands: run.usedCommands ? JSON.stringify(run.usedCommands) : null,
      used_models: run.usedModels ? JSON.stringify(run.usedModels) : null,
      // #50: batch id of the invocation that produced this run. Omitted stays NULL,
      // which is the "predates batching" signal the Runs table relies on.
      job_id: run.jobId ?? null,
    });

    for (const tc of run.testCases) {
      insertTestCaseStmt.run({
        id: tc.id,
        run_id: run.runId,
        case_id: tc.caseId,
        description: tc.description ?? null,
        status: tc.status,
        prompt: tc.prompt ?? null,
        output: tc.output,
        duration: tc.duration,
        input_tokens: tc.tokens.input,
        output_tokens: tc.tokens.output,
        cost: tc.cost,
        trace: JSON.stringify(tc.trace),
      });

      for (const a of tc.assertions) {
        insertAssertionStmt.run({
          test_case_id: tc.id,
          type: a.type,
          expected: a.expected ?? null,
          actual: a.actual ?? null,
          passed: a.passed ? 1 : 0,
          message: a.message ?? null,
        });
      }
    }
  });

  tx();
}

/**
 * Retrieve a full RunResult by runId, hydrating test cases and assertions.
 * Returns null if the run is not found.
 */
export function getRun(db: BetterSqlite3.Database, runId: string): RunResult | null {
  const row = db.prepare('SELECT * FROM runs WHERE run_id = ?').get(runId) as Record<string, unknown> | undefined;
  if (!row) return null;

  const tcRows = db.prepare('SELECT * FROM test_cases WHERE run_id = ? ORDER BY rowid').all(runId) as Record<string, unknown>[];

  const assertionStmt = db.prepare('SELECT * FROM assertions WHERE test_case_id = ? ORDER BY id');

  const testCases: TestCaseResult[] = tcRows.map((tc) => {
    const aRows = assertionStmt.all(tc['id'] as string) as Record<string, unknown>[];
    const assertions: AssertionResult[] = aRows.map((a) => ({
      type: a['type'] as string,
      expected: a['expected'] as string | undefined,
      actual: a['actual'] as string | undefined,
      passed: a['passed'] === 1,
      message: (a['message'] as string | null) ?? undefined,
    }));

    return {
      id: tc['id'] as string,
      caseId: tc['case_id'] as string,
      status: tc['status'] as TestCaseResult['status'],
      description: (tc['description'] as string | null) ?? undefined,
      prompt: (tc['prompt'] as string | null) ?? undefined,
      output: tc['output'] as string,
      duration: tc['duration'] as number,
      tokens: {
        input: tc['input_tokens'] as number,
        output: tc['output_tokens'] as number,
      } satisfies TokenUsage,
      cost: tc['cost'] as number,
      assertions,
      trace: JSON.parse(tc['trace'] as string || '[]') as TraceEntry[],
      manualStatus: (tc['manual_status'] as 'pass' | 'fail' | null) ?? null,
      manualNote: (tc['manual_note'] as string | null) ?? null,
      reviewedAt: (tc['reviewed_at'] as string | null) ?? null,
    };
  });

  let git: GitInfo | null = null;
  if (row['git_branch'] != null) {
    git = {
      branch: row['git_branch'] as string,
      commit: row['git_commit'] as string,
      dirty: row['git_dirty'] === 1,
    };
  }

  return {
    runId: row['run_id'] as string,
    evalSpec: row['eval_spec'] as string,
    agent: row['agent'] as string,
    suite: (row['suite'] as string | null) ?? undefined,
    skill: (row['skill'] as string | null) ?? undefined,
    parent: (row['parent'] as string | null) ?? undefined,
    mode: (row['mode'] as EvalSpec['mode'] | null) ?? undefined,
    command: (row['command'] as string | null) ?? undefined,
    usedAgents: parseStringList(row['used_agents']),
    usedSkills: parseStringList(row['used_skills']),
    usedCommands: parseStringList(row['used_commands']),
    usedModels: parseStringList(row['used_models']),
    description: (row['description'] as string | null) ?? undefined,
    timestamp: new Date(row['timestamp'] as string),
    project: (row['project'] as string | null) ?? undefined,
    projectPath: (row['project_path'] as string | null) ?? undefined,
    runner: (row['runner'] as RunResult['runner'] | null) ?? undefined,
    // #50: absent job_id means the run predates batching — undefined, never a generated id.
    jobId: (row['job_id'] as string | null) ?? undefined,
    git,
    totalTokens: {
      input: row['total_input_tokens'] as number,
      output: row['total_output_tokens'] as number,
    },
    totalCost: row['total_cost'] as number,
    totalDuration: row['total_duration'] as number,
    status: row['status'] as RunResult['status'],
    testCases,
    meta: row['meta'] ? JSON.parse(row['meta'] as string) as Record<string, unknown> : undefined,
  };
}

/**
 * List run rows with optional filtering by agent and/or evalSpec.
 * Returns flat rows ordered by timestamp descending.
 */
export function listRuns(db: BetterSqlite3.Database, opts?: ListRunsOptions): RunRow[] {
  const conditions: string[] = [];
  const params: Record<string, unknown> = {};

  if (opts?.agent) {
    conditions.push('agent = @agent');
    params['agent'] = opts.agent;
  }
  if (opts?.evalSpec) {
    conditions.push('eval_spec = @evalSpec');
    params['evalSpec'] = opts.evalSpec;
  }
  if (opts?.suite) {
    conditions.push(`${SUITE_EXPR} = @suite`);
    params['suite'] = opts.suite;
  }
  if (opts?.project === 'unassigned') {
    conditions.push('project_path IS NULL');
  } else if (opts?.project) {
    conditions.push('project_path = @project');
    params['project'] = opts.project;
  }
  if (opts?.branch === 'none') {
    conditions.push('git_branch IS NULL');
  } else if (opts?.branch) {
    conditions.push('git_branch = @branch');
    params['branch'] = opts.branch;
  }
  const archived = opts?.archived ?? 'exclude';
  if (archived === 'exclude') {
    conditions.push(ACTIVE_RUN_SQL);
  } else if (archived === 'only') {
    conditions.push(ARCHIVED_RUN_SQL);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limit = opts?.limit ? `LIMIT @limit` : '';
  const offset = opts?.offset ? `OFFSET @offset` : '';

  if (opts?.limit) params['limit'] = opts.limit;
  if (opts?.offset) params['offset'] = opts.offset;

  const sql = `SELECT run_id, eval_spec, agent, description, timestamp, project, project_path, runner, git_branch, status,
    total_input_tokens, total_output_tokens, total_cost, total_duration,
    suite, skill, parent, mode, command, used_agents, used_skills, used_commands, used_models, archived_at,
    job_id
    FROM runs ${where} ORDER BY timestamp DESC ${limit} ${offset}`;

  return db.prepare(sql).all(params) as RunRow[];
}

/**
 * Every run_id belonging to the given batches (#50). One invocation writes many
 * run rows under one job_id, so a bulk action on "one run" must expand to all of
 * them. An empty `jobIds` array returns an empty array — it must never degrade
 * into "all runs", the same guarantee the bulk helpers make for `runIds`.
 */
export function listRunIdsByJobIds(
  db: BetterSqlite3.Database,
  jobIds: string[],
): string[] {
  const ids = jobIds.filter((id) => typeof id === 'string' && id.trim() !== '');
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT run_id FROM runs WHERE job_id IN (${placeholders}) ORDER BY timestamp`)
    .all(...ids) as { run_id: string }[];
  return rows.map((r) => r.run_id);
}

/** A manual review verdict: pass, fail, or null to clear the override. */
export type ManualStatus = 'pass' | 'fail' | null;

/**
 * Compute a run's overall status from the effective statuses of its test cases
 * (mirrors the runner's logic): error if any errored, pass if all passed,
 * otherwise fail.
 */
export function computeRunStatus(statuses: string[]): 'pass' | 'fail' | 'error' {
  return computeEffectiveRunStatus(statuses);
}

/**
 * Recompute and persist a run's status from its test cases' EFFECTIVE statuses
 * (`manual_status` overriding the automated `status`). Returns the new status.
 */
export function recomputeRunStatus(db: BetterSqlite3.Database, runId: string): 'pass' | 'fail' | 'error' {
  const rows = db
    .prepare('SELECT status, manual_status FROM test_cases WHERE run_id = ?')
    .all(runId) as { status: string; manual_status: string | null }[];
  const effective = rows.map((r) => r.manual_status ?? r.status);
  const status = computeRunStatus(effective);
  db.prepare('UPDATE runs SET status = ? WHERE run_id = ?').run(status, runId);
  return status;
}

/**
 * Apply (or clear) a human review override on a single test case, then
 * recompute the parent run's effective status. Passing `null` clears the
 * override. Returns the affected run id and its new effective status.
 */
export function reviewTestCase(
  db: BetterSqlite3.Database,
  testCaseId: string,
  manualStatus: ManualStatus,
  note?: string | null,
): { runId: string; runStatus: 'pass' | 'fail' | 'error' } {
  const row = db
    .prepare('SELECT run_id FROM test_cases WHERE id = ?')
    .get(testCaseId) as { run_id: string } | undefined;
  if (!row) throw new Error(`Test case not found: ${testCaseId}`);

  db.prepare(
    'UPDATE test_cases SET manual_status = ?, manual_note = ?, reviewed_at = ? WHERE id = ?',
  ).run(
    manualStatus,
    note ?? null,
    manualStatus ? new Date().toISOString() : null,
    testCaseId,
  );

  const runStatus = recomputeRunStatus(db, row.run_id);
  const caseRows = db
    .prepare('SELECT case_id, status, manual_status FROM test_cases WHERE run_id = ?')
    .all(row.run_id) as ReviewCaseRow[];
  const metaRow = db.prepare('SELECT meta FROM runs WHERE run_id = ?').get(row.run_id) as
    | { meta: string | null }
    | undefined;
  db.prepare('UPDATE runs SET meta = ? WHERE run_id = ?').run(
    patchMetaCasesPassed(metaRow?.meta, caseRows),
    row.run_id,
  );
  return { runId: row.run_id, runStatus };
}

function runExists(db: BetterSqlite3.Database, runId: string): boolean {
  const row = db.prepare('SELECT 1 AS ok FROM runs WHERE run_id = ?').get(runId) as { ok: number } | undefined;
  return !!row;
}

/** Soft-hide a run from lists and stats. Returns false if the run is missing. */
export function archiveRun(db: BetterSqlite3.Database, runId: string): boolean {
  if (!runExists(db, runId)) return false;
  db.prepare('UPDATE runs SET archived_at = ? WHERE run_id = ?').run(new Date().toISOString(), runId);
  return true;
}

/** Restore an archived run to active lists and stats. */
export function restoreRun(db: BetterSqlite3.Database, runId: string): boolean {
  if (!runExists(db, runId)) return false;
  db.prepare('UPDATE runs SET archived_at = NULL WHERE run_id = ?').run(runId);
  return true;
}

/**
 * Permanently delete a run, its test cases / assertions (FK cascade),
 * and orphaned session logs. Returns false if the run is missing.
 */
export function deleteRun(db: BetterSqlite3.Database, runId: string): boolean {
  if (!runExists(db, runId)) return false;
  const tx = db.transaction(() => {
    db.prepare(
      `DELETE FROM session_logs WHERE test_case_id IN (SELECT id FROM test_cases WHERE run_id = ?)`,
    ).run(runId);
    db.prepare('DELETE FROM runs WHERE run_id = ?').run(runId);
  });
  tx();
  return true;
}
