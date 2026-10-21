import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { NextResponse } from 'next/server';
import { getCliPath, getDbPath, getProjectsFile, getRepoRoot } from './agent-eval-paths';
import { existingAllowedProject } from './allowed-project';
import { trainAddon, trainDatasetsDir, type TrainAddonConfig } from '../../../dist/addons/registry.js';
import { ensureTrainSchema } from '../../../dist/train/store.js';
import { getSession, listSessions, projectKey, resolveSessionsDir } from '../../../dist/sessions/store.js';
import type { Session } from '../../../dist/sessions/model.js';

export interface TrainScope {
  project: string;
  cfg: TrainAddonConfig;
  datasetsDir: string;
}

/**
 * Every train endpoint starts here, like the voice ones: the project must be allowlisted AND have the add-on switched on.
 * Otherwise 403 — with the add-on off the feature does not exist as far as the API is concerned.
 */
export function trainScope(rawProject: string | null | undefined): TrainScope | NextResponse {
  if (!rawProject) return NextResponse.json({ error: 'project is required' }, { status: 400 });
  const project = existingAllowedProject(rawProject);
  if (!project) return NextResponse.json({ error: 'Not an allowlisted project directory' }, { status: 400 });
  const cfg = trainAddon(getProjectsFile(), project);
  if (!cfg) return NextResponse.json({ error: 'The train add-on is not enabled for this project (Settings → Add-ons).', enabled: false }, { status: 403 });
  return { project, cfg, datasetsDir: trainDatasetsDir(project, cfg) };
}

/** The DB the CLI writes training runs to (created on first use, like the CLI does). */
export function withTrainDb<T>(fn: (db: Database.Database) => T): T {
  const db = new Database(getDbPath());
  try {
    ensureTrainSchema(db);
    return fn(db);
  } finally {
    db.close();
  }
}

/** Backups of adopted files go next to the DB, outside every project. */
export const trainDataDir = (): string => dirname(getDbPath());

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// ---------- background runs (a training takes tens of minutes: the dashboard starts the CLI and shows the log) ----------

export interface TrainJob {
  id: string;
  project: string;
  target: string;
  status: 'running' | 'done' | 'error';
  startedAt: string;
  finishedAt: string | null;
  exitCode: number | null;
  log: string;
}

const g = globalThis as unknown as { __trainJobs?: Map<string, TrainJob & { child?: ChildProcess }> };
const jobs = (g.__trainJobs ??= new Map());
const MAX_LOG = 12000;

export function listTrainJobs(project: string): TrainJob[] {
  return [...jobs.values()].filter((j) => j.project === project).map(({ child: _c, ...j }) => j).sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 10);
}

export function startTrainJob(project: string, target: string, args: string[]): TrainJob {
  if ([...jobs.values()].some((j) => j.project === project && j.status === 'running')) throw new Error('a training run is already in progress for this project');
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  // the CLI writes to the same DB the dashboard reads
  const child = spawn(process.execPath, [getCliPath(), ...args], { cwd: getRepoRoot(), env: process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const job: TrainJob & { child?: ChildProcess } = { id, project, target, status: 'running', startedAt: new Date().toISOString(), finishedAt: null, exitCode: null, log: '', child };
  const append = (d: Buffer): void => {
    job.log = (job.log + d.toString()).slice(-MAX_LOG);
  };
  child.stdout?.on('data', append);
  child.stderr?.on('data', append);
  child.on('close', (code) => {
    job.status = code === 0 ? 'done' : 'error';
    job.exitCode = code;
    job.finishedAt = new Date().toISOString();
    delete job.child;
  });
  child.on('error', (e) => {
    job.status = 'error';
    job.log += `\n${e.message}`;
    job.finishedAt = new Date().toISOString();
  });
  jobs.set(id, job);
  while (jobs.size > 40) jobs.delete(jobs.keys().next().value as string);
  const { child: _x, ...pub } = job;
  return pub;
}

/** What a run would cost, without starting it: the CLI's own `--dry-run` output. */
export function trainEstimate(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [getCliPath(), ...args], { cwd: getRepoRoot(), env: process.env, timeout: 60_000, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || stdout || err.message).toString().trim().slice(0, 800)));
      else resolve(stdout.toString());
    });
  });
}

/** The root sessions stored for a project (imported on the Sessions page; already normalised, secrets masked). */
export function storedRootSessions(project: string): Session[] {
  const dir = resolveSessionsDir({ dbPath: getDbPath() });
  const key = projectKey(resolve(project));
  return listSessions(dir, key)
    .filter((h) => h.root && !h.unreadable)
    .map((h) => getSession(dir, key, h.id))
    .filter((x): x is Session => x !== undefined);
}
