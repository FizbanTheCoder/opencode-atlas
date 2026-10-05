import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { Session } from './model.js';
import { SESSION_ID_RE, hash, slug } from './util.js';

/**
 * File store for imported sessions (S24) — deliberately not the eval database: no schema change, nothing to migrate, delete the
 * directory to forget everything. Layout: `<dir>/<projectKey>/<sessionId>.json` (normalised, redacted sessions; the original
 * export is **not** copied). Everything stays on this machine.
 */

/** Hard ceilings so a runaway import cannot fill the disk. */
export const MAX_STORED_SESSIONS_PER_PROJECT = 300;
export const MAX_STORED_SESSION_BYTES = 25 * 1024 * 1024;

export function resolveSessionsDir(opts: { env?: NodeJS.ProcessEnv; dbPath?: string; cwd?: string } = {}): string {
  const env = opts.env ?? process.env;
  const fromEnv = env['AGENT_EVAL_SESSIONS']?.trim();
  if (fromEnv) return resolve(fromEnv);
  const db = opts.dbPath ?? env['AGENT_EVAL_DB']?.trim();
  return join(db ? dirname(resolve(db)) : resolve(opts.cwd ?? process.cwd()), 'agent-eval.sessions');
}

/** Stable directory name for a project path (case-insensitive on Windows, separators normalised). */
export function projectKey(projectPath: string): string {
  const norm = resolve(projectPath).replace(/\\/g, '/').replace(/\/+$/, '');
  const stable = process.platform === 'win32' ? norm.toLowerCase() : norm;
  return `${slug(basename(norm), 30)}-${hash(stable).slice(0, 8)}`;
}

export function assertSessionId(id: string): void {
  if (!SESSION_ID_RE.test(id)) throw new Error(`invalid session id "${id.slice(0, 40)}" (letters, digits, "_", "-", "." only, max 80)`);
}

const fileOf = (dir: string, key: string, id: string): string => {
  assertSessionId(id);
  return join(dir, key, `${id}.json`);
};

export function putSession(dir: string, key: string, session: Session): { file: string; bytes: number; replaced: boolean } {
  const file = fileOf(dir, key, session.id);
  const replaced = existsSync(file);
  if (!replaced && listSessionIds(dir, key).length >= MAX_STORED_SESSIONS_PER_PROJECT) throw new Error(`session store is full (${MAX_STORED_SESSIONS_PER_PROJECT} sessions for this project) — delete some first`);
  const body = JSON.stringify({ ...session, importedAt: Date.now() });
  if (body.length > MAX_STORED_SESSION_BYTES) throw new Error(`session is too large to store (${Math.round(body.length / 1024 / 1024)} MB)`);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, body, 'utf-8');
  renameSync(tmp, file); // atomic: a reader never sees a half-written session
  return { file, bytes: body.length, replaced };
}

export function listSessionIds(dir: string, key: string): string[] {
  const d = join(dir, key);
  if (!existsSync(d)) return [];
  return readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).filter((id) => SESSION_ID_RE.test(id));
}

export function getSession(dir: string, key: string, id: string): Session | undefined {
  const file = fileOf(dir, key, id);
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, 'utf-8')) as Session;
  } catch {
    return undefined; // a corrupt file is treated as absent; list still shows it as unreadable
  }
}

export function deleteSession(dir: string, key: string, id: string): boolean {
  const file = fileOf(dir, key, id);
  if (!existsSync(file)) return false;
  rmSync(file, { force: true });
  return true;
}

export interface StoredSessionHeader {
  id: string;
  title: string;
  source: Session['source'];
  agent?: string;
  model?: string;
  createdAt?: number;
  importedAt?: number;
  turns: number;
  toolCalls: number;
  cost: number;
  tokensEstimated: boolean;
  childIds: string[];
  /** true when no other stored session lists it as a child. */
  root: boolean;
  bytes: number;
  unreadable?: boolean;
}

/** Headers of all stored sessions of a project, newest first (roots first within the same time). */
export function listSessions(dir: string, key: string): StoredSessionHeader[] {
  const ids = listSessionIds(dir, key);
  const referenced = new Set<string>();
  const headers: StoredSessionHeader[] = [];
  for (const id of ids) {
    const bytes = statSync(fileOf(dir, key, id)).size;
    const s = getSession(dir, key, id);
    if (!s) {
      headers.push({ id, title: '(unreadable file)', source: 'opencode-json', turns: 0, toolCalls: 0, cost: 0, tokensEstimated: false, childIds: [], root: true, bytes, unreadable: true });
      continue;
    }
    for (const c of s.children) referenced.add(c);
    headers.push({
      id,
      title: s.title,
      source: s.source,
      ...(s.agent ? { agent: s.agent } : {}),
      ...(s.model ? { model: s.model } : {}),
      ...(s.createdAt !== undefined ? { createdAt: s.createdAt } : {}),
      ...(s.importedAt !== undefined ? { importedAt: s.importedAt } : {}),
      turns: s.totals.turns,
      toolCalls: s.totals.toolCalls,
      cost: s.totals.cost,
      tokensEstimated: s.totals.tokensEstimated,
      childIds: s.children,
      root: true,
      bytes,
    });
  }
  for (const h of headers) h.root = !referenced.has(h.id);
  return headers.sort((a, b) => (b.createdAt ?? b.importedAt ?? 0) - (a.createdAt ?? a.importedAt ?? 0));
}

/** The sessions for an analysis: the chosen roots plus every stored descendant (children do not count towards the limit of 10). */
export function loadWithDescendants(dir: string, key: string, rootIds: string[]): Session[] {
  const out = new Map<string, Session>();
  const visit = (id: string): void => {
    if (out.has(id)) return;
    const s = getSession(dir, key, id);
    if (!s) return;
    out.set(id, s);
    for (const c of s.children) visit(c);
  };
  for (const id of rootIds) visit(id);
  return [...out.values()];
}
