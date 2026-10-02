import type BetterSqlite3 from 'better-sqlite3';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import type { AtlasGraph } from 'opencode-atlas';
import type { EvalSpec, RunResult, TestCaseResult, TraceEntry } from '../types.js';
import { buildAtlasNameIndex, resolveAtlasNodeId, type AtlasNameIndex, type TargetKind } from '../discovery/atlas-adapter.js';
import { loadEvalSpec } from '../eval/spec-loader.js';
import { declaredTarget, stripEvalSuffix } from '../eval/suite.js';
import { getRun, listRuns } from '../storage/runs.js';
import { buildInvocationReport } from './invocation-tracker.js';

/**
 * `atlas-runtime.json` — what agent-eval knows that the static atlas graph cannot:
 * which nodes were really invoked in eval runs, which agent→subagent / agent→skill
 * calls were observed, and which nodes are covered by eval specs (and how the last
 * run went). Consumed by `atlas overlay` / `atlas coverage` (S5b) and the dashboard
 * map (S6). Keys in `nodes` / `edges` are atlas node ids; names agent-eval could
 * not map to the graph land in `unmatched` so the architect sees them.
 */

export interface AtlasRuntimeNodeRuntime {
  /** Number of eval runs in the window in which the node was invoked (declared target or observed in traces). */
  invocations: number;
  /** ISO timestamp of the newest such run. */
  lastSeen: string;
  runIds: string[];
}

export interface AtlasRuntimeLastRun {
  runId: string;
  status: 'pass' | 'fail' | 'error';
  /** passed test cases / total test cases (manual review overrides honoured). */
  passRate: number;
  timestamp: string;
  cases: number;
  passed: number;
  /** Spec file the run executed. */
  spec?: string;
}

export interface AtlasRuntimeNodeEvals {
  /** Specs whose declared target is this node. */
  specs: string[];
  /** Total test cases across the direct specs. */
  cases: number;
  /** True when the node is reached only indirectly (parent of a subagent spec, `expect_*` assertion, command's agent). */
  indirect?: true;
  /** Specs that exercise the node indirectly (see `indirect`). */
  indirectSpecs?: string[];
  /**
   * True when every direct spec is a smoke stub — all its test cases tagged `stub` (`agent-eval init --from-opencode`,
   * the dashboard's "Generate eval stub"). A separate state on the map (S22); never counted as covered.
   */
  stub?: true;
  /** Newest run of the direct specs (falls back to indirect specs when there are none). */
  lastRun?: AtlasRuntimeLastRun;
}

export interface AtlasRuntimeNode {
  runtime?: AtlasRuntimeNodeRuntime;
  evals?: AtlasRuntimeNodeEvals;
}

export interface AtlasRuntimeEdge {
  /** Number of runs in which the call was observed. */
  invocations: number;
  lastSeen: string;
  runIds: string[];
}

export interface AtlasRuntimeUnmatched {
  name: string;
  kind: TargetKind;
  /** Runs that used the name (0 when it only appears in eval specs). */
  invocations: number;
  /** Where the name came from. */
  source: 'runs' | 'evals' | 'runs+evals';
  /** Specs that reference the name (target, parent or expect_* assertion). */
  specs?: string[];
}

export interface AtlasRuntimeWindow {
  from?: string;
  to?: string;
  runs: number;
  /** Branch filter that was applied; absent = all branches. */
  branch?: string;
  since?: string;
}

export interface AtlasRuntime {
  version: 1;
  source: 'agent-eval';
  projectRoot: string;
  generatedAt: string;
  window: AtlasRuntimeWindow;
  nodes: Record<string, AtlasRuntimeNode>;
  edges: Record<string, AtlasRuntimeEdge>;
  unmatched: AtlasRuntimeUnmatched[];
}

/** One parsed eval spec plus the path shown in the export. */
export interface EvalSpecEntry {
  /** Display path: posix, relative to the project root when inside it, absolute otherwise. */
  file: string;
  spec: EvalSpec;
}

