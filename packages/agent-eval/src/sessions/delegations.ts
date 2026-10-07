import { totalTokens, type Session, type ToolCall, type Turn } from './model.js';
import { hash } from './util.js';

/**
 * The delegation ledger (S26a): every `task` call of a session as one record — who called whom, when, how long it took, what it
 * cost (the whole subtree when the child sessions are imported) — plus the pauses between turns. Computed once, used by the
 * flow rules (rework, idle gaps, sequential delegations …) and by the savings advice.
 */

export interface Delegation {
  sessionId: string;
  callId: string;
  turnIndex: number;
  /** Which request of the user the delegation belongs to (0 = before the first user message, then +1 per user turn). */
  window: number;
  caller?: string;
  callee: string;
  childId?: string;
  childLoaded: boolean;
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
  prompt: string;
  promptChars: number;
  promptHash: string;
  /** What came back to the caller (task result text, capped). */
  result: string;
  /** Tokens of the child session and everything below it; undefined when the child is not imported. */
  childTokens?: number;
  /** Context size of the first model call of the child (its fixed start-up cost); undefined when not imported. */
  childStartContext?: number;
}

export interface TurnGap {
  /** Turn after the pause. */
  turnIndex: number;
  role: Turn['role'];
  gapMs: number;
}

export const shortAgent = (name: string): string => name.toLowerCase().split('/').pop() ?? name.toLowerCase();

/** Tokens of a session and of all its imported descendants. */
export function subtreeTokens(session: Session, loaded: ReadonlyMap<string, Session>): number {
  const seen = new Set<string>();
  const walk = (s: Session): number => {
    if (seen.has(s.id)) return 0;
    seen.add(s.id);
    let n = totalTokens(s.totals.tokens);
    for (const c of s.children) {
      const child = loaded.get(c);
      if (child) n += walk(child);
    }
    return n;
  };
  return walk(session);
}

/** Input + cache tokens of the first assistant turn that reports tokens: what the agent carries before doing any work. */
export function startContext(session: Session): number | undefined {
  for (const t of session.turns) {
    if (t.role !== 'assistant' || !t.tokens) continue;
    const n = t.tokens.input + t.tokens.cacheRead + t.tokens.cacheWrite;
    if (n > 0) return n;
  }
  return undefined;
}

const RESULT_RE = /<task_result>\s*([\s\S]*?)\s*<\/task_result>/;

/**
 * `wholeSession`: treat the session as one request. A subagent session is resumed by its parent with new "user" messages, which
 * are the parent's instructions and not separate requests of a human.
 */
export function delegationsOf(session: Session, loaded: ReadonlyMap<string, Session>, opts: { wholeSession?: boolean } = {}): Delegation[] {
  const out: Delegation[] = [];
  let window = 0;
  for (const turn of session.turns) {
    if (turn.role === 'user') {
      if (!opts.wholeSession) window++;
      continue;
    }
    for (const call of turn.toolCalls) {
      if (call.tool !== 'task' || !call.subagent) continue;
      out.push(toDelegation(session, loaded, turn, call, window));
    }
  }
  return out;
}

function toDelegation(session: Session, loaded: ReadonlyMap<string, Session>, turn: Turn, call: ToolCall, window: number): Delegation {
  const prompt = typeof call.input['prompt'] === 'string' ? call.input['prompt'] : call.inputText;
  const child = call.childSessionId ? loaded.get(call.childSessionId) : undefined;
  const startContextOfChild = child ? startContext(child) : undefined;
  return {
    sessionId: session.id,
    callId: call.id,
    turnIndex: turn.index,
    window,
    ...(turn.agent ? { caller: turn.agent } : {}),
    callee: call.subagent!,
    ...(call.childSessionId ? { childId: call.childSessionId } : {}),
    childLoaded: child !== undefined,
    ...(call.startedAt !== undefined ? { startedAt: call.startedAt } : {}),
    ...(call.endedAt !== undefined ? { endedAt: call.endedAt } : {}),
    ...(call.durationMs !== undefined ? { durationMs: call.durationMs } : call.startedAt !== undefined && call.endedAt !== undefined ? { durationMs: call.endedAt - call.startedAt } : {}),
    prompt,
    promptChars: prompt.length,
    promptHash: hash(prompt),
    result: (RESULT_RE.exec(call.outputText)?.[1] ?? call.outputText).trim(),
    ...(child ? { childTokens: subtreeTokens(child, loaded) } : {}),
    ...(startContextOfChild !== undefined ? { childStartContext: startContextOfChild } : {}),
  };
}

const endOf = (t: Turn): number | undefined => t.completedAt ?? (t.createdAt !== undefined ? t.createdAt + (t.durationMs ?? 0) : undefined);

/** Pauses between consecutive turns (only where both timestamps exist and time moved forward). */
export function turnGaps(session: Session): TurnGap[] {
  const out: TurnGap[] = [];
  for (let i = 1; i < session.turns.length; i++) {
    const prev = session.turns[i - 1]!;
    const cur = session.turns[i]!;
    const end = endOf(prev);
    if (end === undefined || cur.createdAt === undefined) continue;
    const gap = cur.createdAt - end;
    if (gap > 0) out.push({ turnIndex: cur.index, role: cur.role, gapMs: gap });
  }
  return out;
}
