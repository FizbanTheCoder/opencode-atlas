import type Database from 'better-sqlite3';

function runExists(db: Database.Database, runId: string): boolean {
  const row = db.prepare('SELECT 1 AS ok FROM runs WHERE run_id = ?').get(runId) as { ok: number } | undefined;
  return !!row;
}

/**
 * Every run_id that belongs to any of the given batch ids.
 *
 * Deliberately duplicated from `listRunIdsByJobIds` in `src/storage/runs.ts`
 * rather than imported: the dashboard compiles with `moduleResolution: bundler`
 * and cannot import `src/storage/*`, whose own imports use explicit `.js`
 * specifiers. `src/dashboard/lib/{suite,db,runs-query}.ts` are all standalone for
 * the same reason. Keep the SQL in step with the storage version.
 */
function listRunIdsByJobIds(db: Database.Database, jobIds: string[]): string[] {
  const ids = jobIds.filter((id) => typeof id === 'string' && id.trim() !== '');
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT run_id FROM runs WHERE job_id IN (${placeholders}) ORDER BY timestamp`)
    .all(...ids) as { run_id: string }[];
  return rows.map((r) => r.run_id);
}

/** Soft-hide a run from lists and stats. Returns false if the run is missing. */
export function archiveRun(db: Database.Database, runId: string): boolean {
  if (!runExists(db, runId)) return false;
  db.prepare('UPDATE runs SET archived_at = ? WHERE run_id = ?').run(new Date().toISOString(), runId);
  return true;
}

/** Restore an archived run to active lists and stats. */
export function restoreRun(db: Database.Database, runId: string): boolean {
  if (!runExists(db, runId)) return false;
  db.prepare('UPDATE runs SET archived_at = NULL WHERE run_id = ?').run(runId);
  return true;
}

/** Outcome of a bulk archive/delete: what changed, and what was requested but absent. */
export interface BulkRunResult {
  /** Ids that existed and were changed, in the order given. */
  affected: string[];
  /** Ids that were requested but not present in the database. */
  missing: string[];
}

/**
 * A bulk action request: the rows the user clicked, plus the batches those rows
 * belong to (#50). One row in the Runs table can be 20 `run_id`s, so the client
 * sends both and the server expands the batches before touching anything.
 */
export interface BulkRunSelection {
  /** Run rows explicitly selected. */
  runIds: string[];
  /** Batch ids whose every run row is in scope. */
  jobIds: string[];
}

/**
 * Normalize a selection. A bare `string[]` is accepted as run ids with no
 * batches, which is the pre-#50 calling shape and the shape a single-run UI
 * still wants.
 */
function asSelection(selection: BulkRunSelection | string[]): BulkRunSelection {
  return Array.isArray(selection)
    ? { runIds: selection, jobIds: [] }
    : { runIds: selection?.runIds ?? [], jobIds: selection?.jobIds ?? [] };
}

/**
 * Outcome of a bulk action over a batch: what the client asked for, and what was
 * actually touched. Both matter — an archive that hid 1 row from the table but
 * archived 20 runs would look like data loss to the user, so the caller can show
 * "1 run (20 archived)".
 */
export interface BulkRunOutcome extends BulkRunResult {
  /** Run ids the client selected, before batch expansion. */
  requestedRunIds: string[];
  /** Batch ids the client selected, before expansion. */
  requestedJobIds: string[];
  /** Run ids matched by the requested batches, whether or not they were acted on. */
  expandedRunIds: string[];
}

/**
 * Expand a selection into the concrete run ids to act on: the selected ids plus
 * every run sharing a selected batch id, de-duplicated.
 *
 * The empty guarantee is preserved: no run ids and no batch ids yields an empty
 * list, never "every run". A batch id with no rows contributes nothing, it does
 * not fall back to a global query.
 */
export function expandRunSelection(
  db: Database.Database,
  selection: BulkRunSelection | string[],
): string[] {
  const { runIds, jobIds } = asSelection(selection);
  const requestedRunIds = runIds.filter(
    (id): id is string => typeof id === 'string' && id.trim() !== '',
  );
  const requestedJobIds = jobIds.filter(
    (id): id is string => typeof id === 'string' && id.trim() !== '',
  );
  if (requestedRunIds.length === 0 && requestedJobIds.length === 0) return [];
  const fromJobs = listRunIdsByJobIds(db, requestedJobIds);
  return [...new Set([...requestedRunIds, ...fromJobs])];
}

/**
 * Archive a selection of runs and batches. Idempotent per id and driven purely
 * by the given lists — an empty selection is a no-op, never a wildcard that
 * archives everything. Batches are expanded first, so archiving "one run" that
 * is really 20 rows hides all 20 and reports all 20.
 */
export function bulkArchiveRuns(
  db: Database.Database,
  selection: BulkRunSelection | string[],
): BulkRunOutcome {
  return applyBulk(db, selection, archiveRun);
}

/**
 * Permanently delete a selection of runs and batches. Like
 * {@link bulkArchiveRuns}, this is driven solely by the given lists: an empty
 * selection deletes nothing rather than dropping the table. Each id goes
 * through {@link deleteRun}, which owns the per-run transaction and the
 * session_logs / test_cases cascade.
 */
export function bulkDeleteRuns(
  db: Database.Database,
  selection: BulkRunSelection | string[],
): BulkRunOutcome {
  return applyBulk(db, selection, deleteRun);
}

function applyBulk(
  db: Database.Database,
  selection: BulkRunSelection | string[],
  act: (db: Database.Database, runId: string) => boolean,
): BulkRunOutcome {
  const normalized = asSelection(selection);
  const requestedRunIds = normalized.runIds;
  const requestedJobIds = normalized.jobIds;
  const expandedRunIds = expandRunSelection(db, normalized);
  const affected: string[] = [];
  const missing: string[] = [];
  for (const runId of expandedRunIds) {
    if (act(db, runId)) affected.push(runId);
    else missing.push(runId);
  }
  return { requestedRunIds, requestedJobIds, expandedRunIds, affected, missing };
}

/**
 * Permanently delete a run, cascaded test cases / assertions, and session logs.
 * Returns false if the run is missing.
 */
export function deleteRun(db: Database.Database, runId: string): boolean {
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
