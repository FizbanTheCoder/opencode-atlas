import type { Session } from './model.js';
import { defaultExport, jsonFromExport, type ExportFn } from './import-opencode.js';
import { parseSession } from './parse.js';
import { attachSession, getSession, listSessionIds, putSession } from './store.js';

/**
 * Subagent sessions that a stored session points to (a `task` call carries the child id) but that are not stored yet.
 * They are fetched with the local `opencode export <id>` — read-only, one call per missing id — so nobody has to copy ids by hand.
 * The fetch repeats level by level (a freshly fetched subagent may itself delegate), up to the hierarchy limit.
 */

export interface MissingChild {
  id: string;
  parentId: string;
  /** 1 = direct subagent of a root session. */
  depth: number;
}

const MAX_ROUNDS = 6;
export const MAX_FETCH_PER_RUN = 40;

/** Child ids referenced by stored sessions under `rootIds` (default: every root) that are not stored. */
export function findMissingChildren(dir: string, key: string, rootIds?: string[]): MissingChild[] {
  const ids = listSessionIds(dir, key);
  const stored = new Map<string, Session>();
  for (const id of ids) {
    const s = getSession(dir, key, id);
    if (s) stored.set(id, s);
  }
  const referenced = new Set([...stored.values()].flatMap((s) => s.children));
  const roots = rootIds ?? [...stored.keys()].filter((id) => !referenced.has(id));
  const out: MissingChild[] = [];
  const seen = new Set<string>();
  const visit = (id: string, depth: number): void => {
    const s = stored.get(id);
    if (!s || seen.has(id)) return;
    seen.add(id);
    for (const c of s.children) {
      if (stored.has(c)) visit(c, depth + 1);
      else if (!out.some((m) => m.id === c)) out.push({ id: c, parentId: id, depth: depth + 1 });
    }
  };
  for (const r of roots) visit(r, 0);
  return out;
}

export interface FetchMissingResult {
  fetched: Array<{ id: string; title: string; parentId: string; depth: number }>;
  failed: Array<{ id: string; parentId: string; error: string }>;
  /** Still missing after the run (failures, or the per-run limit was reached). */
  remaining: MissingChild[];
}

export async function fetchMissingChildren(
  dir: string,
  key: string,
  project: string,
  opts: { rootIds?: string[]; ids?: string[]; exporter?: ExportFn; maxSessions?: number } = {},
): Promise<FetchMissingResult> {
  const exporter = opts.exporter ?? defaultExport;
  const limit = Math.min(opts.maxSessions ?? MAX_FETCH_PER_RUN, MAX_FETCH_PER_RUN);
  const result: FetchMissingResult = { fetched: [], failed: [], remaining: [] };
  const tried = new Set<string>();
  for (let round = 0; round < MAX_ROUNDS && result.fetched.length + result.failed.length < limit; round++) {
    const todo = findMissingChildren(dir, key, opts.rootIds).filter((m) => !tried.has(m.id) && (!opts.ids || opts.ids.includes(m.id)));
    if (todo.length === 0) break;
    for (const m of todo) {
      if (result.fetched.length + result.failed.length >= limit) break;
      tried.add(m.id);
      try {
        const session = parseSession(jsonFromExport(await exporter(m.id, project)));
        putSession(dir, key, session);
        attachSession(dir, key, session.id, m.parentId);
        result.fetched.push({ id: session.id, title: session.title, parentId: m.parentId, depth: m.depth });
      } catch (err) {
        result.failed.push({ id: m.id, parentId: m.parentId, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }
  result.remaining = findMissingChildren(dir, key, opts.rootIds);
  return result;
}
