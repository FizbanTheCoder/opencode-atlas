/**
 * Pure, browser-safe helpers for the atlas map page (S6). No Node imports, only type imports from
 * `opencode-atlas`, so the same module is used by the client components, the API routes and the tests.
 *
 * Contracts (docs/PLAN-parallel.md §2.6, docs/tasks/overlay-coverage.md):
 *  - `AtlasGraph` from opencode-atlas (static truth);
 *  - `AtlasRuntime` = atlas-runtime.json produced by agent-eval `export-atlas` (S5a);
 *  - overlay = `meta.runtime` / `meta.evals` on nodes, `meta.runtime` on edges, extra issues (S5b `applyOverlay`).
 * When the graph already carries `meta.runtime` (S5b applied it server-side) nothing is recomputed here.
 *
 * Eval coverage has THREE visible states (S10, same semantics as atlas `nodeEvalStatus`): `covered` (spec of its own),
 * `indirect` (no own spec, only expected by another spec's `expect_*` / `parent` — amber dashed on the map, its own
 * column in the panel, never counted as covered) and `uncovered`; `failing` overrides both when the last run is red.
 */
import type { AtlasEdge, AtlasGraph, AtlasNode, LintIssue, NodeKind, IssueSeverity } from 'opencode-atlas';

// ---------------------------------------------------------------------------------------------------
// Runtime overlay contract
// ---------------------------------------------------------------------------------------------------

export interface NodeRuntimeMeta {
  invocations: number;
  lastSeen?: string;
  runIds?: string[];
}

export type EvalRunStatus = 'pass' | 'fail' | 'error';

export interface NodeEvalLastRun {
  runId: string;
  status: EvalRunStatus;
  /** pass / total test cases of the last run, 0..1 */
  passRate: number;
  timestamp?: string;
}

export interface NodeEvalMeta {
  /** Spec files (relative to the project root) targeting this node, e.g. `evals/test-wizard.eval.yaml`. */
  specs: string[];
  cases: number;
  lastRun?: NodeEvalLastRun;
  /** No spec of its own — only expected by another spec (`expect_subagents/expect_skills/expect_commands`, `parent`). */
  indirect?: boolean;
  /** Specs that exercise the node indirectly (see `indirect`). */
  indirectSpecs?: string[];
  /** Every own spec is a smoke stub (all cases tagged `stub`) — separate state `stub` (S22), never "covered". */
  stub?: boolean;
}

export interface RuntimeUnmatched {
  name: string;
  kind?: string;
  invocations?: number;
}

export interface AtlasRuntime {
  version: 1;
  source: string;
  projectRoot?: string;
  generatedAt?: string;
  window?: { from?: string; to?: string; runs?: number; branch?: string };
  nodes: Record<string, { runtime?: NodeRuntimeMeta; evals?: NodeEvalMeta }>;
  edges?: Record<string, NodeRuntimeMeta>;
  unmatched?: Array<RuntimeUnmatched | string>;
}

/** `source` of an edge once S5b's overlay adds runtime-only edges. */
export type EdgeSourceEx = 'static' | 'llm' | 'runtime';

export interface EdgeMeta {
  runtime?: NodeRuntimeMeta;
  /** Set by the overlay on static edges never observed in a window where the source node ran. */
  neverInvoked?: boolean;
}

export type OverlayEdge = Omit<AtlasEdge, 'source'> & { source: EdgeSourceEx; meta?: EdgeMeta };

/** What `/api/map` returns. */
export interface MapPayload {
  graph: AtlasGraph;
  runtime?: AtlasRuntime;
  /** True when the server already applied the overlay (S5b `applyOverlay`). */
  overlayApplied?: boolean;
  /** Where the runtime came from, for the UI banner. */
  runtimeSource?: string;
  /**
   * Warnings raised by the server while building the graph — e.g. the spec files it had to skip
   * (`invalid spec skipped: <file>: <reason>`). Not lint warnings: those live in the graph.
   */
  warnings?: string[];
}

/**
 * Merge a live update into the payload the page already shows.
 *
 * The SSE `graph` event carries only the graph and the runtime, so replacing the whole payload
 * would silently drop everything only the initial fetch had — including the server warnings
 * (#57). Fields the update does not mention are kept.
 */
export function mergeMapPayload(
  prev: MapPayload | null,
  incoming: Partial<MapPayload>,
): MapPayload | null {
  if (!prev) return incoming as MapPayload;
  const merged: MapPayload = { ...prev, ...incoming };
  if (incoming.warnings === undefined && prev.warnings !== undefined) {
    merged.warnings = prev.warnings;
  }
  return merged;
}

export const COVERABLE_KINDS: ReadonlySet<NodeKind> = new Set<NodeKind>(['agent', 'command', 'skill']);

