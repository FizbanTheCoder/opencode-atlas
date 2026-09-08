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
