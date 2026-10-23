export type JobStatus = 'running' | 'done' | 'error' | 'cancelled';

export interface JobProgressCase {
  spec: string;
  caseId: string;
  repeat: number;
  status: string;
  durationMs?: number;
}

export interface JobProgress {
  total: number;
  completed: number;
  percent: number;
  current: { spec: string; caseId: string; repeat: number } | null;
  specs: Array<{ name: string; cases: number }>;
  cases: JobProgressCase[];
}

export interface EvalJob {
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
   * Batch id of this invocation (#50) — the same value stamped into
   * `runs.job_id` by the CLI. `runIds` is every run row this job produced;
   * `jobId` is what makes them one run. Optional because a client can build an
   * optimistic job placeholder before the server has answered.
   */
  jobId?: string;
  error?: string;
  progress: JobProgress;
}

export function jobStatusColor(status: string): string {
  if (status === 'done' || status === 'pass') return '#22c55e';
  if (status === 'error' || status === 'fail') return '#ef4444';
  if (status === 'cancelled') return '#94a3b8';
  return '#f59e0b';
}

export function formatCaseLabel(row: {
  spec: string;
  caseId: string;
  repeat: number;
}): string {
  const repeat = row.repeat > 0 ? ` #${row.repeat + 1}` : '';
  return `${row.spec} / ${row.caseId}${repeat}`;
}