/** Static edge kinds an overlay can confirm or refute. */
const CALL_EDGE_KINDS = new Set<string>(['delegates-to', 'uses-skill', 'runs-script', 'invokes-command']);
/** S23: only agents, skills and commands promise calls an eval can exercise (no script→script / instruction-file noise). */
const CALL_SOURCE_KINDS = new Set<string>(['agent', 'skill', 'command']);

export const edgeKey = (e: Pick<AtlasEdge, 'from' | 'to'>): string => `${e.from}->${e.to}`;
export const edgeId = (e: Pick<AtlasEdge, 'from' | 'to' | 'kind'>): string => `${e.from}|${e.to}|${e.kind}`;

export function nodeRuntime(node: AtlasNode): NodeRuntimeMeta | undefined {
  const rt = node.meta?.['runtime'];
  return rt && typeof rt === 'object' ? (rt as NodeRuntimeMeta) : undefined;
}

export function nodeEvals(node: AtlasNode): NodeEvalMeta | undefined {
  const ev = node.meta?.['evals'];
  return ev && typeof ev === 'object' ? (ev as NodeEvalMeta) : undefined;
}

export function hasOverlay(graph: AtlasGraph): boolean {
  return !!(graph.meta as unknown as Record<string, unknown> | undefined)?.['runtime'];
}

/**
 * Local equivalent of S5b `applyOverlay` (same algorithm as docs/tasks/overlay-coverage.md §1). Pure.
 * Used until the atlas package exports `applyOverlay`; then the server applies it and this is a no-op
 * (guarded by `hasOverlay`).
 */
