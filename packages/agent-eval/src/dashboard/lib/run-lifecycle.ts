import type Database from 'better-sqlite3';

function runExists(db: Database.Database, runId: string): boolean {
  const row = db.prepare('SELECT 1 AS ok FROM runs WHERE run_id = ?').get(runId) as { ok: number } | undefined;
  return !!row;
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
 * Archive many runs at once. Idempotent per id and driven purely by the given
 * list — an empty array is a no-op, never a wildcard that archives everything.
 * Each id goes through {@link archiveRun}, so bulk and single-run archiving
 * cannot drift apart.
 */
export function bulkArchiveRuns(db: Database.Database, runIds: string[]): BulkRunResult {
  const affected: string[] = [];
  const missing: string[] = [];
  for (const runId of runIds) {
    if (archiveRun(db, runId)) affected.push(runId);
    else missing.push(runId);
  }
  return { affected, missing };
}

/**
 * Permanently delete many runs at once. Like {@link bulkArchiveRuns}, this is
 * driven solely by `runIds`: an empty array deletes nothing rather than
 * dropping the table. Each id goes through {@link deleteRun}, which owns the
 * per-run transaction and the session_logs / test_cases cascade.
 */
export function bulkDeleteRuns(db: Database.Database, runIds: string[]): BulkRunResult {
  const affected: string[] = [];
  const missing: string[] = [];
  for (const runId of runIds) {
    if (deleteRun(db, runId)) affected.push(runId);
    else missing.push(runId);
  }
  return { affected, missing };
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