/** A spec is a stub when it has cases and every case carries the `stub` tag. */
export function isStubSpec(spec: EvalSpec): boolean {
  return spec.test_cases.length > 0 && spec.test_cases.every((tc) => (tc.tags ?? []).includes('stub'));
}

export interface BuildAtlasRuntimeOptions {
  graph: AtlasGraph;
  runs: RunResult[];
  specs: EvalSpecEntry[];
  branch?: string;
  since?: string;
  now?: () => string;
}

// ---------------------------------------------------------------------------
// Pure aggregation
// ---------------------------------------------------------------------------

const toPosix = (p: string): string => p.replace(/\\/g, '/');

/** Display path for a spec file. */
export function specDisplayPath(file: string, projectRoot: string): string {
  const abs = resolve(file);
  const rel = relative(resolve(projectRoot), abs);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return toPosix(abs);
  return toPosix(rel);
}

/** Suite key of a run (spec file stem) — matches `suiteNameFromSpec`. */
function runSuite(run: RunResult): string {
  return stripEvalSuffix(basename(toPosix(run.suite ?? run.evalSpec)));
}

function specStem(entry: EvalSpecEntry): string {
  return stripEvalSuffix(basename(entry.spec.sourceFile ?? entry.file));
}

function effectiveStatus(tc: TestCaseResult): string {
  return tc.manualStatus ?? tc.status;
}

function lastRunOf(run: RunResult, specFile?: string): AtlasRuntimeLastRun {
  const cases = run.testCases.length;
  const passed = run.testCases.filter((tc) => effectiveStatus(tc) === 'pass').length;
  const out: AtlasRuntimeLastRun = {
    runId: run.runId,
    status: run.status,
    passRate: cases > 0 ? passed / cases : 0,
    timestamp: run.timestamp.toISOString(),
    cases,
    passed,
  };
  if (specFile) out.spec = specFile;
  return out;
}

class Counter<T extends { invocations: number; lastSeen: string; runIds: string[] }> {
  readonly map = new Map<string, T>();
  constructor(private readonly make: () => T) {}
  hit(key: string, run: RunResult): void {
    let v = this.map.get(key);
    if (!v) {
      v = this.make();
      this.map.set(key, v);
    }
    if (v.runIds.includes(run.runId)) return;
    v.runIds.push(run.runId);
    v.invocations += 1;
    const ts = run.timestamp.toISOString();
    if (ts > v.lastSeen) v.lastSeen = ts;
  }
}

/** Primary agent of a run (the one OpenCode was started with). */
function primaryAgentId(run: RunResult, graph: AtlasGraph, index: AtlasNameIndex): string | undefined {
  if (run.parent) return resolveAtlasNodeId(index, 'agent', run.parent);
  if (run.mode === 'command' && run.command) {
    const cmdId = resolveAtlasNodeId(index, 'command', run.command);
    const viaFrontmatter = cmdId ? graph.edges.find((e) => e.from === cmdId && e.kind === 'delegates-to' && e.to.startsWith('agent:'))?.to : undefined;
    if (viaFrontmatter) return viaFrontmatter;
    for (const name of run.usedAgents ?? []) {
      const id = resolveAtlasNodeId(index, 'agent', name);
      if (id) return id;
    }
    return undefined;
  }
  if (run.mode === 'skill') {
    for (const name of run.usedAgents ?? []) {
      const id = resolveAtlasNodeId(index, 'agent', name);
      if (id) return id;
    }
    return undefined;
  }
  return resolveAtlasNodeId(index, 'agent', run.agent);
}

/** Names observed in one run's traces, grouped by kind. */
function traceNames(trace: TraceEntry[], agentName: string): { agents: string[]; skills: string[]; commands: string[] } {
  const report = buildInvocationReport(trace, agentName, [], [], []);
  return { agents: report.subagentsCalled, skills: report.skillsLoaded, commands: report.commandsLoaded };
}

/**
 * Aggregate runs + specs into the runtime overlay for one atlas graph.
 * Pure: no filesystem, no database.
 */