export function applyRuntimeLocally(graph: AtlasGraph, runtime: AtlasRuntime | undefined): AtlasGraph {
  if (!runtime || hasOverlay(graph)) return graph;
  const nodes: AtlasNode[] = graph.nodes.map((n) => ({ ...n, meta: { ...n.meta } }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const issues: LintIssue[] = [...graph.issues];
  const edges: OverlayEdge[] = graph.edges.map((e) => ({ ...(e as OverlayEdge) }));
  const edgeByKey = new Map<string, OverlayEdge[]>();
  for (const e of edges) {
    const list = edgeByKey.get(edgeKey(e)) ?? [];
    list.push(e);
    edgeByKey.set(edgeKey(e), list);
  }

  for (const [id, entry] of Object.entries(runtime.nodes ?? {})) {
    const node = byId.get(id);
    if (!node) {
      issues.push({
        rule: 'runtime-unmatched-name',
        severity: 'warning',
        message: `agent-eval reported "${id}" but the atlas has no such node — the name mapping (meta.shortName) is broken or the element was removed.`,
      });
      continue;
    }
    if (entry.runtime) node.meta['runtime'] = entry.runtime;
    if (entry.evals) node.meta['evals'] = entry.evals;
  }

  for (const [key, rt] of Object.entries(runtime.edges ?? {})) {
    const arrow = key.indexOf('->');
    if (arrow < 0) continue;
    const from = key.slice(0, arrow);
    const to = key.slice(arrow + 2);
    const existing = edgeByKey.get(key);
    if (existing && existing.length) {
      for (const e of existing) e.meta = { ...(e.meta ?? {}), runtime: rt };
      continue;
    }
    if (!byId.has(from) || !byId.has(to)) {
      issues.push({
        rule: 'runtime-unmatched-name',
        severity: 'warning',
        message: `agent-eval observed a call ${from} → ${to} but at least one side is not an atlas node.`,
        nodeId: byId.has(from) ? from : undefined,
      });
      continue;
    }
    const fromNode = byId.get(from)!;
    const toNode = byId.get(to)!;
    const kind: AtlasEdge['kind'] =
      toNode.kind === 'skill' ? 'uses-skill' : toNode.kind === 'script' ? 'runs-script' : toNode.kind === 'command' ? 'invokes-command' : 'delegates-to';
    const edge: OverlayEdge = {
      from,
      to,
      kind,
      source: 'runtime',
      confidence: 1,
      evidence: `agent-eval: ${rt.invocations} runs${rt.lastSeen ? `, last ${rt.lastSeen}` : ''}`,
      meta: { runtime: rt },
    };
    edges.push(edge);
    edgeByKey.set(key, [edge]);
    issues.push({
      rule: 'runtime-undeclared-call',
      severity: 'warning',
      message: `Hidden coupling: ${fromNode.name} calls ${toNode.name} in ${rt.invocations} run(s) although neither its prompt nor permission.task declares it.`,
      nodeId: from,
      path: fromNode.path,
    });
  }

  for (const e of edges) {
    if (e.source !== 'static' || !CALL_EDGE_KINDS.has(e.kind) || e.meta?.runtime) continue;
    const src = byId.get(e.from);
    const srcRuns = src ? nodeRuntime(src)?.invocations ?? 0 : 0;
    if (!src || !CALL_SOURCE_KINDS.has(src.kind) || srcRuns <= 0) continue; // no runs of the source at all → no evidence either way
    const target = byId.get(e.to);
    // S22: only a smoke stub of the source ran → unverified (info), not a dead declaration (warning).
    const stubOnly = nodeIsStub(src);
    e.meta = { ...(e.meta ?? {}), neverInvoked: !stubOnly };
    issues.push({
      rule: 'declared-never-invoked',
      severity: stubOnly ? 'info' : 'warning',
      message: stubOnly
        ? `${src.name} declares ${e.kind} ${target?.name ?? e.to} but only its smoke stub ran (${srcRuns} run(s)) — a stub does not exercise the flow; not a verdict, replace the stub with a real scenario.`
        : `${src.name} declares ${e.kind} ${target?.name ?? e.to} but never used it in ${srcRuns} observed run(s) — dead declaration or untested path.`,
      nodeId: e.from,
      path: src.path,
    });
  }

  for (const node of nodes) {
    if (!COVERABLE_KINDS.has(node.kind)) continue;
    const ev = nodeEvals(node);
    if (!ev || (!ev.specs?.length && !ev.indirect)) {
      issues.push({
        rule: 'no-eval-coverage',
        severity: 'warning',
        message: `${node.kind} ${node.name} has no eval spec — a prompt change here cannot be verified by agent-eval.`,
        nodeId: node.id,
        path: node.path,
      });
      continue;
    }
    const indirect = nodeIsIndirect(node);
    if (nodeIsStub(node)) {
      issues.push({
        rule: 'eval-coverage-stub',
        severity: 'info',
        message: `${node.kind} ${node.name} has only a smoke stub (${ev.specs.join(', ')}) — it proves the ${node.kind} can be invoked, not that it behaves; replace the stub prompt with a real scenario (not counted as covered).`,
        nodeId: node.id,
        path: node.path,
      });
    }
    if (indirect) {
      const via = ev.indirectSpecs?.length ? ev.indirectSpecs.join(', ') : 'another spec';
      issues.push({
        rule: 'eval-coverage-indirect',
        severity: 'warning',
        message: `${node.kind} ${node.name} is expected by ${via} (expect_* / parent) but has no spec of its own — its behaviour is tested only through the orchestrator; add evals/<name>.eval.yaml with \`${node.kind}: ${node.name}\`.`,
        nodeId: node.id,
        path: node.path,
      });
    }
    if (ev.lastRun && (ev.lastRun.status !== 'pass' || ev.lastRun.passRate < 1)) {
      issues.push({
        rule: 'eval-failing',
        severity: 'error',
        message: indirect
          ? `${node.kind} ${node.name} is part of a failing eval (${(ev.indirectSpecs ?? []).join(', ') || 'indirect spec'}: ${ev.lastRun.status}, ${Math.round(ev.lastRun.passRate * 100)}% cases passed, run ${ev.lastRun.runId}) and has no spec of its own.`
          : `${node.kind} ${node.name}: last eval run ${ev.lastRun.status} (${Math.round(ev.lastRun.passRate * 100)}% cases passed, run ${ev.lastRun.runId}).`,
        nodeId: node.id,
        path: node.path,
      });
    }
  }

  for (const u of runtime.unmatched ?? []) {
    const name = typeof u === 'string' ? u : u.name;
    const inv = typeof u === 'string' ? undefined : u.invocations;
    issues.push({
      rule: 'runtime-unmatched-name',
      severity: 'warning',
      message: `agent-eval could not map "${name}"${inv ? ` (${inv} invocation(s))` : ''} to any atlas node — invisible on this map.`,
    });
  }

  const cov = coverageReport({ ...graph, nodes, edges: edges as unknown as AtlasEdge[], issues });
  const runtimeMeta = {
    source: runtime.source,
    window: runtime.window,
    coverage: { covered: cov.totals.covered, stub: cov.totals.stub, indirect: cov.totals.indirect, total: cov.totals.total, byKind: cov.byKind },
  };
  return {
    ...graph,
    nodes,
    edges: edges as unknown as AtlasEdge[],
    issues,
    meta: { ...graph.meta, ...({ runtime: runtimeMeta } as object) },
  };
}

// ---------------------------------------------------------------------------------------------------
// Coverage
// ---------------------------------------------------------------------------------------------------

/**
 * `covered` = real spec of its own (last run green or never ran) · `stub` = only smoke stubs of its own (S22) ·
 * `indirect` = no own spec, only expected by another spec · `uncovered` = neither · `failing` = last run red (own,
 * stub or indirect spec) · `n/a` = kind outside COVERABLE_KINDS.
 * Same semantics as `nodeEvalStatus` in opencode-atlas (`"none"` there is `'n/a'` here).
 */
export type CoverageState = 'covered' | 'stub' | 'indirect' | 'uncovered' | 'failing' | 'n/a';

const lastRunFailing = (ev: NodeEvalMeta): boolean => !!ev.lastRun && (ev.lastRun.status !== 'pass' || ev.lastRun.passRate < 1);

/** true when at least one spec targets the node directly. */
export const nodeHasOwnSpec = (node: AtlasNode): boolean => (nodeEvals(node)?.specs?.length ?? 0) > 0;

/** true when every spec of its own is a smoke stub (`stub`, S22). */
export const nodeIsStub = (node: AtlasNode): boolean => {
  const ev = nodeEvals(node);
  return !!ev && (ev.specs?.length ?? 0) > 0 && ev.stub === true;
};

/** true when the node has no spec of its own but another spec expects it (`indirect`). */
export const nodeIsIndirect = (node: AtlasNode): boolean => {
  const ev = nodeEvals(node);
  return !!ev && !ev.specs?.length && (ev.indirect === true || (ev.indirectSpecs?.length ?? 0) > 0);
};

export function coverageState(node: AtlasNode): CoverageState {
  if (!COVERABLE_KINDS.has(node.kind)) return 'n/a';
  const ev = nodeEvals(node);
  if (ev && ev.specs?.length) return lastRunFailing(ev) ? 'failing' : ev.stub === true ? 'stub' : 'covered';
  if (ev && nodeIsIndirect(node)) return lastRunFailing(ev) ? 'failing' : 'indirect';
  return 'uncovered';
}

/** Alias with the atlas name, so code written against `opencode-atlas` reads the same here. */
export const nodeEvalStatus = coverageState;

/** Every coverable node lands in exactly one bucket: covered / stub / indirect / failing / uncovered (the lists). */
export interface CoverageRow {
  key: string;
  total: number;
  /** Real own spec, last run green (or never ran). */
  covered: number;
  /** Only smoke stubs of its own — NOT part of `pct` (S22). */
  stub: number;
  /** No own spec, expected by another spec, last run of that spec green — NOT part of `pct`. */
  indirect: number;
  /** 0..100, rounded — own specs only (`covered / total`). */
  pct: number;
  failing: number;
  neverInvoked: number;
  uncovered: AtlasNode[];
  indirectNodes: AtlasNode[];
  stubNodes: AtlasNode[];
  failingNodes: AtlasNode[];
}

export interface CoverageReport {
  totals: CoverageRow;
  rows: CoverageRow[];
  byKind: Record<string, { covered: number; stub: number; indirect: number; total: number }>;
}

export const NO_GROUP = '(no group)';

function emptyRow(key: string): CoverageRow {
  return { key, total: 0, covered: 0, stub: 0, indirect: 0, pct: 0, failing: 0, neverInvoked: 0, uncovered: [], indirectNodes: [], stubNodes: [], failingNodes: [] };
}

function finishRow(r: CoverageRow): CoverageRow {
  r.pct = r.total ? Math.round((r.covered / r.total) * 100) : 0;
  return r;
}

/** Same states as S5b `coverageReport` (per group). `neverInvoked` = `declared-never-invoked` issues per group. */
export function coverageReport(graph: AtlasGraph, by: 'group' | 'kind' = 'group'): CoverageReport {
  const rows = new Map<string, CoverageRow>();
  const totals = emptyRow('total');
  const byKind: Record<string, { covered: number; stub: number; indirect: number; total: number }> = {};
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  for (const node of graph.nodes) {
    if (!COVERABLE_KINDS.has(node.kind)) continue;
    const key = by === 'kind' ? node.kind : node.group ?? NO_GROUP;
    const row = rows.get(key) ?? emptyRow(key);
    rows.set(key, row);
    const state = coverageState(node);
    const bk = (byKind[node.kind] ??= { covered: 0, stub: 0, indirect: 0, total: 0 });
    row.total++;
    totals.total++;
    bk.total++;
    if (state === 'covered') {
      row.covered++;
      totals.covered++;
      bk.covered++;
    } else if (state === 'stub') {
      row.stub++;
      totals.stub++;
      bk.stub++;
      row.stubNodes.push(node);
      totals.stubNodes.push(node);
    } else if (state === 'indirect') {
      row.indirect++;
      totals.indirect++;
      bk.indirect++;
      row.indirectNodes.push(node);
      totals.indirectNodes.push(node);
    } else if (state === 'failing') {
      row.failing++;
      totals.failing++;
      row.failingNodes.push(node);
      totals.failingNodes.push(node);
    } else {
      row.uncovered.push(node);
      totals.uncovered.push(node);
    }
  }
  for (const issue of graph.issues) {
    if (issue.rule !== 'declared-never-invoked' || issue.severity !== 'warning' || !issue.nodeId) continue;
    const node = nodeById.get(issue.nodeId);
    const key = by === 'kind' ? node?.kind ?? 'unknown' : node?.group ?? NO_GROUP;
    const row = rows.get(key) ?? emptyRow(key);
    rows.set(key, row);
    row.neverInvoked++;
    totals.neverInvoked++;
  }
  const sorted = [...rows.values()].map(finishRow).sort((a, b) => a.key.localeCompare(b.key));
  return { totals: finishRow(totals), rows: sorted, byKind };
}

// ---------------------------------------------------------------------------------------------------
// Filters (state lives in the URL query so a view can be linked)
// ---------------------------------------------------------------------------------------------------

export interface MapFilters {
  kinds: NodeKind[];
  groups: string[];
  sources: EdgeSourceEx[];
  onlyProblems: boolean;
  onlyUncovered: boolean;
  /** With `onlyUncovered`: also keep nodes that are only indirectly tested or only have a stub (URL `indirect=1`). */
  includeIndirect: boolean;
  search: string;
}

export const ALL_KINDS: NodeKind[] = ['agent', 'skill', 'command', 'script', 'plugin', 'mcp-server', 'state-file', 'file', 'instruction-file', 'external'];
export const ALL_SOURCES: EdgeSourceEx[] = ['static', 'llm', 'runtime'];

export const DEFAULT_FILTERS: MapFilters = { kinds: [], groups: [], sources: [], onlyProblems: false, onlyUncovered: false, includeIndirect: false, search: '' };

const splitList = (v: string | null): string[] => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : []);

export function parseFilters(params: URLSearchParams): MapFilters {
  return {
    kinds: splitList(params.get('kinds')).filter((k): k is NodeKind => (ALL_KINDS as string[]).includes(k)),
    groups: splitList(params.get('groups')),
    sources: splitList(params.get('sources')).filter((s): s is EdgeSourceEx => (ALL_SOURCES as string[]).includes(s)),
    onlyProblems: params.get('problems') === '1',
    onlyUncovered: params.get('uncovered') === '1',
    includeIndirect: params.get('indirect') === '1',
    search: params.get('q') ?? '',
  };
}

/** Only non-default values are serialized; other params of `base` (`project`, `node`) are preserved. */
export function filtersToParams(filters: MapFilters, base?: URLSearchParams): URLSearchParams {
  const p = new URLSearchParams(base);
  for (const k of ['kinds', 'groups', 'sources', 'problems', 'uncovered', 'indirect', 'q']) p.delete(k);
  if (filters.kinds.length) p.set('kinds', filters.kinds.join(','));
  if (filters.groups.length) p.set('groups', filters.groups.join(','));
  if (filters.sources.length) p.set('sources', filters.sources.join(','));
  if (filters.onlyProblems) p.set('problems', '1');
  if (filters.onlyUncovered) p.set('uncovered', '1');
  if (filters.includeIndirect) p.set('indirect', '1');
  if (filters.search.trim()) p.set('q', filters.search.trim());
  return p;
}

export interface GraphView {
  nodes: AtlasNode[];
  edges: OverlayEdge[];
  /** Node ids that matched the search text (for highlighting). */
  matches: Set<string>;
}

export function issuesByNode(graph: AtlasGraph): Map<string, LintIssue[]> {
  const m = new Map<string, LintIssue[]>();
  for (const i of graph.issues) {
    if (!i.nodeId) continue;
    const list = m.get(i.nodeId) ?? [];
    list.push(i);
    m.set(i.nodeId, list);
  }
  return m;
}

const SEVERITY_RANK: Record<IssueSeverity, number> = { error: 3, warning: 2, info: 1 };

export function maxSeverity(issues: LintIssue[] | undefined): IssueSeverity | undefined {
  let best: IssueSeverity | undefined;
  for (const i of issues ?? []) if (!best || SEVERITY_RANK[i.severity] > SEVERITY_RANK[best]) best = i.severity;
  return best;
}

export function sortIssuesBySeverity<T extends LintIssue>(issues: T[]): T[] {
  return [...issues].sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || a.rule.localeCompare(b.rule) || (a.nodeId ?? '').localeCompare(b.nodeId ?? ''));
}

