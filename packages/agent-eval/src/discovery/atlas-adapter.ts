import { resolve, sep } from 'node:path';
import {
  buildGraph,
  loadConfig,
  sortIssues,
  type AtlasEdge,
  type AtlasGraph,
  type AtlasNode,
} from 'opencode-atlas';
import type {
  AgentInfo,
  AgentsMdInfo,
  CommandInfo,
  Dependency,
  ProjectIssue,
  ProjectMap,
  ScriptInfo,
  SkillInfo,
} from '../types.js';

/**
 * Bridge between opencode-atlas (the single static scanner of `.opencode/` +
 * `opencode.json`) and agent-eval's `ProjectMap`. agent-eval no longer parses
 * prompts itself: everything the CLI, the dashboard and the spec validation know
 * about a project's agents, skills, commands and scripts comes from the atlas
 * graph, so all three agree with `atlas scan` / `atlas lint`.
 */

export type { AtlasGraph, AtlasNode, AtlasEdge } from 'opencode-atlas';

/** `buildGraph(cwd, loadConfig(cwd))` — the one place agent-eval builds a static graph. */
export async function buildProjectGraph(cwd: string): Promise<AtlasGraph> {
  const root = resolve(cwd);
  const config = await loadConfig(root);
  return buildGraph(root, config);
}

const DEP_TYPE: Partial<Record<AtlasEdge['kind'], Dependency['type']>> = {
  'delegates-to': 'subagent',
  'uses-skill': 'skill',
  'invokes-command': 'command',
  'runs-script': 'script',
};

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

/** Project-relative posix path → absolute OS path. */
function absPath(projectRoot: string, rel: string | undefined, fallback: string): string {
  if (!rel) return fallback;
  return resolve(projectRoot, rel.split('/').join(sep));
}

/** Flatten OpenCode `permission` frontmatter into `Record<string, string>` (nested rules are JSON-encoded). */
export function flattenPermissions(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  if (Array.isArray(raw)) {
    for (const entry of raw) if (typeof entry === 'string') out[entry] = 'true';
    return out;
  }
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    out[k] = v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
  return out;
}

/** Name as OpenCode / prompts use it; scripts and files are identified by their project-relative path. */
function nodeName(byId: Map<string, AtlasNode>, id: string): string {
  const n = byId.get(id);
  if (!n) return id.replace(/^[a-z-]+:/, '');
  if (n.kind === 'script' || n.kind === 'file' || n.kind === 'state-file' || n.kind === 'instruction-file') return n.path ?? n.name;
  return n.name;
}

/**
 * Convert an atlas graph into agent-eval's `ProjectMap`.
 * Agents keep their canonical OpenCode name (`folder/name` for nested files) plus
 * `shortName`; `subagents` come from `delegates-to` edges, `skills` from `uses-skill`,
 * `permissions` from `meta.permission`. External targets (unresolved references)
 * are listed by their raw name so an architect sees dangling references.
 */
