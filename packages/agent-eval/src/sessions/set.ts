import { autoLinkSubagents, importText, type AutoLinkResult } from './service.js';
import { MAX_SESSION_INPUT_CHARS } from './parse.js';
import { getSession, listSessions, setTags } from './store.js';
import { totalTokens } from './model.js';
import { slug } from './util.js';

/**
 * Adding a *set* of sessions at once (S26): any number of exports (a main session and its subagent sessions, in any order)
 * are imported, and the tree of agent → subagents → their subagents is rebuilt on its own — from the child ids the exports
 * carry (`task` calls), from `parentID` in JSON exports, and from title + delegation time for the rest. Nothing is guessed
 * between equals: what cannot be placed is returned as `loose` / `ambiguous` for a manual decision.
 */

export const MAX_SET_FILES = 100;
export const MAX_SET_TOTAL_CHARS = 80 * 1024 * 1024;

export interface SetFile {
  name: string;
  text: string;
}

export interface TreeNode {
  id: string;
  label: string;
  agent?: string;
  turns: number;
  /** Tokens of this session alone. */
  tokens: number;
  tokensEstimated: boolean;
  children: TreeNode[];
}

export interface SetImportResult {
  imported: Array<{ id: string; title: string; file: string; replaced: boolean; warnings: string[] }>;
  failed: Array<{ file: string; error: string }>;
  /** Tag put on every imported session, when a set name was given. */
  tag?: string;
  link: AutoLinkResult;
  /** The trees of the imported sessions (roots first), subagent sessions nested at any depth. */
  tree: TreeNode[];
  /** Roots among the imported sessions that look like subagent sessions but could not be placed. */
  loose: string[];
}

/** Tree of the stored sessions under the given ids' roots (every stored root when `ids` is omitted). */
export function buildTree(dir: string, key: string, ids?: string[]): TreeNode[] {
  const headers = listSessions(dir, key).filter((h) => !h.unreadable);
  const byId = new Map(headers.map((h) => [h.id, h]));
  const rootOf = (id: string): string => {
    let cur = id;
    for (let i = 0; i < 30; i++) {
      const parent = headers.find((h) => h.childIds.includes(cur));
      if (!parent) return cur;
      cur = parent.id;
    }
    return cur;
  };
  const wanted = ids ? new Set(ids.map(rootOf)) : undefined;
  const seen = new Set<string>();
  const node = (id: string): TreeNode | undefined => {
    const h = byId.get(id);
    if (!h || seen.has(id)) return undefined;
    seen.add(id);
    const s = getSession(dir, key, id);
    return {
      id,
      label: h.label || h.title || id,
      ...(h.agent ? { agent: h.agent } : {}),
      turns: h.turns,
      tokens: s ? totalTokens(s.totals.tokens) : 0,
      tokensEstimated: h.tokensEstimated,
      children: h.childIds.map(node).filter((n): n is TreeNode => !!n),
    };
  };
  return headers.filter((h) => h.root && (!wanted || wanted.has(h.id))).map((h) => node(h.id)).filter((n): n is TreeNode => !!n);
}

/** Plain-text tree (CLI, API summary). */
export function formatTree(nodes: TreeNode[]): string {
  const lines: string[] = [];
  const fmt = (n: number): string => (n >= 10_000 ? `${Math.round(n / 1000)}k` : String(n));
  const walk = (n: TreeNode, prefix: string, last: boolean, top: boolean): void => {
    lines.push(`${top ? '' : prefix + (last ? '└─ ' : '├─ ')}${n.label}${n.agent ? ` [${n.agent}]` : ''}  ${n.turns} turns, ${n.tokensEstimated ? '~' : ''}${fmt(n.tokens)} tok`);
    n.children.forEach((c, i) => walk(c, top ? '' : prefix + (last ? '   ' : '│  '), i === n.children.length - 1, false));
  };
  nodes.forEach((n) => walk(n, '', true, true));
  return lines.join('\n') + (lines.length ? '\n' : '');
}

const SUBAGENT_TITLE = /\(@?[^()\s]+\s+subagent\)\s*$/i;

export function importSet(dir: string, key: string, files: SetFile[], opts: { setName?: string } = {}): SetImportResult {
  if (files.length === 0) throw new Error('no files to import');
  if (files.length > MAX_SET_FILES) throw new Error(`a set can have at most ${MAX_SET_FILES} files (got ${files.length}) — split it`);
  const total = files.reduce((n, f) => n + f.text.length, 0);
  if (total > MAX_SET_TOTAL_CHARS) throw new Error(`the set is too large (${Math.round(total / 1024 / 1024)} MB, limit ${MAX_SET_TOTAL_CHARS / 1024 / 1024} MB)`);

  const imported: SetImportResult['imported'] = [];
  const failed: SetImportResult['failed'] = [];
  for (const f of files) {
    try {
      if (f.text.length > MAX_SESSION_INPUT_CHARS) throw new Error('file too large');
      const { session, replaced } = importText(dir, key, f.text);
      imported.push({ id: session.id, title: session.title, file: f.name, replaced, warnings: session.warnings });
    } catch (err) {
      failed.push({ file: f.name, error: err instanceof Error ? err.message : String(err) });
    }
  }

  const tag = opts.setName ? `set-${slug(opts.setName, 30)}` : undefined;
  if (tag) {
    for (const i of imported) {
      const existing = getSession(dir, key, i.id)?.tags ?? [];
      if (!existing.includes(tag)) setTags(dir, key, i.id, [...existing, tag]);
    }
  }

  const link = autoLinkSubagents(dir, key);
  const ids = imported.map((i) => i.id);
  const tree = buildTree(dir, key, ids);
  const rootIds = new Set(tree.map((t) => t.id));
  const loose = imported.filter((i) => rootIds.has(i.id) && SUBAGENT_TITLE.test(i.title)).map((i) => i.id);
  return { imported, failed, ...(tag ? { tag } : {}), link, tree, loose };
}