/**
 * Applies the filters. Kind/group/coverage filters select nodes ("only uncovered" = no spec at all; with
 * "include indirect" also the nodes that only another spec expects); "only problems" keeps nodes with issues
 * plus their direct neighbours; search keeps matching nodes plus their direct neighbours (matches are
 * reported separately so the canvas can highlight them). Edge-source filter drops edges only.
 */
export function applyFilters(graph: AtlasGraph, filters: MapFilters): GraphView {
  const issues = issuesByNode(graph);
  const allEdges = graph.edges as OverlayEdge[];
  const neighbours = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    let s = neighbours.get(a);
    if (!s) neighbours.set(a, (s = new Set()));
    s.add(b);
  };
  for (const e of allEdges) {
    link(e.from, e.to);
    link(e.to, e.from);
  }
  const withNeighbours = (ids: Set<string>): Set<string> => {
    const out = new Set(ids);
    for (const id of ids) for (const n of neighbours.get(id) ?? []) out.add(n);
    return out;
  };

  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const kindSet = new Set<string>(filters.kinds);
  const groupSet = new Set(filters.groups);
  const passesStatic = (id: string): boolean => {
    const n = byId.get(id);
    if (!n) return false;
    if (kindSet.size && !kindSet.has(n.kind)) return false;
    if (groupSet.size && !groupSet.has(n.group ?? NO_GROUP)) return false;
    return true;
  };

  let keep = new Set(graph.nodes.map((n) => n.id).filter(passesStatic));
  if (filters.onlyUncovered) {
    keep = new Set(
      [...keep].filter((id) => {
        const st = coverageState(byId.get(id)!);
        return st === 'uncovered' || (filters.includeIndirect && (st === 'indirect' || st === 'stub'));
      }),
    );
  }
  if (filters.onlyProblems) {
    const problem = new Set([...keep].filter((id) => (issues.get(id)?.length ?? 0) > 0));
    // neighbours give context, but hidden kinds/groups stay hidden
    keep = new Set([...withNeighbours(problem)].filter(passesStatic));
  }
  const matches = new Set<string>();
  const q = filters.search.trim().toLowerCase();
  if (q) {
    for (const id of keep) {
      const n = byId.get(id)!;
      if (n.name.toLowerCase().includes(q) || n.id.toLowerCase().includes(q)) matches.add(id);
    }
    const ctx = withNeighbours(matches);
    keep = new Set([...keep].filter((id) => ctx.has(id)));
  }
  const srcs = new Set<string>(filters.sources);
  const edges = allEdges.filter((e) => keep.has(e.from) && keep.has(e.to) && (!srcs.size || srcs.has(e.source)));
  return { nodes: graph.nodes.filter((n) => keep.has(n.id)), edges, matches };
}

