import type { EvalJob } from './job-types';

/**
 * What a finished eval job means for the user — the one thing the Run page has to say out loud.
 *
 * #57: a run that died (a broken spec file, a missing runner, a crash) used to leave no trace in
 * the UI at all. The global LiveJobsStrip only renders live jobs, so the moment the job ended the
 * log disappeared with it and the Run page showed nothing but an empty progress bar. The outcome
 * is computed here, in a pure function, so it can be tested without a browser.
 */

export type JobOutcomeLevel = 'error' | 'warning' | 'ok';

export interface JobOutcome {
  level: JobOutcomeLevel;
  /** One line: what happened. */
  title: string;
  /** The cause, when there is one. */
  detail: string;
}

/** Lines in a run log that name a cause rather than describe progress. */
const CAUSE_RE = /failed in .*\.eval\.ya?ml|invalid spec skipped|no valid eval specs|error:|exception/i;

/** The marker the CLI prints for a spec file it had to skip. */
export const SKIPPED_SPEC_MARKER = 'invalid spec skipped';

export function summarizeJobOutcome(
  job: Pick<EvalJob, 'status' | 'exitCode' | 'log' | 'error'>,
): JobOutcome {
  const lines = job.log
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const skipped = lines.filter((line) => line.includes(SKIPPED_SPEC_MARKER));
  const causes = lines.filter((line) => CAUSE_RE.test(line));

  if (job.status === 'error') {
    // The cause is the *last* matching line: the CLI prints the skipped-file warnings first and
    // the fatal error last, so the last match is the one that actually killed the run.
    const detail = job.error ?? causes.at(-1) ?? lines.at(-1) ?? 'the run ended with an error';
    return {
      level: 'error',
      title: job.exitCode !== null ? `Run failed (exit ${job.exitCode})` : 'Run failed',
      detail,
    };
  }

  if (job.status === 'cancelled') {
    return {
      level: 'warning',
      title: 'Run cancelled',
      detail: lines.at(-1) ?? 'the run was cancelled',
    };
  }

  if (skipped.length > 0) {
    return {
      level: 'warning',
      title: `Run finished, but ${String(skipped.length)} spec file(s) were skipped`,
      detail: skipped.join(' · '),
    };
  }

  return { level: 'ok', title: 'Run finished', detail: '' };
}
