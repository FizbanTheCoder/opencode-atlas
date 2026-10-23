import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  applyProgressEvent,
  emptyProgress,
  parseProgressLine,
  type ProgressSnapshot,
} from './progress';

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
  /**
   * Batch id of this invocation (#50). Generated once per job and passed to the
   * CLI as `--job-id`, so it lands on every `runs.job_id` the job writes and the
   * resulting rows collapse into a single run.
   */
  jobId: string;
  error?: string;
  progress: ProgressSnapshot;
}

export interface JobRecord extends JobPublic {
  pending: string;
  /** Characters cut from the head of `log` once it exceeded MAX_JOB_LOG_CHARS (S15). */
  logTruncated?: number;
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
  /** Batch id to stamp on this invocation's runs (#50); minted when omitted. */
  jobId?: string;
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
    // #50: same value the CLI stamps into runs.job_id for this invocation.
    jobId: init.jobId ?? randomUUID(),
    progress: emptyProgress(),
    pending: '',
    cancelled: false,
    child: null,
  };
}

/** The log as the UI sees it: never more than the last MAX_JOB_LOG_CHARS, with a marker when anything was dropped. */
function publicLog(job: JobRecord): { log: string } {
  const extra = Math.max(0, job.log.length - MAX_JOB_LOG_CHARS); // the stored log may hold a little more than it shows (see appendLog)
  const dropped = (job.logTruncated ?? 0) + extra;
  const tail = extra > 0 ? job.log.slice(extra) : job.log;
  return { log: dropped > 0 ? `[… ${dropped} earlier characters dropped — the log keeps the last ${MAX_JOB_LOG_CHARS}]\n${tail}` : tail };
}

export function toPublicJob(job: JobRecord): JobPublic {
  return {
    id: job.id,
    status: job.status,
    ...publicLog(job),
    exitCode: job.exitCode,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    projectPath: job.projectPath,
    evalsDir: job.evalsDir,
    runIds: job.runIds,
    jobId: job.jobId,
    ...(job.error ? { error: job.error } : {}),
    progress: job.progress,
  };
}

/** A job log keeps its tail only (S15): a chatty run must not grow a string the UI polls and re-sends every second. */
export const MAX_JOB_LOG_CHARS = 400_000;
/** A line without a newline is cut here instead of buffering forever. */
export const MAX_PENDING_CHARS = 64_000;

/**
 * The stored log may run up to this far past MAX_JOB_LOG_CHARS before it is cut back, so a chatty run copies the buffer once per
 * ~50 KB of output instead of once per line (that was quadratic: 20 000 lines took seconds); the UI never sees more than the maximum.
 */
const LOG_SLACK_CHARS = 50_000;

function appendLog(job: JobRecord, text: string): void {
  job.log += text;
  if (job.log.length > MAX_JOB_LOG_CHARS + LOG_SLACK_CHARS) {
    const dropped = job.log.length - MAX_JOB_LOG_CHARS;
    job.log = job.log.slice(dropped);
    job.logTruncated = (job.logTruncated ?? 0) + dropped;
  }
}

export function appendJobOutput(job: JobRecord, chunk: string): void {
  job.pending += chunk;
  if (job.pending.length > MAX_PENDING_CHARS && job.pending.indexOf('\n') < 0) {
    const head = job.pending.slice(0, MAX_PENDING_CHARS);
    job.pending = '';
    ingestLine(job, head);
    return;
  }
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
    if (event.type === 'run-done' && event.runId && !job.runIds.includes(event.runId)) {
      job.runIds.push(event.runId);
    }
    return;
  }
  appendLog(job, `${line}\n`);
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
  /** Batch id for this invocation (#50); must be the one already in `args` as `--job-id`. */
  jobId?: string;
  /** Arguments passed to `node` (typically `[cliPath, 'run', ...flags]`). */
  args?: string[];
  repoRoot?: string;
  env?: NodeJS.ProcessEnv;
  spawnChild?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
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
    ...(opts.jobId ? { jobId: opts.jobId } : {}),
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
