import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  applyProgressEvent,
  emptyProgress,
  parseProgressLine,
  type ProgressSnapshot,
} from '../../eval/progress.js';

export type JobStatus = 'running' | 'done' | 'error' | 'cancelled';

export interface JobPublic {
  id: string;
  status: JobStatus;
  log: string;
  exitCode: number | null;
  startedAt: string;
  finishedAt: string | null;
  projectPath: string;
  evalsDir: string;
  runIds: string[];
  error?: string;
  progress: ProgressSnapshot;
}

export interface JobRecord extends JobPublic {
  pending: string;
  cancelled: boolean;
  child: ChildProcess | null;
}

const jobs = new Map<string, JobRecord>();
const MAX_JOBS = 50;

export function resetJobStore(): void {
  for (const job of jobs.values()) {
    if (job.child?.pid && job.status === 'running') {
      killProcessTree(job.child);
    }
  }
  jobs.clear();
}

export function createJobRecord(init: {
  projectPath: string;
  evalsDir: string;
}): JobRecord {
  return {
    id: randomUUID(),
    status: 'running',
    log: '',
    exitCode: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    projectPath: init.projectPath,
    evalsDir: init.evalsDir,
    runIds: [],
    progress: emptyProgress(),
    pending: '',
    cancelled: false,
    child: null,
  };
}

export function toPublicJob(job: JobRecord): JobPublic {
  return {
    id: job.id,
    status: job.status,
    log: job.log,
    exitCode: job.exitCode,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    projectPath: job.projectPath,
    evalsDir: job.evalsDir,
    runIds: job.runIds,
    ...(job.error ? { error: job.error } : {}),
    progress: job.progress,
  };
}

export function appendJobOutput(job: JobRecord, chunk: string): void {
  job.pending += chunk;
  let newline = job.pending.indexOf('\n');
  while (newline >= 0) {
    const line = job.pending.slice(0, newline);
    job.pending = job.pending.slice(newline + 1);
    ingestLine(job, line);
    newline = job.pending.indexOf('\n');
  }
}

function ingestLine(job: JobRecord, line: string): void {
  const event = parseProgressLine(line.replace(/\r$/, ''));
  if (event) {
    job.progress = applyProgressEvent(job.progress, event);
    return;
  }
  job.log += `${line}\n`;
}

function flushPending(job: JobRecord): void {
  if (!job.pending) return;
  ingestLine(job, job.pending);
  job.pending = '';
}

export function killProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid) {
    child.kill();
    return;
  }
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F']);
    return;
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      /* already gone */
    }
  }
  setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    }
  }, 1500);
}

export interface StartEvalJobOptions {
  projectPath: string;
  evalsDir: string;
  /** Arguments passed to `node` (typically `[cliPath, 'run', ...flags]`). */
  args?: string[];
  repoRoot?: string;
  env?: NodeJS.ProcessEnv;
  spawnChild?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  resolveNewRunIds?: () => string[];
}

function pruneJobs(): void {
  if (jobs.size <= MAX_JOBS) return;
  const finished = [...jobs.values()]
    .filter((j) => j.status !== 'running')
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const extra = jobs.size - MAX_JOBS;
  for (const job of finished.slice(0, extra)) {
    jobs.delete(job.id);
  }
}

export function startEvalJob(opts: StartEvalJobOptions): JobPublic {
  const job = createJobRecord({
    projectPath: opts.projectPath,
    evalsDir: opts.evalsDir,
  });
  jobs.set(job.id, job);
  pruneJobs();

  const spawnChild = opts.spawnChild ?? spawn;
  const spawnOpts: SpawnOptions = {
    cwd: opts.repoRoot,
    env: opts.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  };
  const child = spawnChild(process.execPath, opts.args ?? [], spawnOpts);
  job.child = child;

  child.stdout?.on('data', (d: Buffer) => appendJobOutput(job, d.toString()));
  child.stderr?.on('data', (d: Buffer) => appendJobOutput(job, d.toString()));
  child.on('error', (err) => {
    job.error = err.message;
    if (job.status === 'running') job.status = 'error';
    job.finishedAt = job.finishedAt ?? new Date().toISOString();
  });
  child.on('close', (code) => {
    flushPending(job);
    job.exitCode = code;
    job.finishedAt = new Date().toISOString();
    job.child = null;
    try {
      job.runIds = opts.resolveNewRunIds?.() ?? job.runIds;
    } catch {
      /* keep existing runIds */
    }
    if (job.cancelled) {
      job.status = 'cancelled';
    } else if (job.status !== 'error') {
      job.status = code === 0 ? 'done' : 'error';
    }
  });

  return toPublicJob(job);
}

export function getJob(id: string): JobPublic | undefined {
  const job = jobs.get(id);
  return job ? toPublicJob(job) : undefined;
}

export function listJobs(): JobPublic[] {
  return [...jobs.values()]
    .sort((a, b) => {
      if (a.status === 'running' && b.status !== 'running') return -1;
      if (a.status !== 'running' && b.status === 'running') return 1;
      return b.startedAt.localeCompare(a.startedAt);
    })
    .map(toPublicJob);
}

export function cancelJob(id: string): JobPublic {
  const job = jobs.get(id);
  if (!job) throw new Error('Job not found');
  if (job.status !== 'running') return toPublicJob(job);
  job.cancelled = true;
  job.status = 'cancelled';
  if (job.child) killProcessTree(job.child);
  return toPublicJob(job);
}
