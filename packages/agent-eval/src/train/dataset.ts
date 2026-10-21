import type { AssertionDef } from '../types.js';

/**
 * Training dataset (F10): tasks with a split. `val` gates edits, `test` is only ever scored by the caller before and after
 * (never shown to the optimizer), `train` drives reflection. Splits are checked here so a leak fails before any model is paid for.
 */

export type Split = 'train' | 'val' | 'test';

/** Assertion types that look at the text of the reply only: an optimizer can satisfy them by writing that text (F11). */
export const SURFACE_TYPES: ReadonlySet<string> = new Set(['contains', 'not_contains', 'regex', 'schema']);

export const isSurfaceOnly = (assert: readonly AssertionDef[]): boolean => assert.length > 0 && assert.every((a) => SURFACE_TYPES.has(a.type));

export interface TrainTask {
  id: string;
  prompt: string;
  assert: AssertionDef[];
  split: Split;
  /** Real (from a recorded session or written by a person) or synthetic. Synthetic tasks may only be `train`. */
  origin?: 'real' | 'synthetic';
  /** Recorded session the task was taken from; tasks of one session must share a split. */
  sessionId?: string;
}

/** A val set smaller than this cannot tell a better skill from noise, so a warning is raised (not an error). */
export const MIN_VAL_TASKS = 10;

export interface DatasetCheck {
  errors: string[];
  warnings: string[];
}

export function checkDataset(tasks: readonly TrainTask[]): DatasetCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const ids = new Set<string>();
  const sessionSplit = new Map<string, Split>();
  for (const t of tasks) {
    if (ids.has(t.id)) errors.push(`duplicate task id: ${t.id}`);
    ids.add(t.id);
    if (!t.prompt.trim()) errors.push(`task ${t.id}: empty prompt`);
    if (t.assert.length === 0) errors.push(`task ${t.id}: no assertions — a task without a check scores nothing`);
    if (t.origin === 'synthetic' && t.split !== 'train') errors.push(`task ${t.id}: synthetic tasks may only be in train (is ${t.split})`);
    if (t.sessionId) {
      const seen = sessionSplit.get(t.sessionId);
      if (seen && seen !== t.split) errors.push(`session ${t.sessionId} is in both ${seen} and ${t.split} — one session, one split`);
      else sessionSplit.set(t.sessionId, t.split);
    }
  }
  const surface = tasks.filter((t) => isSurfaceOnly(t.assert)).map((t) => t.id);
  if (surface.length) warnings.push(`${surface.length} task(s) are checked only by text patterns (contains / regex / schema): an optimizer can pass them by writing that text instead of doing the task — ${surface.slice(0, 5).join(', ')}${surface.length > 5 ? ', …' : ''}`);
  const count = (s: Split): number => tasks.filter((t) => t.split === s).length;
  if (count('train') === 0) errors.push('no train tasks');
  if (count('val') === 0) errors.push('no val tasks — the gate has nothing to compare on');
  else if (count('val') < MIN_VAL_TASKS) warnings.push(`only ${count('val')} val tasks (< ${MIN_VAL_TASKS}): a gain may be noise`);
  if (count('test') === 0) warnings.push('no test tasks — the result cannot be measured on unseen tasks');
  return { errors, warnings };
}

export const bySplit = (tasks: readonly TrainTask[], split: Split): TrainTask[] => tasks.filter((t) => t.split === split);
