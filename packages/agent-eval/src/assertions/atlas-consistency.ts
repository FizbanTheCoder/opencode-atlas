import type { AtlasEdge, AtlasGraph, AtlasNode } from 'opencode-atlas';
import type { AssertionResult, AtlasCallKind, TraceEntry } from '../types.js';
import { buildAtlasNameIndex, resolveAtlasNodeId, type AtlasNameIndex } from '../discovery/atlas-adapter.js';
import { collectDelegations, DEFAULT_ROOT_AGENT } from './delegation.js';

/** `.opencode/skills/<name>/SKILL.md` (OpenCode) or `.claude/skills/<name>/SKILL.md` (Claude Code), any separators. */
const SKILL_PATH_RE = /\.(?:opencode|claude)[\\/]skills[\\/]([^\\/]+)[\\/]SKILL\.md$/i;
const SKILL_TOOL_RE = /^skill$/i;
const SHELL_TOOL_RE = /^(bash|powershell|shell|sh|cmd|zsh)$/i;

/** One runtime call that should be declared in the static graph. */
export interface RuntimeCall {
  kind: 'subagent' | 'skill' | 'script';
  /** Calling agent (short or canonical name). */
  from: string;
  /** Callee: subagent name, skill name or script path (project-relative posix). */
  to: string;
  /** Step index in the trace (1-based) for the message. */
  step: number;
}

/** Static edge kinds that declare a call (same set `atlas overlay` treats as "declared never invoked"). */
const DECLARING_KINDS: ReadonlySet<AtlasEdge['kind']> = new Set(['delegates-to', 'uses-skill', 'runs-script']);

