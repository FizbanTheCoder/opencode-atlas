import { execFile } from 'node:child_process';
import { opencodeMajor, resolveOpenCodeExecutable } from '../runner/opencode-bin.js';
import type { Session } from './model.js';
import { parseSession } from './parse.js';
import { assertSessionId } from './store.js';

/**
 * Imports a session by id with the local OpenCode CLI (`opencode export <id>`, `opencode session export <id>` on OpenCode 2) — read-only, no network, no shell (arguments are an
 * array, the id is validated). The **non-sanitized** export is used on purpose: `--sanitize` blanks tool inputs and metadata,
 * which removes the subagent names and child-session ids this analysis links to the graph; secrets are masked by the parser.
 * Child sessions are fetched recursively (depth ≤ 3, at most 30 sessions per import).
 */

export type ExportFn = (sessionId: string, cwd: string) => Promise<string>;

export const defaultExport: ExportFn = async (sessionId, cwd) => {
  const exe = resolveOpenCodeExecutable();
  const verb = (await opencodeMajor(exe)) >= 2 ? ['session', 'export'] : ['export'];
  return new Promise((resolvePromise, reject) => {
    const viaCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(exe);
    const file = viaCmd ? 'cmd' : exe;
    const args = viaCmd ? ['/c', exe, ...verb, sessionId] : [...verb, sessionId];
    execFile(file, args, { cwd, timeout: 90_000, maxBuffer: 128 * 1024 * 1024, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) {
        const hint = /ENOENT/.test(String(err)) ? ' (is the opencode CLI installed and on PATH?)' : '';
        reject(new Error(`opencode ${verb.join(' ')} ${sessionId} failed: ${String(stderr || err.message).trim().slice(0, 300)}${hint}`));
      } else resolvePromise(stdout);
    });
  });
};

export interface ImportResult {
  sessions: Session[];
  /** Child sessions that could not be fetched (kept as warnings, the import still succeeds). */
  failed: Array<{ id: string; error: string }>;
}

const MAX_DEPTH = 3;
const MAX_SESSIONS = 30;

/** `opencode export` prints a status line before the JSON on some versions — start at the first `{`. */
export function jsonFromExport(stdout: string): string {
  const i = stdout.indexOf('{');
  return i > 0 ? stdout.slice(i) : stdout;
}

export async function importFromOpenCode(sessionId: string, cwd: string, opts: { exporter?: ExportFn; withChildren?: boolean } = {}): Promise<ImportResult> {
  assertSessionId(sessionId);
  const exporter = opts.exporter ?? defaultExport;
  const sessions = new Map<string, Session>();
  const failed: ImportResult['failed'] = [];
  const queue: Array<{ id: string; depth: number }> = [{ id: sessionId, depth: 0 }];
  while (queue.length > 0 && sessions.size < MAX_SESSIONS) {
    const { id, depth } = queue.shift()!;
    if (sessions.has(id)) continue;
    try {
      const session = parseSession(jsonFromExport(await exporter(id, cwd)));
      sessions.set(session.id, session);
      if (opts.withChildren !== false && depth < MAX_DEPTH) for (const c of session.children) queue.push({ id: c, depth: depth + 1 });
    } catch (err) {
      if (depth === 0) throw err;
      failed.push({ id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { sessions: [...sessions.values()], failed };
}
