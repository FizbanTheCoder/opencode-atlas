import type { TraceEntry } from '../types.js';

/**
 * Adapter `TraceEntry[] → messages` in the shape openevals' trajectory judges
 * consume (OpenAI-style chat turns with `tool_calls`). agent-eval keeps its own
 * judge, so the messages are also rendered to a compact transcript here —
 * `renderTrajectory` is what `trajectory-judge` puts in the prompt.
 */
export interface TrajectoryToolCall {
  name: string;
  args: string;
}

export interface TrajectoryMessage {
  role: 'assistant' | 'tool';
  /** Agent that produced the turn (orchestrator or a nested subagent). */
  agent?: string;
  /** Step kind from the trace (`tool_call`, `file_read`, `file_write`, `subagent`). */
  kind: TraceEntry['type'];
  /** For role=tool: the tool / subagent the result came from. */
  name?: string;
  content?: string;
  tool_calls?: TrajectoryToolCall[];
}

/** Steps the transcript must keep when the budget is tight (delegations and writes are what architects audit). */
const PRIORITY_TYPES: ReadonlySet<TraceEntry['type']> = new Set(['subagent', 'file_write']);

/** `model_call` entries carry only tokens/cost; they are not steps of the trajectory. */
function isStep(e: TraceEntry): boolean {
  return e.type !== 'model_call';
}

/**
 * Convert a flat agent-eval trace into chat-style messages: one assistant turn
 * with a single tool call per step, followed by a tool turn with its output.
 * Delegations become a `delegate:<subagent>` call whose args are the subagent prompt.
 */
export function traceToMessages(trace: TraceEntry[]): TrajectoryMessage[] {
  const out: TrajectoryMessage[] = [];
  for (const e of trace) {
    if (!isStep(e)) continue;
    const callName = e.type === 'subagent' ? `delegate:${e.name}` : e.name;
    out.push({
      role: 'assistant',
      agent: e.type === 'subagent' ? e.parentAgent : e.agent,
      kind: e.type,
      tool_calls: [{ name: callName, args: e.input ?? '' }],
    });
    if (e.output !== undefined) {
      out.push({ role: 'tool', agent: e.agent, kind: e.type, name: callName, content: e.output });
    }
  }
  return out;
}

export interface RenderOptions {
  /** Total budget in characters (default 48 000, roughly 12k tokens). */
  maxChars?: number;
  /** Name used for entries without `agent` (the primary agent of the run). */
  rootAgent?: string;
}

export const DEFAULT_MAX_CHARS = 48_000;
/** Per-step cap for priority steps when the transcript must shrink. */
const PRIORITY_STEP_CAP = 2_000;
/** Smallest per-step cap for ordinary steps before we start dropping steps. */
const MIN_STEP_CAP = 160;

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 1) return '…';
  const head = Math.ceil((max - 1) * 0.7);
  const tail = max - 1 - head;
  return `${text.slice(0, head)}…${tail > 0 ? text.slice(text.length - tail) : ''}`;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

interface Step {
  index: number;
  priority: boolean;
  head: string;
  input: string;
  output: string;
}

function toStep(e: TraceEntry, index: number, rootAgent: string): Step {
  const actor = e.type === 'subagent' ? (e.parentAgent ?? rootAgent) : (e.agent ?? rootAgent);
  const label =
    e.type === 'subagent'
      ? `delegate → ${e.name}`
      : e.type === 'file_read'
        ? `read ${e.name}`
        : e.type === 'file_write'
          ? `write ${e.name}`
          : `tool ${e.name}`;
  const dur = e.duration > 0 ? ` (${Math.round(e.duration)} ms)` : '';
  return {
    index,
    priority: PRIORITY_TYPES.has(e.type),
    head: `${index}. [${actor}] ${label}${dur}`,
    input: e.input ? oneLine(e.input) : '',
    output: e.output ? oneLine(e.output) : '',
  };
}

function renderStep(s: Step, cap: number): string {
  const parts = [s.head];
  const inCap = Math.max(40, Math.floor(cap * 0.6));
  const outCap = Math.max(40, cap - Math.floor(cap * 0.6));
  if (s.input) parts.push(`   in:  ${clip(s.input, inCap)}`);
  if (s.output) parts.push(`   out: ${clip(s.output, outCap)}`);
  return parts.join('\n');
}

/**
 * Render the trajectory as a numbered transcript bounded by `maxChars`.
 *
 * Unlike `guideline-check` (which cuts every input at 200 chars) the full text
 * is kept while it fits. When it does not, subagent delegations and file writes
 * keep up to 2 000 chars each and the other steps share the remainder; if even
 * that overflows, ordinary steps from the middle of the run are elided with an
 * explicit "N steps omitted" marker so the judge knows what it did not see.
 */
export function renderTrajectory(trace: TraceEntry[], opts: RenderOptions = {}): string {
  const maxChars = opts.maxChars ?? DEFAULT_MAX_CHARS;
  const rootAgent = opts.rootAgent ?? 'agent';
  const steps = trace.filter(isStep).map((e, i) => toStep(e, i + 1, rootAgent));
  if (steps.length === 0) return '(no tool calls, file operations or delegations were recorded)';

  const full = steps.map((s) => renderStep(s, Number.MAX_SAFE_INTEGER)).join('\n');
  if (full.length <= maxChars) return full;

  // Priority steps first, bounded per step; ordinary steps share what is left.
  const priority = steps.filter((s) => s.priority);
  const ordinary = steps.filter((s) => !s.priority);
  const priorityText = priority.reduce((sum, s) => sum + renderStep(s, PRIORITY_STEP_CAP).length + 1, 0);
  const remaining = Math.max(0, maxChars - priorityText);
  const sharedCap = ordinary.length ? Math.floor(remaining / ordinary.length) : 0;

  const build = (kept: Step[], cap: number): string => {
    const keptIdx = new Set(kept.map((s) => s.index));
    const lines: string[] = [];
    let omitted = 0;
    const flushOmitted = () => {
      if (omitted > 0) {
        lines.push(`   … ${omitted} ordinary step${omitted === 1 ? '' : 's'} omitted (transcript budget) …`);
        omitted = 0;
      }
    };
    for (const s of steps) {
      if (s.priority) {
        flushOmitted();
        lines.push(renderStep(s, PRIORITY_STEP_CAP));
      } else if (keptIdx.has(s.index)) {
        flushOmitted();
        lines.push(renderStep(s, cap));
      } else {
        omitted += 1;
      }
    }
    flushOmitted();
    return lines.join('\n');
  };

  if (sharedCap >= MIN_STEP_CAP) {
    const text = build(ordinary, sharedCap);
    if (text.length <= maxChars) return text;
  }

  // Too many ordinary steps: keep MIN_STEP_CAP each and drop from the middle
  // (first/last stay for context) until the transcript fits.
  let kept = [...ordinary];
  let text = build(kept, MIN_STEP_CAP);
  while (text.length > maxChars && kept.length > 2) {
    kept.splice(Math.floor(kept.length / 2), 1);
    text = build(kept, MIN_STEP_CAP);
  }
  if (text.length > maxChars && kept.length > 0) {
    kept = [];
    text = build(kept, MIN_STEP_CAP);
  }
  return text.length <= maxChars ? text : clip(text, maxChars);
}
