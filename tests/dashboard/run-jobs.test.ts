import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { formatProgressLine, type ProgressEvent } from '../../src/eval/progress.js';
import {
  resetJobStore,
  appendJobOutput,
  createJobRecord,
  startEvalJob,
  getJob,
  listJobs,
  cancelJob,
  toPublicJob,
} from '../../src/dashboard/lib/run-jobs.js';

describe('appendJobOutput', () => {
  it('strips progress lines from the human log and updates percent', () => {
    const job = createJobRecord({ projectPath: '/proj', evalsDir: '/proj/evals' });
    const plan: ProgressEvent = {
      type: 'plan',
      total: 2,
      specs: [{ name: 'calculator', cases: 2 }],
    };
    const done: ProgressEvent = {
      type: 'case-done',
      index: 0,
      total: 2,
      spec: 'calculator',
      caseId: 'tc001_add',
      repeat: 0,
      status: 'pass',
      durationMs: 40,
      completed: 1,
    };
    appendJobOutput(job, `hello\n${formatProgressLine(plan)}\n`);
    appendJobOutput(job, `${formatProgressLine(done).slice(0, 12)}`);
    appendJobOutput(job, `${formatProgressLine(done).slice(12)}\nworld\n`);
    const pub = toPublicJob(job);
    expect(pub.log).toBe('hello\nworld\n');
    expect(pub.progress.total).toBe(2);
    expect(pub.progress.completed).toBe(1);
    expect(pub.progress.percent).toBe(50);
  });

  it('collects runIds from run-done progress events instead of a table-wide id diff', () => {
    const job = createJobRecord({ projectPath: '/proj', evalsDir: '/proj/evals' });
    const done: ProgressEvent = {
      type: 'run-done',
      spec: 'calculator',
      runId: 'run-abc',
      status: 'pass',
      completed: 2,
      total: 2,
    };
    appendJobOutput(job, `${formatProgressLine(done)}\n`);
    appendJobOutput(job, `${formatProgressLine(done)}\n`);
    expect(toPublicJob(job).runIds).toEqual(['run-abc']);
  });
});

describe('startEvalJob / cancelJob', () => {
  beforeEach(() => resetJobStore());
  afterEach(() => resetJobStore());

  it('lists a running job and cancel stops the child process', async () => {
    const job = startEvalJob({
      projectPath: '/proj',
      evalsDir: '/proj/evals',
      spawnChild: (_cmd, _args, opts) =>
        spawn(
          process.execPath,
          [
            '-e',
            'setInterval(() => console.log("tick"), 200); setTimeout(() => {}, 30000);',
          ],
          opts,
        ),
    });

    expect(job.status).toBe('running');
    expect(listJobs().map((j) => j.id)).toContain(job.id);
    expect(getJob(job.id)?.status).toBe('running');

    const cancelled = cancelJob(job.id);
    expect(cancelled.status).toBe('cancelled');
    await expect.poll(() => getJob(job.id)?.finishedAt, { timeout: 8000 }).not.toBeNull();
    expect(getJob(job.id)?.status).toBe('cancelled');
  });

  it('returns not-found when cancelling an unknown job', () => {
    expect(() => cancelJob('missing')).toThrow(/not found/i);
  });
});
