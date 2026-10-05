import { RULE_BY_ID, type Finding, type SessionThresholds } from './findings.js';
import { totalTokens, type Session, type ToolCall, type Turn } from './model.js';
import { stageBefore } from './stage.js';
import { estimateTokens } from './util.js';
import type { ExpectLookup } from './expect.js';

/** Structure queries the rules need; built from the atlas graph by link.ts (rules never import the graph themselves). */
export interface StructureLookup {
  /** Does the name (as used in a session) resolve to an agent of the project? */
  hasAgent(name: string): boolean;
  /** Is there a `delegates-to` edge from caller to callee (permission.task / @mention)? Names as used in sessions. */
  declaresDelegation(caller: string, callee: string): boolean;
}

export interface RuleContext {
  session: Session;
  /** Sessions already loaded for this analysis, by id (children of `session` are looked up here for real costs). */
  loaded: ReadonlyMap<string, Session>;
  structure?: StructureLookup;
  thresholds: SessionThresholds;
  /**
   * Root session = the conversation with the human. A child session (a subagent's) is answered to the parent agent, so rules about
   * what the *user* sees (raw JSON, “?”, no final answer) do not apply to it — its reply being JSON is the contract, not a flaw.
   */
  root: boolean;
  /** Expected behaviour (S25d): required steps per agent and the stage order; absent = those rules stay silent. */
  expect?: ExpectLookup;
}

export interface FlatCall {
  turn: Turn;
  call: ToolCall;
  seq: number;
}

export const flatCalls = (session: Session): FlatCall[] => {
  const out: FlatCall[] = [];
  for (const turn of session.turns) for (const call of turn.toolCalls) out.push({ turn, call, seq: out.length });
  return out;
};

/** Sorted, de-duplicated turn indexes (several calls can share one turn). */
export const uniq = (xs: number[]): number[] => [...new Set(xs)].sort((a, b) => a - b);

export const preview = (text: string, max = 200): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max)}…`;
};

export function mk(ctx: RuleContext, rule: string, turn: Turn | undefined, call: ToolCall | undefined, partial: Partial<Finding> & Pick<Finding, 'title' | 'detail'>): Finding {
  const info = RULE_BY_ID.get(rule);
  if (!info) throw new Error(`unknown rule ${rule}`);
  const f: Finding = {
    id: `${rule}:${ctx.session.id}:${turn?.index ?? '-'}:${call?.id ?? '-'}`,
    rule,
    category: info.category,
    severity: info.severity,
    sessionId: ctx.session.id,
    recommendation: info.recommendation,
    ...partial,
  };
  if (turn) {
    f.turnIndex = turn.index;
    if (turn.agent) f.agent = turn.agent;
    const stage = turn.stage ? (call ? stageBefore(ctx.session.turns, turn.index) ?? turn.stage : turn.stage) : undefined;
    if (stage) f.stage = stage;
  }
  if (call) {
    f.callId = call.id;
    f.tool = call.subagent ? `task → ${call.subagent}` : call.tool;
  }
  return f;
}

/** Cost of a delegation: the child session when it was imported, else the size of what came back. */
export function callTokens(ctx: RuleContext, call: ToolCall): number {
  const child = call.childSessionId ? ctx.loaded.get(call.childSessionId) : undefined;
  if (child) return totalTokens(child.totals.tokens);
  return estimateTokens(call.outputChars + call.inputChars);
}


// ---------- shared text helpers ----------

function isJsonDocument(t: string): boolean {
  if (!(t.startsWith('{') || t.startsWith('['))) return false;
  try {
    JSON.parse(t);
    return true;
  } catch {
    // truncated by the text cap, or near-JSON: an object that starts like `{"key":` and ends like JSON, with several keys
    return /^\{\s*"[^"]+"\s*:/.test(t) && /[}\]]\s*$/.test(t) && (t.match(/":/g)?.length ?? 0) >= 2;
  }
}

/**
 * Is the text a JSON document rather than prose? Accepts a bare document, a fenced one, and a short header line(s) followed by the
 * document (`STATE phase: …` + JSON) — the header must be small and the document most of the text, so prose that merely contains
 * an example JSON block is not flagged.
 */
export function looksLikeJson(text: string): boolean {
  let t = text.trim();
  const fence = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(t);
  if (fence) t = fence[1]!.trim();
  if (isJsonDocument(t)) return true;
  const m = /\n(?=[{[])/.exec(t);
  if (!m) return false;
  const body = t.slice(m.index + 1).trim();
  const header = t.slice(0, m.index);
  // the document must run to the end of the text (prose after it = a normal answer with an example) and the lead-in must be a short
  // header (one paragraph), or the document must be most of the text
  const shortHeader = header.length <= 200 && !/\n\s*\n/.test(header);
  return (shortHeader || body.length >= t.length * 0.7) && isJsonDocument(body);
}

