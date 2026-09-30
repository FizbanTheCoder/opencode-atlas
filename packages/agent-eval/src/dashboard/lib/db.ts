import Database from 'better-sqlite3';
import { getDbPath } from './agent-eval-paths';

/**
 * Idempotently add columns the dashboard SELECTs that older DBs may lack.
 * Mirrors `migrateEvalSchema` in src/storage/database.ts so read-only API
 * routes do not 500 against a DB that has never been opened by the CLI.
 */
export function ensureDashboardSchema(db: Database.Database): void {
  const runCols = new Set(
    (db.prepare(`PRAGMA table_info(runs)`).all() as { name: string }[]).map((c) => c.name),
  );
  const runAdds = [
    'project',
    'project_path',
    'runner',
    'description',
    'suite',
    'skill',
    'parent',
    'mode',
    'command',
    'used_agents',
    'used_skills',
    'used_commands',
    'used_models',
    'archived_at',
  ];
  for (const col of runAdds) {
    if (!runCols.has(col)) db.exec(`ALTER TABLE runs ADD COLUMN ${col} TEXT`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_runs_suite ON runs(suite)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_runs_archived ON runs(archived_at)`);

  const tcCols = new Set(
    (db.prepare(`PRAGMA table_info(test_cases)`).all() as { name: string }[]).map((c) => c.name),
  );
  if (!tcCols.has('prompt')) db.exec(`ALTER TABLE test_cases ADD COLUMN prompt TEXT`);
  if (!tcCols.has('description')) db.exec(`ALTER TABLE test_cases ADD COLUMN description TEXT`);
  if (!tcCols.has('manual_status')) db.exec(`ALTER TABLE test_cases ADD COLUMN manual_status TEXT`);
  if (!tcCols.has('manual_note')) db.exec(`ALTER TABLE test_cases ADD COLUMN manual_note TEXT`);
  if (!tcCols.has('reviewed_at')) db.exec(`ALTER TABLE test_cases ADD COLUMN reviewed_at TEXT`);
}

/**
 * Open the eval DB for a dashboard API route. Migrates missing columns first
 * (needs a brief writable open), then returns a connection — readonly by default.
 */
export function openDashboardDb(opts?: { readonly?: boolean }): Database.Database {
  const filepath = getDbPath();
  const migrate = new Database(filepath);
  try {
    ensureDashboardSchema(migrate);
  } finally {
    migrate.close();
  }
  return new Database(filepath, { readonly: opts?.readonly ?? true });
}