// ---------------------------------------------------------------------------------------------------
// Cytoscape elements
// ---------------------------------------------------------------------------------------------------

export interface KindStyle {
  color: string;
  shape: string;
  label: string;
}

/** Validated categorical palette (dataviz skill validator, dark surface #0f172a): identity by hue AND shape. */
export const KIND_STYLE: Record<NodeKind, KindStyle> = {
  agent: { color: '#3987e5', shape: 'round-rectangle', label: 'agent' },
  skill: { color: '#d95926', shape: 'ellipse', label: 'skill' },
  command: { color: '#199e70', shape: 'hexagon', label: 'command' },
  script: { color: '#c98500', shape: 'diamond', label: 'script' },
  plugin: { color: '#d55181', shape: 'pentagon', label: 'plugin' },
  'mcp-server': { color: '#9085e9', shape: 'octagon', label: 'MCP server' },
  'state-file': { color: '#64748b', shape: 'barrel', label: 'state file' },
  file: { color: '#475569', shape: 'rectangle', label: 'file' },
  'instruction-file': { color: '#7c8ba1', shape: 'tag', label: 'instruction file' },
  external: { color: '#1e293b', shape: 'round-rectangle', label: 'external (unresolved)' },
};

/** Status colours (reserved, never reused for identity). */
export const STATUS_COLOR = {
  covered: '#22c55e',
  /** indirect only — amber, dashed border on the map (between green "own spec" and grey "nothing"). */
  indirect: '#fbbf24',
  /** stub only — violet, dotted border: a smoke stub proves invocation, not behaviour (S22). */
  stub: '#c084fc',
  uncovered: '#94a3b8',
  failing: '#ef4444',
  error: '#ef4444',
  warning: '#f59e0b',
  info: '#60a5fa',
  runtimeEdge: '#f59e0b',
  llmEdge: '#a78bfa',
  staticEdge: '#94a3b8',
  neverInvokedEdge: '#3f4a5c',
} as const;

