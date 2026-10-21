import { EMPTY_TOKENS, addTokens, type Session, type SessionSource, type Turn } from './model.js';
import { maskSecretsInText } from './redact.js';
import { assignStages } from './stage.js';

/** Helpers shared by the JSONL adapters (Claude Code, Pi): the part that turns parsed turns into a `Session`. */

export type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
export const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
export const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** Epoch ms from a number (already ms) or an ISO string. */
export function toMs(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : undefined;
  }
  return undefined;
}

/** Lines that are JSON objects; the rest are counted, never fatal (a log may be cut at the end while the session is still running). */
export function readJsonl(text: string): { entries: Obj[]; skipped: number } {
  const entries: Obj[] = [];
  let skipped = 0;
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    try {
      const v = JSON.parse(s) as unknown;
      if (isObj(v)) entries.push(v);
      else skipped++;
    } catch {
      skipped++;
    }
  }
  return { entries, skipped };
}

/** The visible text of a content value: a string, or the `text` blocks of a block list. */
export function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b) => (isObj(b) && b['type'] === 'text' && typeof b['text'] === 'string' ? (b['text'] as string) : ''))
    .filter(Boolean)
    .join('\n\n');
}

export interface SessionParts {
  id: string;
  title: string;
  source: SessionSource;
  turns: Turn[];
  warnings: string[];
  directory?: string;
  model?: string;
  provider?: string;
}

export function finishSession(p: SessionParts): Session {
  assignStages(p.turns);
  let tokens = EMPTY_TOKENS;
  let cost = 0;
  let toolCalls = 0;
  for (const t of p.turns) {
    if (t.tokens) tokens = addTokens(tokens, t.tokens);
    cost += t.cost ?? 0;
    toolCalls += t.toolCalls.length;
  }
  const createdAt = p.turns.find((t) => t.createdAt !== undefined)?.createdAt;
  const last = [...p.turns].reverse().find((t) => (t.completedAt ?? t.createdAt) !== undefined);
  const updatedAt = last?.completedAt ?? last?.createdAt;
  const session: Session = {
    id: p.id,
    title: maskSecretsInText(p.title).slice(0, 120) || '(untitled)',
    source: p.source,
    turns: p.turns,
    totals: { tokens, cost, durationMs: createdAt !== undefined && updatedAt !== undefined ? Math.max(0, updatedAt - createdAt) : 0, tokensEstimated: false, turns: p.turns.length, toolCalls },
    children: [],
    warnings: p.warnings,
  };
  const model = p.model ?? p.turns.find((t) => t.model)?.model;
  const provider = p.provider ?? p.turns.find((t) => t.provider)?.provider;
  if (model) session.model = model;
  if (provider) session.provider = provider;
  if (p.directory) session.directory = p.directory;
  if (createdAt !== undefined) session.createdAt = createdAt;
  if (updatedAt !== undefined) session.updatedAt = updatedAt;
  return session;
}

/** A title from the first user message: one line, cut. */
export const titleFrom = (turns: readonly Turn[]): string => (turns.find((t) => t.role === 'user' && t.text.trim())?.text.trim().split(/\r?\n/)[0] ?? '').slice(0, 80);