export function buildAtlasRuntime(opts: BuildAtlasRuntimeOptions): AtlasRuntime {
  const { graph, runs, specs } = opts;
  const index = buildAtlasNameIndex(graph);
  const nodeRuntime = new Counter<AtlasRuntimeNodeRuntime>(() => ({ invocations: 0, lastSeen: '', runIds: [] }));
  const edgeRuntime = new Counter<AtlasRuntimeEdge>(() => ({ invocations: 0, lastSeen: '', runIds: [] }));
  const unmatched = new Map<string, AtlasRuntimeUnmatched>();
  const unmatchedRuns = new Map<string, Set<string>>();

  const noteUnmatched = (kind: TargetKind, name: string, run?: RunResult, spec?: string): void => {
    const key = `${kind}:${name}`;
    let u = unmatched.get(key);
    if (!u) {
      u = { name, kind, invocations: 0, source: run ? 'runs' : 'evals' };
      unmatched.set(key, u);
      unmatchedRuns.set(key, new Set());
    }
    if (run) {
      const seen = unmatchedRuns.get(key)!;
      if (!seen.has(run.runId)) {
        seen.add(run.runId);
        u.invocations += 1;
      }
      if (u.source === 'evals') u.source = 'runs+evals';
    }
    if (spec) {
      u.specs = [...new Set([...(u.specs ?? []), spec])].sort();
      if (u.source === 'runs') u.source = 'runs+evals';
    }
  };

  const resolveOrNote = (kind: TargetKind, name: string, run: RunResult): string | undefined => {
    const id = resolveAtlasNodeId(index, kind, name);
    if (!id) noteUnmatched(kind, name, run);
    return id;
  };

  // ---------- runtime from runs ----------
  for (const run of runs) {
    const usedIds = new Set<string>();
    for (const name of run.usedAgents ?? []) {
      const id = resolveOrNote('agent', name, run);
      if (id) usedIds.add(id);
    }
    for (const name of run.usedSkills ?? []) {
      const id = resolveOrNote('skill', name, run);
      if (id) usedIds.add(id);
    }
    for (const name of run.usedCommands ?? []) {
      const id = resolveOrNote('command', name, run);
      if (id) usedIds.add(id);
    }

    const from = primaryAgentId(run, graph, index);
    for (const tc of run.testCases) {
      const names = traceNames(tc.trace, run.agent);
      const targets: Array<[TargetKind, string]> = [
        ...names.agents.map((n): [TargetKind, string] => ['agent', n]),
        ...names.skills.map((n): [TargetKind, string] => ['skill', n]),
        ...names.commands.map((n): [TargetKind, string] => ['command', n]),
      ];
      for (const [kind, name] of targets) {
        const to = resolveOrNote(kind, name, run);
        if (!to) continue;
        usedIds.add(to);
        if (from && from !== to) edgeRuntime.hit(`${from}->${to}`, run);
      }
    }
    if (from) usedIds.add(from);
    for (const id of usedIds) nodeRuntime.hit(id, run);
  }

  // ---------- eval coverage from specs ----------
  const direct = new Map<string, Set<string>>();
  const indirect = new Map<string, Set<string>>();
  const stubFiles = new Set<string>();
  const casesByNode = new Map<string, number>();
  const add = (bucket: Map<string, Set<string>>, id: string, file: string): void => {
    if (!bucket.has(id)) bucket.set(id, new Set());
    bucket.get(id)!.add(file);
  };
  const resolveSpecName = (kind: TargetKind, name: string, file: string): string | undefined => {
    const id = resolveAtlasNodeId(index, kind, name);
    if (!id) noteUnmatched(kind, name, undefined, file);
    return id;
  };

  for (const entry of specs) {
    const { spec, file } = entry;
    const target = declaredTarget(spec);
    if (isStubSpec(spec)) stubFiles.add(file);
    if (target.kind !== 'unknown') {
      const id = resolveSpecName(target.kind, target.name, file);
      if (id) {
        add(direct, id, file);
        casesByNode.set(id, (casesByNode.get(id) ?? 0) + spec.test_cases.length);
      }
    }
    if (spec.parent) {
      const id = resolveSpecName('agent', spec.parent, file);
      if (id) add(indirect, id, file);
    }
    if (target.kind === 'command') {
      const cmdId = resolveAtlasNodeId(index, 'command', target.name);
      const agentId = spec.agent
        ? resolveSpecName('agent', spec.agent, file)
        : cmdId
          ? graph.edges.find((e) => e.from === cmdId && e.kind === 'delegates-to' && e.to.startsWith('agent:'))?.to
          : undefined;
      if (agentId) add(indirect, agentId, file);
    }
    for (const tc of spec.test_cases) {
      for (const a of tc.assert) {
        if (a.type !== 'invocation') continue;
        for (const n of a.expect_subagents ?? []) {
          const id = resolveSpecName('agent', n, file);
          if (id) add(indirect, id, file);
        }
        for (const n of a.expect_skills ?? []) {
          const id = resolveSpecName('skill', n, file);
          if (id) add(indirect, id, file);
        }
        for (const n of a.expect_commands ?? []) {
          const id = resolveSpecName('command', n, file);
          if (id) add(indirect, id, file);
        }
      }
    }
  }

  // newest run per spec stem
  const newestBySuite = new Map<string, RunResult>();
  for (const run of runs) {
    const key = runSuite(run);
    const prev = newestBySuite.get(key);
    if (!prev || run.timestamp > prev.timestamp) newestBySuite.set(key, run);
  }
  const specFileByStem = new Map(specs.map((e) => [specStem(e), e.file]));
  const newestForSpecs = (files: Iterable<string>): AtlasRuntimeLastRun | undefined => {
    let best: RunResult | undefined;
    for (const file of files) {
      const run = newestBySuite.get(stripEvalSuffix(basename(file)));
      if (run && (!best || run.timestamp > best.timestamp)) best = run;
    }
    return best ? lastRunOf(best, specFileByStem.get(runSuite(best))) : undefined;
  };

  // ---------- assemble ----------
  const nodes: Record<string, AtlasRuntimeNode> = {};
  const nodeIds = new Set<string>([...nodeRuntime.map.keys(), ...direct.keys(), ...indirect.keys()]);
  for (const id of [...nodeIds].sort()) {
    const node: AtlasRuntimeNode = {};
    const rt = nodeRuntime.map.get(id);
    if (rt) node.runtime = { ...rt, runIds: [...rt.runIds].sort() };
    const d = direct.get(id);
    const ind = indirect.get(id);
    if (d || ind) {
      const evals: AtlasRuntimeNodeEvals = { specs: [...(d ?? [])].sort(), cases: casesByNode.get(id) ?? 0 };
      if (ind) {
        const only = [...ind].filter((f) => !d?.has(f)).sort();
        if (only.length) evals.indirectSpecs = only;
      }
      if (!d) evals.indirect = true;
      else if ([...d].every((f) => stubFiles.has(f))) evals.stub = true;
      const lastRun = newestForSpecs(d ?? ind ?? []);
      if (lastRun) evals.lastRun = lastRun;
      node.evals = evals;
    }
    nodes[id] = node;
  }

  const edges: Record<string, AtlasRuntimeEdge> = {};
  for (const key of [...edgeRuntime.map.keys()].sort()) {
    const e = edgeRuntime.map.get(key)!;
    edges[key] = { ...e, runIds: [...e.runIds].sort() };
  }

  const timestamps = runs.map((r) => r.timestamp.toISOString()).sort();
  const window: AtlasRuntimeWindow = { runs: runs.length };
  if (timestamps.length) {
    window.from = timestamps[0]!;
    window.to = timestamps[timestamps.length - 1]!;
  }
  if (opts.branch) window.branch = opts.branch;
  if (opts.since) window.since = opts.since;

  return {
    version: 1,
    source: 'agent-eval',
    projectRoot: toPosix(graph.projectRoot),
    generatedAt: (opts.now ?? (() => new Date().toISOString()))(),
    window,
    nodes,
    edges,
    unmatched: [...unmatched.values()]
      .map((u) => ({ ...u }))
      .sort((a, b) => b.invocations - a.invocations || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)),
  };
}

