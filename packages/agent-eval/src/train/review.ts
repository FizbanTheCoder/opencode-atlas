import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type Database from 'better-sqlite3';
import { applyEdits, type Edit, type EditReport } from './document.js';
import { diffLines, diffStats, type DiffLine, type DiffStats } from './diff.js';
import { ensureTrainSchema, type TrainRunRow } from './store.js';

/**
 * Review and adoption of a finished run. The trained text lives in a file outside the project; this is the only place that can put
 * it into a project, and only when asked to: with the edits the reviewer ticked, never into a read-only project, never over a file
 * that changed since the run, and with a backup kept outside the project.
 */

export const sha = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);

export interface StepRow {
  step: number;
  status: string;
  edits: Edit[];
  reports: EditReport[];
  gate: { accept: boolean; reason: string; currentScore: number; candidateScore: number; regressions: string[] } | null;
  runsUsed: number;
  docChars: number;
}

export interface EditChoice {
  /** `step:index`, stable for a run. */
  id: string;
  step: number;
  index: number;
  op: string;
  target?: string;
  content?: string;
  /** Edits of an accepted step that were applied start ticked; everything else is shown but not offered. */
  selectable: boolean;
}

export interface RunDetail {
  run: TrainRunRow & { config: Record<string, unknown>; warnings: string[]; state: RunState };
  steps: StepRow[];
  /** The document the run started from: stored with the run, else the project's current file (then `originalSource` says so). */
  original: string | undefined;
  originalSource: 'run' | 'project-file' | 'missing';
  trained: string | undefined;
  report: string | undefined;
  edits: EditChoice[];
  diff: DiffLine[];
  stats: DiffStats;
  relPath: string;
}

const parse = <T>(text: string | null, fallback: T): T => {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
};

export function relPathFor(kind: string, name: string): string {
  return kind === 'skill' ? `.opencode/skills/${name}/SKILL.md` : `.opencode/agents/${name}.md`;
}

/** A running run that has not reported for this long is shown as stalled (its process was probably closed). */
export const STALLED_AFTER_MS = 20 * 60 * 1000;

export type RunState = 'running' | 'stalled' | 'finished' | 'error';

export function runState(row: Pick<TrainRunRow, 'status' | 'started_at' | 'updated_at'>, now = Date.now()): RunState {
  if (row.status === 'finished') return 'finished';
  if (row.status !== 'running') return 'error';
  const last = Date.parse(row.updated_at ?? row.started_at);
  return Number.isFinite(last) && now - last > STALLED_AFTER_MS ? 'stalled' : 'running';
}

export type RunListRow = TrainRunRow & { state: RunState };