export interface MapNodeData {
  id: string;
  label: string;
  fullName: string;
  kind: NodeKind;
  parent?: string;
  coverage: CoverageState;
  invocations: number;
  issueCount: number;
  severity?: IssueSeverity;
  match: boolean;
  isGroup?: boolean;
  [key: string]: unknown;
}

export interface MapEdgeData {
  id: string;
  source: string;
  target: string;
  kind: string;
  edgeSource: EdgeSourceEx;
  neverInvoked: boolean;
  invocations: number;
  [key: string]: unknown;
}

export interface CyElement<D> {
  data: D;
  classes?: string;
}

export interface CyElements {
  nodes: CyElement<MapNodeData>[];
  edges: CyElement<MapEdgeData>[];
}

export const groupParentId = (group: string): string => `group:${group}`;

/** Short display label: the alias OpenCode uses for nested agents, or the last path segment for files. */
export function displayLabel(node: AtlasNode): string {
  const short = node.meta?.['shortName'];
  if (typeof short === 'string' && short) return short;
  const i = node.name.lastIndexOf('/');
  return i >= 0 ? node.name.slice(i + 1) : node.name;
}

function edgeNeverInvoked(e: OverlayEdge, issuesFor: LintIssue[] | undefined, target: AtlasNode | undefined): boolean {
  if (e.meta?.neverInvoked) return true;
  if (!issuesFor || !target) return false;
  return issuesFor.some((i) => i.rule === 'declared-never-invoked' && (i.message.includes(target.name) || i.message.includes(target.id)));
}