// ---------------------------------------------------------------------------
// Loaders (database + evals directory)
// ---------------------------------------------------------------------------

/** Normalise a path for comparing `runs.project_path` values written on different OSes / with different casing. */
export function normalizeProjectPath(p: string): string {
  let n = toPosix(resolve(p)).replace(/\/+$/, '');
  if (process.platform === 'win32') n = n.toLowerCase();
  return n;
}

export interface ProjectMatch {
  /** Directory used for the static scan (the first existing candidate). */
  root: string;
  /** Exact `runs.project_path` values to query (may differ in separators/casing). */
  storedPaths: string[];
  /** Human-readable `runs.project` names seen for those paths. */
  names: string[];
}

/**
 * Resolve `--project <path|name>` against the DB: a directory path matches by
 * normalised path, anything else by `runs.project` name or project_path basename.
 */
export function findProject(db: BetterSqlite3.Database, projectArg: string): ProjectMatch | null {
  const rows = db
    .prepare(`SELECT DISTINCT project_path, project FROM runs WHERE project_path IS NOT NULL`)
    .all() as { project_path: string; project: string | null }[];
  const isDir = existsSync(projectArg) && statSync(projectArg).isDirectory();
  const wanted = isDir ? normalizeProjectPath(projectArg) : projectArg.trim().toLowerCase();
  const matched = rows.filter((r) => {
    if (isDir) return normalizeProjectPath(r.project_path) === wanted;
    return (r.project ?? '').toLowerCase() === wanted || basename(toPosix(r.project_path)).toLowerCase() === wanted;
  });
  if (isDir) {
    return {
      root: resolve(projectArg),
      storedPaths: [...new Set(matched.map((r) => r.project_path))],
      names: [...new Set(matched.map((r) => r.project).filter((n): n is string => !!n))],
    };
  }
  if (matched.length === 0) return null;
  const existing = matched.find((r) => existsSync(r.project_path));
  return {
    root: resolve((existing ?? matched[0]!).project_path),
    storedPaths: [...new Set(matched.map((r) => r.project_path))],
    names: [...new Set(matched.map((r) => r.project).filter((n): n is string => !!n))],
  };
}

