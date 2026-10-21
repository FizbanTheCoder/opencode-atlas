import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { StepRecord, TrainResult } from './loop.js';

/**
 * Training history in the agent-eval SQLite DB (1.5). Created on first use, so an existing DB needs no migration step and a DB
 * that never trains stays as it was. The trained text itself lives on disk (see output.ts); the DB keeps the decision trail.
 */

export function ensureTrainSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS train_runs (
      id            TEXT PRIMARY KEY,
      project_path  TEXT,
      target_kind   TEXT NOT NULL,
      target_name   TEXT NOT NULL,
      model         TEXT,
      optimizer     TEXT,
      started_at    TEXT NOT NULL,
      finished_at   TEXT,
      status        TEXT NOT NULL,
      stopped       TEXT,
      val_baseline  REAL,
      val_best      REAL,
      test_baseline REAL,
      test_final    REAL,
      runs_used     INTEGER,
      config        TEXT,
      warnings      TEXT,
      output_path   TEXT
    );
    CREATE TABLE IF NOT EXISTS train_steps (
      run_id     TEXT NOT NULL,
      step       INTEGER NOT NULL,
      status     TEXT NOT NULL,
      batch      TEXT,
      edits      TEXT,
      reports    TEXT,
      gate       TEXT,
      runs_used  INTEGER,
      doc_chars  INTEGER,
      PRIMARY KEY (run_id, step)
    );
    CREATE INDEX IF NOT EXISTS idx_train_runs_project ON train_runs(project_path);
    CREATE TABLE IF NOT EXISTS train_cache (
      kind       TEXT NOT NULL,
      key        TEXT NOT NULL,
      value      TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (kind, key)
    );
  `);
  // live progress (added later): older databases get the columns on first use
  const cols = new Set((db.prepare(`PRAGMA table_info(train_runs)`).all() as Array<{ name: string }>).map((c) => c.name));
  if (!cols.has('phase')) db.exec(`ALTER TABLE train_runs ADD COLUMN phase TEXT`);
  if (!cols.has('runs_done')) db.exec(`ALTER TABLE train_runs ADD COLUMN runs_done INTEGER`);
  if (!cols.has('runs_cap')) db.exec(`ALTER TABLE train_runs ADD COLUMN runs_cap INTEGER`);
  if (!cols.has('updated_at')) db.exec(`ALTER TABLE train_runs ADD COLUMN updated_at TEXT`);
}

export interface Progress {
  /** What the run is doing now, in words: `baseline`, `step 2/5: trying a candidate`, … */
  phase?: string;
  /** Agent executions finished so far. */
  runsDone?: number;
  /** Upper bound of executions (the run budget, else the estimate). */
  runsCap?: number;
}

/** Heartbeat of a running run: the screen shows it, and a run that stops beating is reported as stalled. */
export function updateProgress(db: Database.Database, runId: string, p: Progress, now = new Date()): void {
  db.prepare(`UPDATE train_runs SET phase = COALESCE(?, phase), runs_done = COALESCE(?, runs_done), runs_cap = COALESCE(?, runs_cap), updated_at = ? WHERE id = ? AND status = 'running'`).run(p.phase ?? null, p.runsDone ?? null, p.runsCap ?? null, now.toISOString(), runId);
}

export interface TrainRunMeta {
  projectPath?: string;
  targetKind: 'skill' | 'agent';
  targetName: string;
  model?: string;
  optimizer?: string;
  /** Options the run was started with (steps, batch, budget …) — kept so a result can be reproduced. */
  config: Record<string, unknown>;
}

export function startTrainRun(db: Database.Database, meta: TrainRunMeta, now = new Date()): string {
  ensureTrainSchema(db);
  const id = randomUUID();
  db.prepare(`INSERT INTO train_runs (id, project_path, target_kind, target_name, model, optimizer, started_at, status, config, phase, runs_done, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?, 'starting', 0, ?)`).run(id, meta.projectPath ?? null, meta.targetKind, meta.targetName, meta.model ?? null, meta.optimizer ?? null, now.toISOString(), JSON.stringify(meta.config), now.toISOString());
  return id;
}

export function recordStep(db: Database.Database, runId: string, s: StepRecord): void {
  db.prepare(`INSERT OR REPLACE INTO train_steps (run_id, step, status, batch, edits, reports, gate, runs_used, doc_chars) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(runId, s.step, s.status, JSON.stringify(s.batch), JSON.stringify(s.edits), JSON.stringify(s.reports), s.gate ? JSON.stringify(s.gate) : null, s.runsUsed, s.doc.length);
}

export function finishTrainRun(db: Database.Database, runId: string, r: TrainResult, outputPath?: string, now = new Date()): void {
  db.prepare(`UPDATE train_runs SET phase = 'finished', updated_at = ?, finished_at = ?, status = 'finished', stopped = ?, val_baseline = ?, val_best = ?, test_baseline = ?, test_final = ?, runs_used = ?, warnings = ?, output_path = ? WHERE id = ?`).run(now.toISOString(), now.toISOString(), r.stopped, r.val.baseline, r.val.best, r.test?.baseline ?? null, r.test?.final ?? null, r.runsUsed, JSON.stringify(r.warnings), outputPath ?? null, runId);
}

export function failTrainRun(db: Database.Database, runId: string, error: string, now = new Date()): void {
  db.prepare(`UPDATE train_runs SET phase = 'error', updated_at = ?, finished_at = ?, status = 'error', stopped = ? WHERE id = ?`).run(now.toISOString(), now.toISOString(), error.slice(0, 500), runId);
}

export interface TrainRunRow {
  id: string;
  project_path: string | null;
  target_kind: string;
  target_name: string;
  model: string | null;
  optimizer: string | null;
  started_at: string;
  finished_at: string | null;
  status: string;
  stopped: string | null;
  val_baseline: number | null;
  val_best: number | null;
  test_baseline: number | null;
  test_final: number | null;
  runs_used: number | null;
  output_path: string | null;
  phase?: string | null;
  runs_done?: number | null;
  runs_cap?: number | null;
  updated_at?: string | null;
}

export function listTrainRuns(db: Database.Database, limit = 20): TrainRunRow[] {
  ensureTrainSchema(db);
  return db.prepare(`SELECT id, project_path, target_kind, target_name, model, optimizer, started_at, finished_at, status, stopped, val_baseline, val_best, test_baseline, test_final, runs_used, output_path FROM train_runs ORDER BY started_at DESC LIMIT ?`).all(limit) as TrainRunRow[];
}

export function getTrainSteps(db: Database.Database, runId: string): Array<{ step: number; status: string; gate: unknown; runs_used: number; doc_chars: number }> {
  ensureTrainSchema(db);
  return (db.prepare(`SELECT step, status, gate, runs_used, doc_chars FROM train_steps WHERE run_id = ? ORDER BY step`).all(runId) as Array<{ step: number; status: string; gate: string | null; runs_used: number; doc_chars: number }>).map((r) => ({ ...r, gate: r.gate ? (JSON.parse(r.gate) as unknown) : null }));
}