/** Maps a (filtered) view onto cytoscape element definitions with compound parents per group. */
export function toCytoscapeElements(graph: AtlasGraph, view: GraphView): CyElements {
  const issues = issuesByNode(graph);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const nodes: CyElement<MapNodeData>[] = [];
  const groups = new Set<string>();
  for (const n of view.nodes) {
    const group = n.group;
    if (group) groups.add(group);
    const list = issues.get(n.id);
    const cov = coverageState(n);
    const invocations = nodeRuntime(n)?.invocations ?? 0;
    const sev = maxSeverity(list);
    const classes = [n.kind, `cov-${cov}`, sev ? `sev-${sev}` : 'sev-none', view.matches.has(n.id) ? 'match' : '', invocations > 0 ? 'invoked' : ''];
    nodes.push({
      data: {
        id: n.id,
        label: invocations > 0 ? `${displayLabel(n)} ×${invocations}` : displayLabel(n),
        fullName: n.name,
        kind: n.kind,
        parent: group ? groupParentId(group) : undefined,
        coverage: cov,
        invocations,
        issueCount: list?.length ?? 0,
        severity: sev,
        match: view.matches.has(n.id),
      },
      classes: classes.filter(Boolean).join(' '),
    });
  }
  for (const g of [...groups].sort()) {
    nodes.push({
      data: { id: groupParentId(g), label: g, fullName: g, kind: 'agent', coverage: 'n/a', invocations: 0, issueCount: 0, match: false, isGroup: true },
      classes: 'group',
    });
  }
  const edges: CyElement<MapEdgeData>[] = view.edges.map((e) => {
    const never = e.source === 'static' && edgeNeverInvoked(e, issues.get(e.from), byId.get(e.to));
    return {
      data: {
        id: edgeId(e),
        source: e.from,
        target: e.to,
        kind: e.kind,
        edgeSource: e.source,
        neverInvoked: never,
        invocations: e.meta?.runtime?.invocations ?? 0,
      },
      classes: [`src-${e.source}`, e.kind, never ? 'never-invoked' : ''].filter(Boolean).join(' '),
    };
  });
  return { nodes, edges };
}

// ---------------------------------------------------------------------------------------------------
// Evidence links
// ---------------------------------------------------------------------------------------------------

export interface Evidence {
  path?: string;
  line?: number;
  text: string;
}

/** `"<path>:<line>: <matched line>"` (static) or a free quote (llm/runtime). */
export function parseEvidence(evidence: string | undefined): Evidence | undefined {
  if (!evidence) return undefined;
  const m = /^([^\s:][^:]*?):(\d+):\s?([\s\S]*)$/.exec(evidence);
  if (!m) return { text: evidence };
  return { path: m[1], line: Number(m[2]), text: m[3] ?? '' };
}

/** `vscode://file/<root>/<path>:<line>` with forward slashes (works for `C:\…` too). */
export function vscodeLink(projectRoot: string, path: string, line?: number): string {
  const root = projectRoot.replace(/\\/g, '/').replace(/\/+$/, '');
  const rel = path.replace(/\\/g, '/').replace(/^\/+/, '');
  return `vscode://file/${root}/${rel}${line ? `:${line}` : ''}`;
}

// ---------------------------------------------------------------------------------------------------
// Synthetic graph (performance measurement, demo)
// ---------------------------------------------------------------------------------------------------