/** Branches (with run counts) recorded for the given stored project paths — for the "no runs on this branch" hint. */
export function branchesForProject(db: BetterSqlite3.Database, storedPaths: string[]): Array<{ branch: string | null; runs: number }> {
  if (storedPaths.length === 0) return [];
  const placeholders = storedPaths.map(() => '?').join(',');
  return db
    .prepare(
      `SELECT git_branch AS branch, COUNT(*) AS runs FROM runs WHERE archived_at IS NULL AND project_path IN (${placeholders}) GROUP BY git_branch ORDER BY runs DESC, git_branch ASC`,
    )
    .all(...storedPaths) as Array<{ branch: string | null; runs: number }>;
}

export interface LoadRunsOptions {
  storedPaths: string[];
  /** Branch name; omit for all branches. */
  branch?: string;
  /** ISO timestamp; runs strictly older are dropped. */
  since?: string;
}

/** Active (non-archived) runs for a project, hydrated with test cases and traces, newest first. */
export function loadRunsForProject(db: BetterSqlite3.Database, opts: LoadRunsOptions): RunResult[] {
  const out: RunResult[] = [];
  const seen = new Set<string>();
  for (const p of opts.storedPaths) {
    const listOpts: Parameters<typeof listRuns>[1] = { project: p };
    if (opts.branch) listOpts.branch = opts.branch;
    for (const row of listRuns(db, listOpts)) {
      if (seen.has(row.run_id)) continue;
      if (opts.since && row.timestamp < opts.since) continue;
      const run = getRun(db, row.run_id);
      if (!run) continue;
      seen.add(row.run_id);
      out.push(run);
    }
  }
  out.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());
  return out;
}