function skillFromToolInput(input: string | undefined): string | undefined {
  if (!input) return undefined;
  const s = input.trim();
  if (s.startsWith('{')) {
    try {
      const parsed = JSON.parse(s) as Record<string, unknown>;
      for (const key of ['skill', 'name', 'command', 'skill_name']) {
        const v = parsed[key];
        if (typeof v === 'string' && v.trim()) return v.trim().replace(/^\//, '');
      }
    } catch {
      /* fall through */
    }
    return undefined;
  }
  return s.replace(/^\//, '');
}

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

/**
 * Runtime calls in a trace: delegations (`collectDelegations`), skill loads
 * (SKILL.md reads or a `skill` tool call) and script runs (a shell tool whose
 * command mentions a script the atlas knows). `from` is the entry's agent, or
 * the primary agent when the runner did not attribute the step.
 */
export function collectRuntimeCalls(
  trace: TraceEntry[],
  graph: AtlasGraph,
  rootAgent = DEFAULT_ROOT_AGENT,
  kinds: ReadonlySet<AtlasCallKind> = new Set<AtlasCallKind>(['subagents', 'skills', 'scripts']),
): RuntimeCall[] {
  const calls: RuntimeCall[] = [];
  const stepOf = new Map<TraceEntry, number>();
  let step = 0;
  for (const e of trace) {
    if (e.type !== 'model_call') stepOf.set(e, ++step);
  }

  if (kinds.has('subagents')) {
    for (const d of collectDelegations(trace, rootAgent)) {
      calls.push({ kind: 'subagent', from: d.from, to: d.to, step: stepOf.get(d.entry) ?? 0 });
    }
  }

  const scripts = graph.nodes.filter((n): n is AtlasNode & { path: string } => n.kind === 'script' && typeof n.path === 'string');

  for (const e of trace) {
    const from = e.agent && e.type !== 'subagent' ? e.agent : rootAgent;
    if (kinds.has('skills')) {
      if (e.type === 'file_read' && e.input) {
        const m = SKILL_PATH_RE.exec(e.input);
        if (m?.[1]) calls.push({ kind: 'skill', from, to: m[1], step: stepOf.get(e) ?? 0 });
      } else if (e.type === 'tool_call' && SKILL_TOOL_RE.test(e.name)) {
        const skill = skillFromToolInput(e.input);
        if (skill) calls.push({ kind: 'skill', from, to: skill, step: stepOf.get(e) ?? 0 });
      }
    }
    if (kinds.has('scripts') && e.type === 'tool_call' && SHELL_TOOL_RE.test(e.name) && e.input) {
      const cmd = toPosix(e.input);
      for (const s of scripts) {
        if (cmd.includes(s.path) || cmd.includes(`/${s.path.split('/').pop()!}`) || cmd.includes(` ${s.path.split('/').pop()!}`)) {
          calls.push({ kind: 'script', from, to: s.path, step: stepOf.get(e) ?? 0 });
        }
      }
    }
  }
  return calls;
}

export type CallStatus = 'declared' | 'prose-only' | 'undeclared' | 'unknown-target';

export interface CallVerdict extends RuntimeCall {
  status: CallStatus;
  fromId: string;
  toId?: string;
}

function resolveTarget(index: AtlasNameIndex, graph: AtlasGraph, call: RuntimeCall): string | undefined {
  if (call.kind === 'subagent') return resolveAtlasNodeId(index, 'agent', call.to);
  if (call.kind === 'skill') return resolveAtlasNodeId(index, 'skill', call.to);
  return graph.nodes.find((n) => n.kind === 'script' && n.path === call.to)?.id;
}

/** Classify every runtime call against the static edges of the graph. */
export function verifyRuntimeCalls(calls: RuntimeCall[], graph: AtlasGraph): CallVerdict[] {
  const index = buildAtlasNameIndex(graph);
  const byPair = new Map<string, AtlasEdge[]>();
  for (const e of graph.edges) {
    if (e.source === 'runtime') continue; // only static / llm edges count as declarations
    const k = `${e.from}->${e.to}`;
    (byPair.get(k) ?? byPair.set(k, []).get(k)!).push(e);
  }
  return calls.map((call) => {
    const fromId = resolveAtlasNodeId(index, 'agent', call.from) ?? `agent:${call.from}`;
    const toId = resolveTarget(index, graph, call);
    if (!toId) return { ...call, status: 'unknown-target', fromId };
    const edges = byPair.get(`${fromId}->${toId}`) ?? [];
    if (edges.some((e) => DECLARING_KINDS.has(e.kind))) return { ...call, status: 'declared', fromId, toId };
    if (edges.some((e) => e.kind === 'mentions')) return { ...call, status: 'prose-only', fromId, toId };
    return { ...call, status: 'undeclared', fromId, toId };
  });
}

function label(v: CallVerdict): string {
  const kind = v.kind === 'subagent' ? 'delegates-to' : v.kind === 'skill' ? 'uses-skill' : 'runs-script';
  return `#${v.step} ${v.from} → ${v.to} (${kind})`;
}

export interface AtlasConsistencyOptions {
  graph?: AtlasGraph;
  rootAgent?: string;
}

/**
 * `atlas-consistency`: every subagent / skill / script call observed at runtime
 * must have a static edge (`delegates-to` / `uses-skill` / `runs-script`) from
 * the calling agent in the atlas graph. This is `runtime-undeclared-call` at the
 * level of a single test: the failure lists the undeclared pairs so the prompt
 * (or `permission.task`) can be fixed. A call declared only by a prose `@mention`
 * (atlas D-2) fails too unless `allow_mentions: true`; a callee the atlas does
 * not know at all is reported as unknown.
 */
export function assertAtlasConsistency(
  trace: TraceEntry[],
  def: { check?: AtlasCallKind[]; allow_mentions?: boolean },
  opts: AtlasConsistencyOptions = {},
): AssertionResult {
  const type = 'atlas-consistency';
  const kinds = new Set<AtlasCallKind>(def.check?.length ? def.check : ['subagents', 'skills', 'scripts']);
  const expected = `every runtime call (${[...kinds].join(', ')}) has a static edge from its caller`;
  if (!opts.graph) {
    return {
      type,
      expected,
      actual: undefined,
      passed: false,
      message: 'atlas-consistency needs the atlas graph: run with --project-dir pointing at the .opencode/ project',
    };
  }
  const rootAgent = opts.rootAgent ?? DEFAULT_ROOT_AGENT;
  const verdicts = verifyRuntimeCalls(collectRuntimeCalls(trace, opts.graph, rootAgent, kinds), opts.graph);
  const bad = verdicts.filter((v) => v.status === 'undeclared' || v.status === 'unknown-target' || (v.status === 'prose-only' && !def.allow_mentions));

  const actual = verdicts.length
    ? verdicts.map((v) => `${label(v)}: ${v.status}`).join('; ')
    : 'no subagent / skill / script calls in trace';
  const passed = bad.length === 0;
  const reasons = bad.map((v) =>
    v.status === 'unknown-target'
      ? `${label(v)} — callee unknown to atlas`
      : v.status === 'prose-only'
        ? `${label(v)} — declared only by a prose @mention (set allow_mentions: true to accept)`
        : `${label(v)} — no static edge in the atlas graph`,
  );
  return {
    type,
    expected,
    actual,
    passed,
    message: passed ? undefined : `undeclared runtime call${bad.length === 1 ? '' : 's'}: ${reasons.join('; ')}`,
  };
}
