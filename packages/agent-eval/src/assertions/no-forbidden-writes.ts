import { resolve } from 'node:path';
import type { AtlasGraph } from 'opencode-atlas';
import type { AssertionResult, TraceEntry } from '../types.js';
import { buildAtlasNameIndex, resolveAtlasNodeId } from '../discovery/atlas-adapter.js';

/**
 * Dependency-free glob → RegExp. Supports `**` (any depth, incl. none when
 * followed by `/`), `*` (within a segment), `?`, `{a,b}` and character classes.
 * A pattern without `/` matches the path's basename (gitignore semantics), so
 * `*.md` forbids every markdown file while `docs/*.md` forbids only top-level docs.
 */
export function globToRegExp(glob: string): RegExp {
  let g = glob.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (g.startsWith('/')) g = g.slice(1);
  const anchored = g.includes('/');
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i]!;
    if (c === '*') {
      if (g[i + 1] === '*') {
        i++;
        if (g[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else {
          re += '.*';
        }
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else if (c === '{') {
      const end = g.indexOf('}', i);
      if (end === -1) {
        re += '\\{';
      } else {
        const alts = g
          .slice(i + 1, end)
          .split(',')
          .map((a) => a.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*'));
        re += `(?:${alts.join('|')})`;
        i = end;
      }
    } else if (c === '[') {
      const end = g.indexOf(']', i);
      if (end === -1) {
        re += '\\[';
      } else {
        re += g.slice(i, end + 1);
        i = end;
      }
    } else if (/[.+^$()|\\]/.test(c)) {
      re += `\\${c}`;
    } else {
      re += c;
    }
  }
  // A directory pattern (`tmp/`) forbids everything beneath it.
  if (re.endsWith('/')) re += '.*';
  return new RegExp(`${anchored ? '^' : '(?:^|/)'}${re}$`);
}

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

/**
 * Normalise a written path for matching: posix separators, project-relative
 * when it lives under `cwd`, no leading `./`. Paths outside the project keep
 * their absolute form (a pattern like `**` still catches them).
 */
export function normalizeWritePath(input: string, cwd?: string): string {
  let p = toPosix(input.trim());
  if (cwd) {
    const root = toPosix(resolve(cwd)).replace(/\/$/, '');
    const abs = /^(?:[a-zA-Z]:)?\//.test(p) ? toPosix(resolve(p)) : undefined;
    if (abs) {
      const cmp = process.platform === 'win32' ? (s: string) => s.toLowerCase() : (s: string) => s;
      if (cmp(abs) === cmp(root)) return '.';
      if (cmp(abs).startsWith(`${cmp(root)}/`)) p = abs.slice(root.length + 1);
      else p = abs;
    }
  }
  return p.replace(/^\.\//, '');
}

/** Written path recorded in a `file_write` entry (runners put the file path in `input`; JSON payloads are probed). */
export function writtenPath(entry: TraceEntry): string | undefined {
  const input = entry.input?.trim();
  if (!input) return undefined;
  if (input.startsWith('{')) {
    try {
      const parsed = JSON.parse(input) as Record<string, unknown>;
      for (const key of ['filePath', 'file_path', 'path', 'notebook_path']) {
        const v = parsed[key];
        if (typeof v === 'string' && v.trim()) return v.trim();
      }
    } catch {
      /* not JSON — treat the string as a path */
    }
    return undefined;
  }
  return input;
}

/** Atlas `meta.deniedWrites` for an agent (D16 "Never write to" sections), by canonical or short name. */
export function deniedWritesFor(graph: AtlasGraph, agent: string | undefined): string[] {
  if (!agent) return [];
  const index = buildAtlasNameIndex(graph);
  const id = resolveAtlasNodeId(index, 'agent', agent) ?? `agent:${agent}`;
  const node = graph.nodes.find((n) => n.id === id);
  const denied = node?.meta['deniedWrites'];
  return Array.isArray(denied) ? denied.filter((d): d is string => typeof d === 'string') : [];
}

export interface NoForbiddenWritesOptions {
  /** Project directory the written paths are made relative to. */
  cwd?: string;
  /** Primary agent of the run (whose `deniedWrites` apply when the spec lists none). */
  rootAgent?: string;
  /** Atlas graph (static truth); loaded lazily by the engine when the spec has no `forbid_paths`. */
  graph?: AtlasGraph;
}

/**
 * `no-forbidden-writes`: no `file_write` in the trace may match a forbidden glob.
 * `forbid_paths` from the spec wins; otherwise the agent's atlas `meta.deniedWrites`
 * (its "never write" section) is used, so the eval enforces the same rule the map shows.
 * Writes done through a shell (`bash` heredocs) are not file_write entries and are not seen.
 */
export function assertNoForbiddenWrites(
  trace: TraceEntry[],
  def: { forbid_paths?: string[] },
  opts: NoForbiddenWritesOptions = {},
): AssertionResult {
  const type = 'no-forbidden-writes';
  const fromSpec = (def.forbid_paths ?? []).filter((p) => p.trim());
  const fromAtlas = fromSpec.length === 0 && opts.graph ? deniedWritesFor(opts.graph, opts.rootAgent) : [];
  const patterns = fromSpec.length > 0 ? fromSpec : fromAtlas;
  const source = fromSpec.length > 0 ? 'spec' : fromAtlas.length > 0 ? `atlas deniedWrites of ${opts.rootAgent}` : 'none';

  const writes = trace
    .filter((e) => e.type === 'file_write')
    .map((e) => ({ entry: e, path: writtenPath(e) }))
    .filter((w): w is { entry: TraceEntry; path: string } => w.path !== undefined)
    .map((w) => ({ ...w, rel: normalizeWritePath(w.path, opts.cwd) }));

  const actual = writes.length ? [...new Set(writes.map((w) => w.rel))].join(', ') : 'no file writes';

  if (patterns.length === 0) {
    return {
      type,
      expected: 'no forbidden paths (spec has none; atlas declares no denied writes for this agent)',
      actual,
      passed: true,
    };
  }

  const matchers = patterns.map((p) => ({ glob: p, re: globToRegExp(p) }));
  const hits: string[] = [];
  for (const w of writes) {
    const m = matchers.find((x) => x.re.test(w.rel));
    if (m) hits.push(`${w.rel} (matches "${m.glob}"${w.entry.agent ? `, by ${w.entry.agent}` : ''})`);
  }

  const passed = hits.length === 0;
  return {
    type,
    expected: `no writes to ${patterns.join(', ')} [${source}]`,
    actual,
    passed,
    message: passed ? undefined : `forbidden write${hits.length === 1 ? '' : 's'}: ${hits.join('; ')}`,
  };
}