export interface LoadSpecsResult {
  specs: EvalSpecEntry[];
  /** `file: reason` for specs that failed schema validation. */
  invalid: Array<{ file: string; error: string }>;
}

/** Parse every `*.eval.yaml` in `dir`; invalid specs are reported, not thrown. */
export function loadEvalSpecEntries(dir: string, projectRoot: string): LoadSpecsResult {
  const specs: EvalSpecEntry[] = [];
  const invalid: Array<{ file: string; error: string }> = [];
  if (!existsSync(dir)) return { specs, invalid };
  for (const entry of readdirSync(dir).sort()) {
    if (!entry.endsWith('.eval.yaml') && !entry.endsWith('.eval.yml')) continue;
    const full = join(dir, entry);
    const file = specDisplayPath(full, projectRoot);
    try {
      specs.push({ file, spec: loadEvalSpec(full) });
    } catch (err) {
      invalid.push({ file, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { specs, invalid };
}

// ---------------------------------------------------------------------------
// Summary (for the CLI and the dashboard tile)
// ---------------------------------------------------------------------------

/**
 * Four eval-coverage states, the same as `atlas coverage` and the dashboard map (S10/S22):
 * `nodesCovered` = nodes with a real spec of their own, `nodesStubOnly` = nodes whose own specs are all smoke stubs,
 * `nodesIndirectOnly` = nodes only reached through another spec (`parent`, `expect_*`, a command's agent),
 * `uncovered` = none of these. `nodesCovered` includes neither stub nor indirect nodes.
 */
export interface AtlasRuntimeSummary {
  runs: number;
  nodesWithRuntime: number;
  /** Nodes with ≥ 1 real spec whose declared target is the node (own spec, not a stub). */
  nodesCovered: number;
  /** Nodes whose only own specs are smoke stubs (`evals.stub`). */
  nodesStubOnly: number;
  /** Nodes without a spec of their own that another spec expects (`evals.indirect`). */
  nodesIndirectOnly: number;
  /** Nodes whose newest run is not fully green — own or indirect spec alike. */
  nodesFailing: string[];
  edgesObserved: number;
  unmatched: AtlasRuntimeUnmatched[];
  /** agent/skill/command nodes of the graph without any eval spec (direct or indirect). */
  uncovered: string[];
}

export function summarizeAtlasRuntime(graph: AtlasGraph, runtime: AtlasRuntime): AtlasRuntimeSummary {
  const entries = Object.entries(runtime.nodes);
  const withEvals = entries.filter(([, n]) => n.evals);
  const own = withEvals.filter(([, n]) => (n.evals?.specs.length ?? 0) > 0 && n.evals?.stub !== true);
  const stubOnly = withEvals.filter(([, n]) => (n.evals?.specs.length ?? 0) > 0 && n.evals?.stub === true);
  const indirectOnly = withEvals.filter(([, n]) => n.evals?.indirect === true && n.evals.specs.length === 0);
  const failing = withEvals
    .filter(([, n]) => n.evals?.lastRun && (n.evals.lastRun.status !== 'pass' || n.evals.lastRun.passRate < 1))
    .map(([id]) => id);
  const testable = graph.nodes.filter((n) => n.kind === 'agent' || n.kind === 'skill' || n.kind === 'command');
  const uncovered = testable.filter((n) => !runtime.nodes[n.id]?.evals).map((n) => n.id).sort();
  return {
    runs: runtime.window.runs,
    nodesWithRuntime: entries.filter(([, n]) => n.runtime).length,
    nodesCovered: own.length,
    nodesStubOnly: stubOnly.length,
    nodesIndirectOnly: indirectOnly.length,
    nodesFailing: failing,
    edgesObserved: Object.keys(runtime.edges).length,
    unmatched: runtime.unmatched,
    uncovered,
  };
}
