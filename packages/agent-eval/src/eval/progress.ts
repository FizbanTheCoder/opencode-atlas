/**
 * Machine-readable progress events emitted by `agent-eval run` on stderr.
 * The dashboard parses these to show live percent / current case without
 * scraping the human terminal report.
 */

export const PROGRESS_PREFIX = 'agent-eval:progress';

export type ProgressCaseStatus = 'running' | 'pass' | 'fail' | 'error' | 'timeout';

export interface ProgressSpecPlan {
  name: string;
  cases: number;
}

export type ProgressEvent =
  | { type: 'plan'; total: number; specs: ProgressSpecPlan[] }
  | {
      type: 'case-start';
      index: number;
      total: number;
      spec: string;
      caseId: string;
      repeat: number;
    }
  | {
      type: 'case-done';
      index: number;
      total: number;
      spec: string;
      caseId: string;
      repeat: number;
      status: ProgressCaseStatus;
      durationMs: number;
      completed: number;
    }
  | {
      type: 'run-done';
      spec: string;
      runId: string;
      status: string;
      completed: number;
      total: number;
    }
  | { type: 'error'; message: string; completed: number; total: number };

export interface ProgressCaseRow {
  spec: string;
  caseId: string;
  repeat: number;
  status: ProgressCaseStatus;
  durationMs?: number;
}

export interface ProgressSnapshot {
  total: number;
  completed: number;
  percent: number;
  current: { spec: string; caseId: string; repeat: number } | null;
  specs: ProgressSpecPlan[];
  cases: ProgressCaseRow[];
}

export function emptyProgress(): ProgressSnapshot {
  return {
    total: 0,
    completed: 0,
    percent: 0,
    current: null,
    specs: [],
    cases: [],
  };
}

export function percentComplete(completed: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  const pct = (completed / total) * 100;
  if (!Number.isFinite(pct) || pct < 0) return 0;
  return Math.min(100, Math.round(pct));
}

export function formatProgressLine(event: ProgressEvent): string {
  return `${PROGRESS_PREFIX} ${JSON.stringify(event)}`;
}

export function parseProgressLine(line: string): ProgressEvent | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith(`${PROGRESS_PREFIX} `)) return null;
  const raw = trimmed.slice(PROGRESS_PREFIX.length + 1);
  try {
    const parsed = JSON.parse(raw) as ProgressEvent;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function upsertCase(cases: ProgressCaseRow[], row: ProgressCaseRow): ProgressCaseRow[] {
  const idx = cases.findIndex(
    (c) => c.spec === row.spec && c.caseId === row.caseId && c.repeat === row.repeat,
  );
  if (idx < 0) return [...cases, row];
  const next = [...cases];
  next[idx] = { ...next[idx]!, ...row };
  return next;
}

export function applyProgressEvent(
  state: ProgressSnapshot,
  event: ProgressEvent,
): ProgressSnapshot {
  switch (event.type) {
    case 'plan':
      return {
        ...state,
        total: event.total,
        specs: event.specs,
        percent: percentComplete(state.completed, event.total),
      };
    case 'case-start':
      return {
        ...state,
        total: event.total || state.total,
        current: { spec: event.spec, caseId: event.caseId, repeat: event.repeat },
        cases: upsertCase(state.cases, {
          spec: event.spec,
          caseId: event.caseId,
          repeat: event.repeat,
          status: 'running',
        }),
      };
    case 'case-done': {
      const total = event.total || state.total;
      const currentMatches =
        state.current?.spec === event.spec &&
        state.current.caseId === event.caseId &&
        state.current.repeat === event.repeat;
      return {
        ...state,
        total,
        completed: event.completed,
        percent: percentComplete(event.completed, total),
        current: currentMatches ? null : state.current,
        cases: upsertCase(state.cases, {
          spec: event.spec,
          caseId: event.caseId,
          repeat: event.repeat,
          status: event.status,
          durationMs: event.durationMs,
        }),
      };
    }
    case 'run-done':
      return {
        ...state,
        total: event.total || state.total,
        completed: event.completed,
        percent: percentComplete(event.completed, event.total || state.total),
      };
    case 'error':
      return {
        ...state,
        total: event.total || state.total,
        completed: event.completed,
        percent: percentComplete(event.completed, event.total || state.total),
      };
    default:
      return state;
  }
}

/** Fold every `agent-eval:progress` line in a captured log into a snapshot. */
export function reduceProgressLog(log: string): ProgressSnapshot {
  let state = emptyProgress();
  for (const line of log.split(/\r?\n/)) {
    const event = parseProgressLine(line);
    if (event) state = applyProgressEvent(state, event);
  }
  return state;
}

export function emitProgress(event: ProgressEvent, stream: NodeJS.WritableStream = process.stderr): void {
  stream.write(`${formatProgressLine(event)}\n`);
}