export function atlasToProjectMap(graph: AtlasGraph, agentsMd: AgentsMdInfo | null = null): ProjectMap {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const configFallback = absPath(graph.projectRoot, graph.meta.configPath, resolve(graph.projectRoot, 'opencode.json'));
  const outgoing = new Map<string, AtlasEdge[]>();
  for (const e of graph.edges) {
    const list = outgoing.get(e.from) ?? [];
    list.push(e);
    outgoing.set(e.from, list);
  }
  /**
   * Atlas decision D-2: an `@agent` mention in a prompt whose agent declares no `permission.task` is a `mentions`
   * edge with `meta.direction: "unknown"`, not `delegates-to`. For eval purposes it is still a subagent reference
   * (the prose may well delegate), so the adapter keeps reporting it as a subagent — with the atlas evidence attached.
   */
  const isProseDelegation = (e: AtlasEdge): boolean => {
    if (e.kind !== 'mentions') return false;
    const target = byId.get(e.to);
    if (!target) return false;
    // `external:agent:<name>` — an @agent that does not exist in the project; the old scanner listed it too.
    if (target.kind === 'external') return e.to.startsWith('external:agent:');
    return target.kind === 'agent' && (e.meta as { direction?: unknown } | undefined)?.direction === 'unknown';
  };
  const matchesKind = (e: AtlasEdge, kind: AtlasEdge['kind']): boolean =>
    e.kind === kind || (kind === 'delegates-to' && isProseDelegation(e));
  const targets = (id: string, kind: AtlasEdge['kind']): string[] =>
    [...new Set((outgoing.get(id) ?? []).filter((e) => matchesKind(e, kind)).map((e) => nodeName(byId, e.to)))];

  const agents: AgentInfo[] = [];
  const skills: SkillInfo[] = [];
  const commands: CommandInfo[] = [];
  const scripts: ScriptInfo[] = [];

  for (const n of graph.nodes) {
    switch (n.kind) {
      case 'agent': {
        const info: AgentInfo = {
          id: n.id,
          name: n.name,
          filepath: absPath(graph.projectRoot, n.path, configFallback),
          description: n.summary ?? '',
          subagents: targets(n.id, 'delegates-to'),
          skills: targets(n.id, 'uses-skill'),
          permissions: flattenPermissions(n.meta['permission']),
        };
        const shortName = str(n.meta['shortName']);
        if (shortName) info.shortName = shortName;
        const mode = str(n.meta['mode']);
        if (mode) info.mode = mode;
        const model = str(n.meta['model']);
        if (model) info.model = model;
        if (n.group) info.group = n.group;
        agents.push(info);
        break;
      }
      case 'skill': {
        const info: SkillInfo = {
          id: n.id,
          name: n.name,
          filepath: absPath(graph.projectRoot, n.path, configFallback),
          description: n.summary ?? '',
          triggers: [],
        };
        if (n.group) info.group = n.group;
        skills.push(info);
        break;
      }
      case 'command': {
        const info: CommandInfo = {
          id: n.id,
          name: n.name,
          filepath: absPath(graph.projectRoot, n.path, configFallback),
        };
        if (n.summary) info.description = n.summary;
        const agent = str(n.meta['agent']);
        if (agent) info.agent = agent;
        if (n.group) info.group = n.group;
        commands.push(info);
        break;
      }
      case 'script': {
        scripts.push({
          id: n.id,
          name: n.path ?? n.name,
          filepath: absPath(graph.projectRoot, n.path ?? n.name, configFallback),
          role: str(n.meta['role']) ?? 'script',
          exists: n.meta['exists'] !== false,
        });
        break;
      }
      default:
        break;
    }
  }

  const dependencies: Dependency[] = [];
  for (const e of graph.edges) {
    const type = isProseDelegation(e) ? 'subagent' : DEP_TYPE[e.kind];
    if (!type) continue;
    const dep: Dependency = { from: nodeName(byId, e.from), to: nodeName(byId, e.to), type, source: e.source };
    if (e.evidence) dep.evidence = e.evidence;
    if (e.rule) dep.rule = e.rule;
    dependencies.push(dep);
  }

  const issues: ProjectIssue[] = sortIssues(graph.issues).map((i) => {
    const out: ProjectIssue = { rule: i.rule, severity: i.severity, message: i.message };
    if (i.nodeId) out.nodeId = i.nodeId;
    if (i.path) out.path = i.path;
    if (i.line !== undefined) out.line = i.line;
    return out;
  });

  return { agents, skills, commands, scripts, agentsMd, dependencies, issues, graph };
}

// ---------------------------------------------------------------------------
// Name resolution: eval specs and run traces use short names; atlas ids are canonical.
// ---------------------------------------------------------------------------

export type TargetKind = 'agent' | 'skill' | 'command';

export interface AtlasNameIndex {
  /** kind → (name or alias) → atlas node id */
  byKind: Record<TargetKind, Map<string, string>>;
  /** kind → canonical names (for suggestions) */
  names: Record<TargetKind, string[]>;
  /** short names shared by two nested agents (unresolvable) → their canonical names */
  ambiguous: Map<string, string[]>;
}

/**
 * Index atlas nodes by every name a spec or a trace may use: canonical name,
 * agent short name (only when unambiguous, mirroring atlas D2), skill directory
 * name. External nodes are excluded — they are unresolved references themselves.
 */
