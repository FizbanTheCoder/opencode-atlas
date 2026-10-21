import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, isAbsolute } from 'node:path';
import type Database from 'better-sqlite3';
import { stringify } from 'yaml';
import type { AssertionDef, EvalSpec, TestCaseDef } from '../types.js';
import { acceptErrors, sessionTag, type TaskCandidate } from './wizard.js';

/**
 * Drafts of the test-creation wizard: a candidate task plus the assertions a person is reviewing. Kept in the agent-eval database;
 * only ACCEPTED drafts are written out, as an ordinary eval spec (`from-sessions.eval.yaml`) in the dataset folder, so a dataset made
 * with the wizard is the same kind of file as one written by hand.
 */

export type DraftStatus = 'proposed' | 'accepted' | 'rejected';

export interface Draft {
  id: string;
  projectPath: string;
  dataset: string;
  candidate: TaskCandidate;
  /** The request as it will be sent to the agent (the reviewer may shorten or fix it). */
  prompt: string;
  assertions: AssertionDef[];
  status: DraftStatus;
  note: string;
  /** The model's own doubts about the test, shown to the reviewer. */
  proposalNote: string;
  confidence: string;
  createdAt: string;
  updatedAt: string;
}

export function ensureDraftSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS train_drafts (
      id            TEXT NOT NULL,
      project_path  TEXT NOT NULL,
      dataset       TEXT NOT NULL,
      candidate     TEXT NOT NULL,
      prompt        TEXT NOT NULL,
      assertions    TEXT NOT NULL,
      status        TEXT NOT NULL,
      note          TEXT NOT NULL DEFAULT '',
      proposal_note TEXT NOT NULL DEFAULT '',
      confidence    TEXT NOT NULL DEFAULT '',
      created_at    TEXT NOT NULL,
      updated_at    TEXT NOT NULL,
      PRIMARY KEY (project_path, dataset, id)
    );
  `);
}

const DATASET_NAME = /^[A-Za-z0-9][\w.-]{0,60}$/;
export function assertDatasetName(name: string): void {
  if (!DATASET_NAME.test(name)) throw new Error('dataset name: letters, digits, "_", "-", "." only (max 61 characters, starting with a letter or digit)');
}

const norm = (p: string): string => resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

interface Row { id: string; project_path: string; dataset: string; candidate: string; prompt: string; assertions: string; status: string; note: string; proposal_note: string; confidence: string; created_at: string; updated_at: string }
const toDraft = (r: Row): Draft => ({ id: r.id, projectPath: r.project_path, dataset: r.dataset, candidate: JSON.parse(r.candidate) as TaskCandidate, prompt: r.prompt, assertions: JSON.parse(r.assertions) as AssertionDef[], status: r.status as DraftStatus, note: r.note, proposalNote: r.proposal_note, confidence: r.confidence, createdAt: r.created_at, updatedAt: r.updated_at });

/** Adds a candidate as a draft. A candidate that is already a draft of this dataset is left exactly as the reviewer left it. */
export function addDraft(db: Database.Database, o: { projectPath: string; dataset: string; candidate: TaskCandidate; assertions: AssertionDef[]; proposalNote?: string; confidence?: string; now?: Date }): { draft: Draft; created: boolean } {
  ensureDraftSchema(db);
  assertDatasetName(o.dataset);
  const project = norm(o.projectPath);
  const existing = db.prepare(`SELECT * FROM train_drafts WHERE project_path = ? AND dataset = ? AND id = ?`).get(project, o.dataset, o.candidate.id) as Row | undefined;
  if (existing) return { draft: toDraft(existing), created: false };
  const at = (o.now ?? new Date()).toISOString();
  db.prepare(`INSERT INTO train_drafts (id, project_path, dataset, candidate, prompt, assertions, status, note, proposal_note, confidence, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'proposed', '', ?, ?, ?, ?)`).run(o.candidate.id, project, o.dataset, JSON.stringify(o.candidate), o.candidate.prompt, JSON.stringify(o.assertions), o.proposalNote ?? '', o.confidence ?? '', at, at);
  return { draft: toDraft(db.prepare(`SELECT * FROM train_drafts WHERE project_path = ? AND dataset = ? AND id = ?`).get(project, o.dataset, o.candidate.id) as Row), created: true };
}

export function listDrafts(db: Database.Database, projectPath: string, dataset?: string): Draft[] {
  ensureDraftSchema(db);
  const rows = (dataset ? db.prepare(`SELECT * FROM train_drafts WHERE project_path = ? AND dataset = ? ORDER BY created_at, id`).all(norm(projectPath), dataset) : db.prepare(`SELECT * FROM train_drafts WHERE project_path = ? ORDER BY dataset, created_at, id`).all(norm(projectPath))) as Row[];
  return rows.map(toDraft);
}

export function getDraft(db: Database.Database, projectPath: string, dataset: string, id: string): Draft | undefined {
  ensureDraftSchema(db);
  const r = db.prepare(`SELECT * FROM train_drafts WHERE project_path = ? AND dataset = ? AND id = ?`).get(norm(projectPath), dataset, id) as Row | undefined;
  return r ? toDraft(r) : undefined;
}

export interface DraftUpdate {
  prompt?: string;
  assertions?: AssertionDef[];
  note?: string;
  status?: DraftStatus;
  /** Accept a task that is checked only by text patterns. */
  allowSurfaceOnly?: boolean;
}

/** Edits a draft. Accepting runs the checks of `acceptErrors`; every refusal is an Error with a message the screen shows as it is. */
export function updateDraft(db: Database.Database, projectPath: string, dataset: string, id: string, u: DraftUpdate, now = new Date()): Draft {
  const d = getDraft(db, projectPath, dataset, id);
  if (!d) throw new Error('draft not found');
  const prompt = u.prompt !== undefined ? u.prompt.trim() : d.prompt;
  const assertions = u.assertions ?? d.assertions;
  const status = u.status ?? d.status;
  if (!prompt) throw new Error('the request (prompt) cannot be empty');
  if (status === 'accepted') {
    const errors = acceptErrors(assertions, u.allowSurfaceOnly === true ? { allowSurfaceOnly: true } : {});
    if (errors.length) throw new Error(errors.join(' '));
  }
  db.prepare(`UPDATE train_drafts SET prompt = ?, assertions = ?, status = ?, note = ?, updated_at = ? WHERE project_path = ? AND dataset = ? AND id = ?`).run(prompt, JSON.stringify(assertions), status, u.note ?? d.note, now.toISOString(), norm(projectPath), dataset, id);
  return getDraft(db, projectPath, dataset, id)!;
}

export interface PublishTarget {
  kind: 'agent' | 'skill';
  name: string;
}

/**
 * Writes the accepted drafts of a dataset as `<datasetsDir>/<dataset>/from-sessions.eval.yaml`, a normal eval spec: the dataset
 * loader, `agent-eval run` and the split see nothing special. Every case carries the tag of its session, so one session never lands
 * in both the optimizer's tasks and the gate's. The file is rebuilt from all accepted drafts, so publishing twice changes nothing.
 */
export function publishDataset(db: Database.Database, projectPath: string, datasetsDir: string, dataset: string, target: PublishTarget, now = new Date()): { file: string; cases: number } {
  assertDatasetName(dataset);
  const accepted = listDrafts(db, projectPath, dataset).filter((d) => d.status === 'accepted');
  if (accepted.length === 0) throw new Error('nothing accepted yet: accept at least one task before publishing');
  const root = resolve(datasetsDir);
  const dir = resolve(root, dataset);
  const rel = relative(root, dir);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('dataset path leaves the datasets folder');
  const cases: TestCaseDef[] = accepted.map((d) => ({
    id: d.id.replace(/^sc_/, 'ses_'),
    description: `From recorded session ${d.candidate.sessionId}${d.candidate.title ? ` (${d.candidate.title})` : ''}; accepted by a reviewer on ${d.updatedAt.slice(0, 10)}.${d.note ? ` Note: ${d.note}` : ''}`,
    prompt: d.prompt,
    assert: d.assertions,
    tags: ['from-session', sessionTag(d.candidate.sessionId)],
  }));
  const spec: EvalSpec = target.kind === 'agent'
    ? { agent: target.name, description: `Tasks taken from recorded sessions, reviewed by a person`, level: 'e2e', mode: 'standalone', runner: { timeout: 180 }, test_cases: cases }
    : { skill: target.name, description: `Tasks taken from recorded sessions, reviewed by a person`, level: 'unit', mode: 'skill', runner: { timeout: 180 }, test_cases: cases };
  const header = [
    `# Made by the test-creation wizard (agent-eval train) on ${now.toISOString().slice(0, 10)} from ${new Set(accepted.map((d) => d.candidate.sessionId)).size} recorded session(s).`,
    '# Every task was read and accepted by a person. The rubrics were proposed by a model; a recorded session has no ground truth, so',
    '# review them again when the agent or the project changes. The tag session-<id> keeps all tasks of one session in one split.',
    '',
  ].join('\n');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'from-sessions.eval.yaml');
  writeFileSync(file, header + stringify(spec, { lineWidth: 0 }), 'utf-8');
  return { file, cases: cases.length };
}

export const draftFileExists = (datasetsDir: string, dataset: string): boolean => existsSync(join(resolve(datasetsDir), dataset, 'from-sessions.eval.yaml'));
