import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve, isAbsolute } from 'node:path';
import type { Workspace } from '../runner/isolation.js';
import type { EvalBackend } from '../runner/backends.js';

/**
 * What gets copied into the isolated workspace of a training run. The agent only ever needs what its harness reads, so by default
 * only that is copied (the harness's own folder + instruction files) instead of the whole project: faster, and a `.env`, keys or
 * unrelated source never reach a workspace the agent can read. `full` keeps the old behaviour (whole project, minus .git/node_modules).
 *
 * `.opencode` belongs to every profile: the Claude and Copilot runners read agent definitions from `.opencode/agents`
 * (Claude turns them into `--agents`, Copilot inlines them into the prompt), and skills under test live there.
 */

export type WorkspaceProfile = 'auto' | 'minimal' | 'full';

const COMMON = ['.opencode', 'AGENTS.md'];

export const HARNESS_PATHS: Record<EvalBackend, readonly string[]> = {
  opencode: [...COMMON, 'opencode.json', 'opencode.jsonc', '.agents', join('.claude', 'skills'), join('.claude', 'agents')],
  claude: [...COMMON, '.claude', 'CLAUDE.md', '.mcp.json'],
  copilot: [...COMMON, join('.github', 'copilot-instructions.md'), join('.github', 'instructions'), join('.github', 'agents'), join('.github', 'skills'), join('.github', 'prompts')],
};

/** Never copied in a minimal workspace, even when it sits inside an included folder. */
const SECRET_NAMES = /^(\.env(\..*)?|\.npmrc|\.netrc|id_rsa.*|id_ed25519.*|.*\.pem|.*\.key|.*\.p12|.*\.pfx|credentials(\.json)?|secrets?\.(json|ya?ml))$/i;
const ALWAYS_SKIPPED = new Set(['node_modules', '.git']);

export interface WorkspaceScope {
  profile: Exclude<WorkspaceProfile, 'auto'>;
  backend: EvalBackend;
  /** Extra paths (relative to the project) to copy besides the harness's own. */
  include?: readonly string[];
}

export const resolveProfile = (profile: WorkspaceProfile | undefined): Exclude<WorkspaceProfile, 'auto'> => (profile === 'full' ? 'full' : 'minimal');

/** The paths a minimal workspace holds: the harness's, the extras, and the folder of the document under training. */
export function scopePaths(scope: WorkspaceScope, targetRelPath: string): string[] {
  const out = new Set<string>([...HARNESS_PATHS[scope.backend], ...(scope.include ?? [])]);
  // the document under training must be there even when it is somewhere unusual
  const top = targetRelPath.split(/[\\/]/)[0];
  if (top) out.add(top);
  for (const p of out) {
    if (isAbsolute(p) || p.split(/[\\/]/).includes('..')) throw new Error(`workspace path must stay inside the project: ${p}`);
  }
  return [...out];
}

export const isSecretName = (name: string): boolean => SECRET_NAMES.test(name);

/** A temporary copy of just the listed project paths. Missing ones are skipped (a project has not every harness folder). */
export function prepareScopedWorkspace(projectDir: string, paths: readonly string[]): Workspace {
  const root = resolve(projectDir);
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`Project directory not found: ${root}`);
  const dest = mkdtempSync(join(tmpdir(), 'agent-eval-train-ws-'));
  for (const rel of paths) {
    const from = join(root, rel);
    if (!existsSync(from)) continue;
    cpSync(from, join(dest, rel), {
      recursive: true,
      filter: (src) => {
        const name = basename(src);
        if (ALWAYS_SKIPPED.has(name)) return false;
        // a secret-looking file is skipped wherever it is; the include list itself is never a secret name check target
        return relative(from, src) === '' || !isSecretName(name);
      },
    });
  }
  return {
    dir: dest,
    cleanup: () => {
      try {
        rmSync(dest, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    },
  };
}

/** Human-readable summary for the run header. */
export function describeScope(scope: WorkspaceScope, targetRelPath: string): string {
  return scope.profile === 'full' ? 'whole project (minus .git, node_modules)' : `${scopePaths(scope, targetRelPath).join(', ')} (no .env/keys)`;
}

const MAX_FINGERPRINT_FILES = 50_000;

/**
 * What the agent can read in its workspace, as one short hash — so a saved result is reused only when the files around the document
 * under test are the same. A minimal workspace is small and is hashed by CONTENT; a full one (the whole project) by path, size and
 * modification time, which can only err towards "changed". The document under test is left out: it is part of the key on its own.
 */
export function workspaceFingerprint(projectDir: string, scope: WorkspaceScope | undefined, targetRelPath: string): string {
  const root = resolve(projectDir);
  const minimal = scope?.profile === 'minimal';
  const target = join(root, targetRelPath);
  const h = createHash('sha256');
  let files = 0;
  const visit = (abs: string): void => {
    if (files > MAX_FINGERPRINT_FILES) return;
    const name = basename(abs);
    if (ALWAYS_SKIPPED.has(name)) return;
    let st;
    try {
      st = statSync(abs);
    } catch {
      return;
    }
    if (st.isDirectory()) {
      for (const e of readdirSync(abs).sort()) visit(join(abs, e));
      return;
    }
    if (isSecretName(name) || abs === target) return;
    files++;
    const rel = relative(root, abs).split('\\').join('/');
    h.update(minimal ? `${rel}\0${createHash('sha1').update(readFileSync(abs)).digest('hex')}\n` : `${rel}\0${st.size}\0${Math.floor(st.mtimeMs)}\n`);
  };
  if (minimal && scope) {
    for (const rel of scopePaths(scope, targetRelPath).sort()) {
      const abs = join(root, rel);
      if (existsSync(abs)) visit(abs);
    }
  } else if (existsSync(root)) {
    visit(root);
  }
  if (files > MAX_FINGERPRINT_FILES) h.update(`truncated:${files}`);
  return h.digest('hex').slice(0, 24);
}