export function listRunsFor(db: Database.Database, projectPath: string | undefined, limit = 50, now = Date.now()): RunListRow[] {
  ensureTrainSchema(db);
  const norm = (p: string | null): string => (p ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const rows = db.prepare(`SELECT id, project_path, target_kind, target_name, model, optimizer, started_at, finished_at, status, stopped, val_baseline, val_best, test_baseline, test_final, runs_used, output_path, phase, runs_done, runs_cap, updated_at FROM train_runs ORDER BY started_at DESC LIMIT 500`).all() as TrainRunRow[];
  return rows.filter((r) => !projectPath || norm(r.project_path) === norm(projectPath)).slice(0, limit).map((r) => ({ ...r, state: runState(r, now) }));
}

export function getRunDetail(db: Database.Database, runId: string): RunDetail | undefined {
  ensureTrainSchema(db);
  const row = db.prepare(`SELECT *, config, warnings FROM train_runs WHERE id = ?`).get(runId) as (TrainRunRow & { config: string | null; warnings: string | null }) | undefined;
  if (!row) return undefined;
  const config = parse<Record<string, unknown>>(row.config, {});
  const steps = (db.prepare(`SELECT step, status, edits, reports, gate, runs_used, doc_chars FROM train_steps WHERE run_id = ? ORDER BY step`).all(runId) as Array<{ step: number; status: string; edits: string | null; reports: string | null; gate: string | null; runs_used: number; doc_chars: number }>).map(
    (s): StepRow => ({ step: s.step, status: s.status, edits: parse<Edit[]>(s.edits, []), reports: parse<EditReport[]>(s.reports, []), gate: parse(s.gate, null), runsUsed: s.runs_used, docChars: s.doc_chars }),
  );
  const relPath = typeof config['targetRelPath'] === 'string' ? (config['targetRelPath'] as string) : relPathFor(row.target_kind, row.target_name);
  let original = typeof config['original'] === 'string' ? (config['original'] as string) : undefined;
  let originalSource: RunDetail['originalSource'] = original !== undefined ? 'run' : 'missing';
  if (original === undefined && row.project_path) {
    const f = join(row.project_path, relPath);
    if (existsSync(f)) {
      original = readFileSync(f, 'utf-8');
      originalSource = 'project-file';
    }
  }
  const trained = row.output_path && existsSync(row.output_path) ? readFileSync(row.output_path, 'utf-8') : undefined;
  const reportPath = row.output_path ? row.output_path.replace(/\.md$/i, '.report.md') : undefined;
  const report = reportPath && existsSync(reportPath) ? readFileSync(reportPath, 'utf-8') : undefined;
  const edits: EditChoice[] = steps.flatMap((s) =>
    s.edits.map((e, index): EditChoice => ({ id: `${s.step}:${index}`, step: s.step, index, op: e.op, ...(e.target !== undefined ? { target: e.target } : {}), ...(e.content !== undefined ? { content: e.content } : {}), selectable: s.status === 'accepted' && s.reports[index]?.status === 'applied' })),
  );
  const diff = original !== undefined && trained !== undefined ? diffLines(original, trained) : [];
  return { run: { ...row, config, warnings: parse<string[]>(row.warnings, []), state: runState(row) }, steps, original, originalSource, trained, report, edits, diff, stats: diffStats(diff), relPath };
}

export interface Adoption {
  doc: string;
  applied: string[];
  skipped: Array<{ id: string; why: string }>;
  diff: DiffLine[];
  stats: DiffStats;
}

/** The original with only the chosen edits applied, in the order the optimizer proposed them. */
export function buildAdoption(detail: Pick<RunDetail, 'original' | 'edits'>, selectedIds: readonly string[]): Adoption {
  if (detail.original === undefined) throw new Error('the original document of this run is not available');
  const chosen = new Set(selectedIds);
  const unknown = [...chosen].filter((id) => !detail.edits.some((e) => e.id === id && e.selectable));
  if (unknown.length) throw new Error(`not an adoptable edit of this run: ${unknown.join(', ')}`);
  const ordered = detail.edits.filter((e) => chosen.has(e.id));
  const applied: string[] = [];
  const skipped: Adoption['skipped'] = [];
  let doc = detail.original;
  for (const e of ordered) {
    const r = applyEdits(doc, [{ op: e.op as Edit['op'], ...(e.target !== undefined ? { target: e.target } : {}), ...(e.content !== undefined ? { content: e.content } : {}) }]);
    if (r.applied === 1) {
      doc = r.doc;
      applied.push(e.id);
    } else skipped.push({ id: e.id, why: r.reports[0]?.status ?? 'not applied' });
  }
  const diff = diffLines(detail.original, doc);
  return { doc, applied, skipped, diff, stats: diffStats(diff) };
}

export interface AdoptResult {
  file: string;
  backup: string;
  applied: string[];
  skipped: Adoption['skipped'];
}

export interface AdoptOptions {
  /** Where backups go (outside the project). */
  dataDir: string;
  /** The project is marked read-only: nothing is written into it. */
  readOnly: boolean;
  /** Write even when the project file differs from the document the run started from. */
  force?: boolean;
  now?: Date;
}

/** Writes the adoption into the project file. Every refusal is an Error with a message the screen can show as it is. */
export function adoptEdits(projectDir: string, detail: RunDetail, selectedIds: readonly string[], o: AdoptOptions): AdoptResult {
  if (o.readOnly) throw new Error(`${projectDir} is read-only (agent-eval.projects.json): nothing is written into it. Copy the trained file by hand instead: ${detail.run.output_path ?? '(no file)'}`);
  if (selectedIds.length === 0) throw new Error('no edit selected');
  const root = resolve(projectDir);
  const file = resolve(root, detail.relPath);
  const rel = relative(root, file);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error(`target path leaves the project: ${detail.relPath}`);
  if (!existsSync(file)) throw new Error(`the target file no longer exists: ${file}`);
  const current = readFileSync(file, 'utf-8');
  const storedSha = typeof detail.run.config['originalSha'] === 'string' ? (detail.run.config['originalSha'] as string) : undefined;
  const reference = storedSha ?? (detail.original !== undefined ? sha(detail.original) : undefined);
  if (!o.force && reference !== undefined && sha(current) !== reference) throw new Error('the file in the project changed since this run started; adopting would overwrite those changes. Review it, then adopt with "overwrite anyway".');
  // unless forced the file equals the original the edits were made on; when forced they are applied to what is there and the ones that no longer fit are reported
  const adoption = buildAdoption({ original: current, edits: detail.edits }, selectedIds);
  if (adoption.applied.length === 0) throw new Error('none of the selected edits could be applied to the current file');
  const stamp = (o.now ?? new Date()).toISOString().replace(/[:.]/g, '-');
  const backup = join(resolve(o.dataDir), 'trained', 'backups', `${stamp}-${detail.run.id.slice(0, 8)}-${rel.split(/[\\/]/).join('_')}`);
  mkdirSync(dirname(backup), { recursive: true });
  writeFileSync(backup, current, 'utf-8');
  writeFileSync(file, adoption.doc, 'utf-8');
  return { file, backup, applied: adoption.applied, skipped: adoption.skipped };
}