export function buildAtlasNameIndex(graph: AtlasGraph): AtlasNameIndex {
  const byKind: AtlasNameIndex['byKind'] = { agent: new Map(), skill: new Map(), command: new Map() };
  const names: AtlasNameIndex['names'] = { agent: [], skill: [], command: [] };
  const shortCandidates = new Map<string, string[]>();

  for (const n of graph.nodes) {
    if (n.kind === 'agent') {
      byKind.agent.set(n.name, n.id);
      names.agent.push(n.name);
      const short = str(n.meta['shortName']);
      if (short) shortCandidates.set(short, [...(shortCandidates.get(short) ?? []), n.name]);
    } else if (n.kind === 'skill') {
      byKind.skill.set(n.name, n.id);
      names.skill.push(n.name);
      const dir = str(n.meta['dirName']);
      if (dir && !byKind.skill.has(dir)) byKind.skill.set(dir, n.id);
    } else if (n.kind === 'command') {
      byKind.command.set(n.name, n.id);
      names.command.push(n.name);
    }
  }
  const ambiguous = new Map<string, string[]>();
  for (const [short, canon] of shortCandidates) {
    if (byKind.agent.has(short)) continue; // a real agent owns that name
    if (canon.length === 1) byKind.agent.set(short, byKind.agent.get(canon[0]!)!);
    else ambiguous.set(short, canon);
  }
  for (const k of Object.keys(names) as TargetKind[]) names[k].sort();
  return { byKind, names, ambiguous };
}

/** Atlas node id for `name` of `kind`, or undefined when the project has no such node. */
export function resolveAtlasNodeId(index: AtlasNameIndex, kind: TargetKind, name: string): string | undefined {
  const raw = name.trim().replace(/^@/, '');
  return index.byKind[kind].get(raw);
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
    }
    prev = cur;
  }
  return prev[n]!;
}

/**
 * "Did you mean …?" candidates for an unresolved name: ambiguous short names,
 * names whose basename matches, substring matches, then close edit distance.
 */
export function suggestAtlasNames(index: AtlasNameIndex, kind: TargetKind, name: string, max = 3): string[] {
  const raw = name.trim().replace(/^@/, '').toLowerCase();
  if (!raw) return [];
  const scored = new Map<string, number>();
  const bump = (candidate: string, score: number) => {
    const prev = scored.get(candidate);
    if (prev === undefined || score < prev) scored.set(candidate, score);
  };
  if (kind === 'agent') for (const c of index.ambiguous.get(raw) ?? []) bump(c, 0);
  const base = raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw;
  const tokens = new Set(base.split(/[-_.]/).filter(Boolean));
  for (const candidate of index.names[kind]) {
    const lc = candidate.toLowerCase();
    const cbase = lc.includes('/') ? lc.slice(lc.lastIndexOf('/') + 1) : lc;
    if (cbase === base || lc === raw) {
      bump(candidate, 1);
      continue;
    }
    const d = levenshtein(cbase, base);
    if (d <= Math.max(2, Math.floor(base.length / 4))) {
      bump(candidate, 2 + d);
      continue;
    }
    if (lc.includes(raw) || raw.includes(cbase)) {
      bump(candidate, 20);
      continue;
    }
    const ctokens = cbase.split(/[-_.]/).filter(Boolean);
    const shared = ctokens.filter((t) => tokens.has(t)).length;
    if (shared >= 2 && shared * 2 >= Math.min(tokens.size, ctokens.length)) bump(candidate, 30 - shared);
  }
  const ranked = [...scored.entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]));
  // Close matches (alias, basename, small edit distance) hide the fuzzier substring/token tier.
  const best = ranked.length && ranked[0]![1] < 20 ? ranked.filter(([, score]) => score < 20) : ranked;
  return best.slice(0, max).map(([c]) => c);
}

/** `" (did you mean "a", "b"?)"` suffix, or an empty string when nothing is close. */
export function didYouMean(index: AtlasNameIndex, kind: TargetKind, name: string): string {
  const s = suggestAtlasNames(index, kind, name);
  return s.length ? ` (did you mean ${s.map((x) => `"${x}"`).join(', ')}?)` : '';
}