/** Deterministic graph with `n` nodes: ~n/30 groups, orchestrator → subagents → skills/scripts, issues + overlay. */
export function makeSyntheticGraph(n: number): AtlasGraph {
  const nodes: AtlasNode[] = [];
  const edges: OverlayEdge[] = [];
  const issues: LintIssue[] = [];
  const groups = Math.max(1, Math.round(n / 30));
  let seed = 42;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let g = 0; g < groups && nodes.length < n; g++) {
    const group = `family-${g + 1}`;
    const failing = g % 4 === 3;
    const orchestrator: AtlasNode = {
      id: `agent:orch-${g}`,
      kind: 'agent',
      name: `orch-${g}`,
      path: `.opencode/agents/orch-${g}.md`,
      meta: {
        mode: 'all',
        runtime: { invocations: 10 + g },
        evals: { specs: [`evals/orch-${g}.eval.yaml`], cases: 3, lastRun: { runId: `run-${g}`, status: failing ? 'fail' : 'pass', passRate: failing ? 0.5 : 1 } },
      },
      group,
    };
    nodes.push(orchestrator);
    const perGroup = Math.max(1, Math.floor(n / groups) - 1);
    for (let i = 0; i < perGroup && nodes.length < n; i++) {
      const kindRoll = rnd();
      const kind: NodeKind = kindRoll < 0.4 ? 'agent' : kindRoll < 0.7 ? 'skill' : kindRoll < 0.85 ? 'script' : kindRoll < 0.93 ? 'command' : 'file';
      const name = `${kind}-${g}-${i}`;
      const node: AtlasNode = { id: `${kind}:${name}`, kind, name, path: `.opencode/${kind}s/${name}.md`, meta: {}, group };
      if (kind === 'agent') node.meta['mode'] = 'subagent';
      if (COVERABLE_KINDS.has(kind) && rnd() < 0.5) node.meta['evals'] = { specs: [`evals/${name}.eval.yaml`], cases: 2 };
      // every third coverable node without a spec is only expected by the orchestrator's spec (indirect) — no extra rnd() call, the sequence stays stable
      else if (COVERABLE_KINDS.has(kind) && i % 3 === 0) node.meta['evals'] = { specs: [], cases: 0, indirect: true, indirectSpecs: [`evals/orch-${g}.eval.yaml`] };
      if (rnd() < 0.6) node.meta['runtime'] = { invocations: Math.floor(rnd() * 20) + 1 };
      nodes.push(node);
      const fromCandidates = nodes.slice(Math.max(0, nodes.length - 1 - 4), nodes.length - 1).filter((c) => c.kind === 'agent');
      const from = kind === 'agent' ? orchestrator : fromCandidates[Math.floor(rnd() * fromCandidates.length)] ?? orchestrator;
      const ekind: AtlasEdge['kind'] =
        kind === 'skill' ? 'uses-skill' : kind === 'script' ? 'runs-script' : kind === 'command' ? 'invokes-command' : kind === 'file' ? 'reads' : 'delegates-to';
      const roll = rnd();
      const src: EdgeSourceEx = roll < 0.85 ? 'static' : roll < 0.93 ? 'llm' : 'runtime';
      edges.push({
        from: from.id,
        to: node.id,
        kind: ekind,
        source: src,
        confidence: src === 'static' ? 1 : 0.8,
        evidence: src === 'static' ? `${from.path}:${i + 1}: @${name}` : `synthetic evidence for ${name}`,
        meta: src === 'runtime' ? { runtime: { invocations: 3 } } : undefined,
      });
      if (rnd() < 0.15) issues.push({ rule: 'delegation-not-permitted', severity: 'error', message: `${from.name} → ${name} not permitted`, nodeId: from.id, path: from.path, line: i + 1 });
      if (src === 'runtime') issues.push({ rule: 'runtime-undeclared-call', severity: 'warning', message: `${from.name} calls ${name} without declaring it`, nodeId: from.id });
    }
  }
  for (const node of nodes) {
    if (!COVERABLE_KINDS.has(node.kind)) continue;
    const st = coverageState(node);
    if (st === 'uncovered') issues.push({ rule: 'no-eval-coverage', severity: 'warning', message: `${node.name} has no eval spec`, nodeId: node.id, path: node.path });
    if (st === 'indirect') issues.push({ rule: 'eval-coverage-indirect', severity: 'warning', message: `${node.name} is only expected by the orchestrator spec, no spec of its own`, nodeId: node.id, path: node.path });
    if (st === 'failing') issues.push({ rule: 'eval-failing', severity: 'error', message: `${node.name}: last eval run failed`, nodeId: node.id, path: node.path });
  }
  return {
    version: 1,
    projectRoot: `<synthetic>/${n}`,
    generatedAt: new Date(0).toISOString(),
    nodes,
    edges: edges as unknown as AtlasEdge[],
    issues,
    meta: { externalPlugins: [], externalTools: [], instructions: [], ...({ runtime: { source: 'synthetic', window: { runs: 100 } } } as object) },
  };
}
