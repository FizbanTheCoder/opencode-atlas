import { describe, it, expect } from 'vitest';
import { summarizeJobOutcome } from '../../src/dashboard/lib/job-outcome.js';

/**
 * #57 — a finished run has to say what happened.
 *
 * The Run page used to render nothing about a job that ended in an error: the global
 * LiveJobsStrip only shows live jobs, so the log disappeared exactly when the user needed it.
 */

describe('summarizeJobOutcome', () => {
  it('reports a failed run with its exit code and the line that names the cause', () => {
    const outcome = summarizeJobOutcome({
      status: 'error',
      exitCode: 1,
      error: null,
      log: [
        'invalid spec skipped: evals/broken.eval.yaml: failed in broken.eval.yaml: parse error',
        'failed in broken.eval.yaml: Missing closing "quote at line 6, column 1:',
      ].join('\n'),
    });

    expect(outcome.level).toBe('error');
    expect(outcome.title).toContain('exit 1');
    expect(outcome.detail).toContain('broken.eval.yaml');
  });

  it('prefers the spawn error over the log when the runner could not be started', () => {
    const outcome = summarizeJobOutcome({
      status: 'error',
      exitCode: null,
      error: 'spawn opencode ENOENT',
      log: 'some output',
    });

    expect(outcome.level).toBe('error');
    expect(outcome.title).toBe('Run failed');
    expect(outcome.detail).toBe('spawn opencode ENOENT');
  });

  it('warns about spec files that were skipped although the run itself succeeded', () => {
    const outcome = summarizeJobOutcome({
      status: 'done',
      exitCode: 0,
      error: null,
      log: ['invalid spec skipped: evals/broken.eval.yaml: parse error', '1/1 passed'].join('\n'),
    });

    expect(outcome.level).toBe('warning');
    expect(outcome.title).toContain('1 spec file(s) were skipped');
    expect(outcome.detail).toContain('broken.eval.yaml');
  });

  it('reports a cancelled run as a warning', () => {
    const outcome = summarizeJobOutcome({
      status: 'cancelled',
      exitCode: null,
      error: null,
      log: 'aborted by the user',
    });

    expect(outcome.level).toBe('warning');
    expect(outcome.title).toContain('cancelled');
  });

  it('says nothing is wrong when the run finished cleanly', () => {
    const outcome = summarizeJobOutcome({
      status: 'done',
      exitCode: 0,
      error: null,
      log: '1/1 passed',
    });

    expect(outcome.level).toBe('ok');
    expect(outcome.detail).toBe('');
  });
});
