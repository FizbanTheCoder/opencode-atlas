import type { Turn } from './model.js';

/**
 * Workflow stage detection (S24). Orchestrated agents usually print their own state line (`STATE  phase: CHECKPOINT_A | cycle: 1/3`).
 * The convention is generic — `phase: X` / `cycle: n/m` anywhere in an assistant's text — so no agent names are hard-coded.
 * Without such a line the stage stays undefined and views fall back to the agent and the turn index.
 */
const PHASE_RE = /\bphase\s*[:=]\s*([A-Za-z][A-Za-z0-9_-]*)/gi;
const CYCLE_RE = /\bcycle\s*[:=]\s*(\d+)\s*\/\s*(\d+)/gi;

export function detectStage(text: string): string | undefined {
  let last: string | undefined;
  for (const m of text.matchAll(PHASE_RE)) last = m[1];
  return last;
}

export interface CycleCounter {
  n: number;
  m: number;
}

/** Last `cycle: n/m` counter in the text. */
export function detectCycle(text: string): CycleCounter | undefined {
  let last: CycleCounter | undefined;
  for (const m of text.matchAll(CYCLE_RE)) last = { n: Number(m[1]), m: Number(m[2]) };
  return last;
}

/**
 * Sets `turn.stage` on every turn: the stage announced in the turn's own text, else carried forward from earlier turns.
 * (A turn's tool calls ran *before* the text that announces the next stage, so views use the previous turn's stage for them.)
 */
export function assignStages(turns: Turn[]): void {
  let current: string | undefined;
  for (const t of turns) {
    if (t.role === 'assistant') {
      const found = detectStage(t.text);
      if (found) current = found;
    }
    if (current) t.stage = current;
  }
}

/** Stage in force while the turn's tool calls ran (= the stage after the previous turn). */
export function stageBefore(turns: Turn[], index: number): string | undefined {
  for (let i = index - 1; i >= 0; i--) if (turns[i]!.stage) return turns[i]!.stage;
  return undefined;
}
