import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Finding } from './findings.js';

/**
 * Triage of findings (S25a): a heuristic that cries wolf is switched off for good, one that is right is marked as known.
 * Decisions are per rule + agent (+ tool), stored beside the sessions (`<dir>/_meta/<projectKey>.triage.json`), so they
 * apply to every later analysis of the project — not to one session.
 *   dismissed — false alarm: removed from the analysis, from the numbers and from generated evals
 *   accepted  — real and known: stays in the list, marked, so it is not mistaken for a new problem
 */

export type TriageStatus = 'dismissed' | 'accepted';

export interface TriageEntry {
  /** `<rule>|<agent or *>|<tool or *>` */
  key: string;
  rule: string;
  agent?: string;
  tool?: string;
  status: TriageStatus;
  note?: string;
  at: string;
}

export interface FindingTriage {
  status: TriageStatus;
  note?: string;
  at: string;
}

const MAX_ENTRIES = 500;
const MAX_NOTE_CHARS = 300;

export const triageKey = (rule: string, agent?: string, tool?: string): string => `${rule}|${agent || '*'}|${tool || '*'}`;
export const triageKeyOf = (f: Pick<Finding, 'rule' | 'agent' | 'tool'>): string => triageKey(f.rule, f.agent, f.tool);

const fileOf = (dir: string, projectKey: string): string => join(dir, '_meta', `${projectKey}.triage.json`);

export function loadTriage(dir: string, projectKey: string): TriageEntry[] {
  const file = fileOf(dir, projectKey);
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8')) as unknown;
    return Array.isArray(parsed) ? (parsed as TriageEntry[]).filter((e) => e && typeof e.key === 'string' && (e.status === 'dismissed' || e.status === 'accepted')) : [];
  } catch {
    return []; // a corrupt triage file must never break an analysis
  }
}

function save(dir: string, projectKey: string, entries: TriageEntry[]): void {
  const file = fileOf(dir, projectKey);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(entries, null, 2), 'utf-8');
  renameSync(tmp, file);
}

const clean = (v: string | undefined, max: number): string | undefined => {
  const t = v?.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
  return t || undefined;
};

/** Sets (replaces) the decision for a rule / agent / tool combination. */
export function setTriage(dir: string, projectKey: string, input: { rule: string; agent?: string; tool?: string; status: TriageStatus; note?: string }, now: () => string = () => new Date().toISOString()): TriageEntry {
  if (!/^[a-z][a-z0-9-]{1,60}$/.test(input.rule)) throw new Error(`invalid rule id "${input.rule.slice(0, 40)}"`);
  if (input.status !== 'dismissed' && input.status !== 'accepted') throw new Error('status must be "dismissed" or "accepted"');
  const agent = clean(input.agent, 120);
  const tool = clean(input.tool, 80);
  const note = clean(input.note, MAX_NOTE_CHARS);
  const key = triageKey(input.rule, agent, tool);
  const entries = loadTriage(dir, projectKey).filter((e) => e.key !== key);
  if (entries.length >= MAX_ENTRIES) throw new Error(`too many triage decisions (${MAX_ENTRIES}) — remove some first`);
  const entry: TriageEntry = { key, rule: input.rule, ...(agent ? { agent } : {}), ...(tool ? { tool } : {}), status: input.status, ...(note ? { note } : {}), at: now() };
  save(dir, projectKey, [...entries, entry]);
  return entry;
}

/** Removes a decision; false when there was none. */
export function clearTriage(dir: string, projectKey: string, key: string): boolean {
  const entries = loadTriage(dir, projectKey);
  const rest = entries.filter((e) => e.key !== key);
  if (rest.length === entries.length) return false;
  save(dir, projectKey, rest);
  return true;
}

/**
 * Applies decisions to findings. A decision for `rule|agent|tool` also covers the less specific
 * `rule|agent|*` and `rule|*|*` — the most specific one wins. Cross-session findings (`sessionId` `*`) are matched too.
 */
export function applyTriage(findings: Finding[], entries: TriageEntry[]): { kept: Finding[]; suppressed: Finding[] } {
  if (entries.length === 0) return { kept: [...findings], suppressed: [] };
  const byKey = new Map(entries.map((e) => [e.key, e]));
  const kept: Finding[] = [];
  const suppressed: Finding[] = [];
  for (const f of findings) {
    const e = byKey.get(triageKey(f.rule, f.agent, f.tool)) ?? byKey.get(triageKey(f.rule, f.agent)) ?? byKey.get(triageKey(f.rule));
    if (!e) kept.push(f);
    else if (e.status === 'dismissed') suppressed.push(f);
    else kept.push({ ...f, triage: { status: 'accepted', ...(e.note ? { note: e.note } : {}), at: e.at } });
  }
  return { kept, suppressed };
}
