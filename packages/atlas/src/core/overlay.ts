import type {
  AtlasEdge,
  AtlasGraph,
  AtlasNode,
  CoverageCounts,
  EdgeKind,
  EdgeRuntimeMeta,
  LintIssue,
  NodeEvalMeta,
  NodeKind,
  NodeRuntimeMeta,
  RuntimeOverlay,
  RuntimeOverlayNode,
  RuntimeProjectMeta,
  RuntimeUnmatched,
} from "./model.js";

/**
 * Runtime overlay (S5b, plan phase 5): lays `atlas-runtime.json` (what agent-eval saw in real runs + which eval specs
 * exist) over the static graph. Pure: the input graph is not mutated; applying the same overlay twice gives the same
 * result (previous overlay data is stripped first).
 *
 * Writes
 *  - `node.meta.runtime`, `node.meta.evals`, `edge.meta.runtime`, `edge.meta.declaredNeverInvoked`
 *  - new edges with `source: "runtime"` for caller→callee pairs no prompt / permission.task declares
 *  - issues (rules in OVERLAY_RULES) — every message says what the finding means for the architect; eval coverage is
 *    three visible states: covered (own spec) / indirect (expected by another spec only — `eval-coverage-indirect`) /
 *    uncovered (`no-eval-coverage`)
 *  - `graph.meta.runtime` with the window and eval-coverage totals
 */
export interface OverlayOptions {
  /** Node kinds that must have eval coverage. Default: agent, command, skill. */
  coverageKinds?: NodeKind[];
}

export const DEFAULT_COVERAGE_KINDS: NodeKind[] = ["agent", "command", "skill"];

export const OVERLAY_RULES = ["no-eval-coverage", "eval-coverage-indirect", "eval-coverage-stub", "eval-failing", "declared-never-invoked", "runtime-undeclared-call", "runtime-unmatched-name"] as const;
export type OverlayRule = (typeof OVERLAY_RULES)[number];

/** Static edge kinds that represent an intended call; a declared call that never fires is worth a warning. */
const CALL_EDGE_KINDS: ReadonlySet<EdgeKind> = new Set<EdgeKind>(["delegates-to", "uses-skill", "runs-script"]);
/**
 * `declared-never-invoked` is about prompts that promise a call (S23): only agents, skills and commands can be "invoked" by
 * an eval. Script→script imports and instruction-file→script mentions are static structure — no eval exercises them, so
 * reporting them as "no data yet" was pure noise (36 of 44 infos on weles-js).
 */
const CALL_SOURCE_KINDS: ReadonlySet<NodeKind> = new Set<NodeKind>(["agent", "skill", "command"]);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Throws a readable error when `raw` is not an atlas-runtime.json (used by the CLI before `applyOverlay`). */
export function assertRuntimeOverlay(raw: unknown, label = "runtime overlay"): RuntimeOverlay {
  if (!isRecord(raw)) throw new Error(`${label}: expected an object`);
  if (raw.version !== 1) throw new Error(`${label}: unsupported version ${JSON.stringify(raw.version)} (expected 1)`);
  if (!isRecord(raw.nodes)) throw new Error(`${label}: "nodes" must be an object keyed by atlas node id`);
  if (raw.edges !== undefined && !isRecord(raw.edges)) throw new Error(`${label}: "edges" must be an object keyed by "<fromId>-><toId>"`);
  if (!isRecord(raw.window) || typeof raw.window.runs !== "number") throw new Error(`${label}: "window.runs" (number of runs) is required`);
  if (raw.unmatched !== undefined && !Array.isArray(raw.unmatched)) throw new Error(`${label}: "unmatched" must be an array`);
  return raw as unknown as RuntimeOverlay;
}

// ---------- normalisation of the producer's shapes ----------

/**
 * Accepts both the S5b contract (`{ runtime: {…}, evals: {…} }`) and the older PLAN §2.6 shape where the node entry
 * itself is the runtime record (`{ invocations, lastSeen, runIds }`).
 */
function normalizeNodeEntry(entry: unknown): RuntimeOverlayNode {
  if (!isRecord(entry)) return {};
  const out: RuntimeOverlayNode = {};
  if (isRecord(entry.runtime) && typeof entry.runtime.invocations === "number") out.runtime = pickRuntime(entry.runtime);
  else if (typeof entry.invocations === "number") out.runtime = pickRuntime(entry);
  if (isRecord(entry.evals) && Array.isArray(entry.evals.specs)) {
    const ev = entry.evals;
    const specs = ev.specs as unknown[];
    const evals: NodeEvalMeta = { specs: specs.filter((s): s is string => typeof s === "string") };
    if (typeof ev.cases === "number") evals.cases = ev.cases;
    if (Array.isArray(ev.indirectSpecs)) {
      const ind = ev.indirectSpecs.filter((x): x is string => typeof x === "string");
      if (ind.length) evals.indirectSpecs = ind;
    }
    // indirect = no spec of its own but another spec expects it; a producer that sets the flag without listing the
    // specs still gets the state (the message then cannot name them).
    if (ev.indirect === true || (evals.specs.length === 0 && evals.indirectSpecs !== undefined)) evals.indirect = true;
    // stub = every own spec is a smoke stub (producer decides: all test cases tagged `stub`); meaningless without own specs
    if (ev.stub === true && evals.specs.length > 0) evals.stub = true;
    if (isRecord(ev.lastRun) && typeof ev.lastRun.status === "string") {
      const lr = ev.lastRun;
      const status = lr.status === "pass" || lr.status === "fail" || lr.status === "error" ? lr.status : "error";
      evals.lastRun = {
        status,
        ...(typeof lr.runId === "string" ? { runId: lr.runId } : {}),
        ...(typeof lr.passRate === "number" ? { passRate: lr.passRate } : {}),
        ...(typeof lr.timestamp === "string" ? { timestamp: lr.timestamp } : {}),
      };
    }
    out.evals = evals;
  }
  return out;
}

function pickRuntime(r: Record<string, unknown>): NodeRuntimeMeta {
  const out: NodeRuntimeMeta = { invocations: typeof r.invocations === "number" ? r.invocations : 0 };
  if (typeof r.lastSeen === "string") out.lastSeen = r.lastSeen;
  if (Array.isArray(r.runIds)) out.runIds = r.runIds.filter((x): x is string => typeof x === "string");
  return out;
}

function normalizeEdgeEntry(entry: unknown): EdgeRuntimeMeta | undefined {
  if (!isRecord(entry) || typeof entry.invocations !== "number") return undefined;
  return { invocations: entry.invocations, ...(typeof entry.lastSeen === "string" ? { lastSeen: entry.lastSeen } : {}) };
}

function normalizeUnmatched(list: RuntimeOverlay["unmatched"]): RuntimeUnmatched[] {
  const out: RuntimeUnmatched[] = [];
  for (const u of list ?? []) {
    if (typeof u === "string") out.push({ name: u });
    else if (isRecord(u) && typeof u.name === "string") {
      out.push({ name: u.name, ...(typeof u.kind === "string" ? { kind: u.kind } : {}), ...(typeof u.invocations === "number" ? { invocations: u.invocations } : {}) });
    }
  }
  return out;
}

// ---------- id resolution ----------

interface NodeIndex {
  byId: Map<string, AtlasNode>;
  /** `agent:<meta.shortName>` → node, only when the short name is unique among agents (same alias as rule D2). */
  byAlias: Map<string, AtlasNode>;
}

function indexNodes(nodes: AtlasNode[]): NodeIndex {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const shortCounts = new Map<string, number>();
  for (const n of nodes) {
    const short = n.meta.shortName;
    if (typeof short === "string") shortCounts.set(`${n.kind}:${short}`, (shortCounts.get(`${n.kind}:${short}`) ?? 0) + 1);
  }
  const byAlias = new Map<string, AtlasNode>();
  for (const n of nodes) {
    const short = n.meta.shortName;
    if (typeof short === "string" && shortCounts.get(`${n.kind}:${short}`) === 1 && !byId.has(`${n.kind}:${short}`)) byAlias.set(`${n.kind}:${short}`, n);
  }
  return { byId, byAlias };
}

const resolve = (idx: NodeIndex, key: string): AtlasNode | undefined => idx.byId.get(key) ?? idx.byAlias.get(key);

/** `"<from>-><to>"` → [from, to]; ids never contain `->`, so the first occurrence splits. */
function splitEdgeKey(key: string): [string, string] | undefined {
  const i = key.indexOf("->");
  if (i <= 0 || i + 2 >= key.length) return undefined;
  return [key.slice(0, i).trim(), key.slice(i + 2).trim()];
}

/** The edge kind a runtime-only call would have had if it were declared. */
function inferEdgeKind(to: AtlasNode): EdgeKind {
  switch (to.kind) {
    case "agent":
      return "delegates-to";
    case "skill":
      return "uses-skill";
    case "command":
      return "invokes-command";
    case "script":
      return "runs-script";
    case "external":
      return to.meta.expectedKind === "agent" ? "delegates-to" : to.meta.expectedKind === "skill" ? "uses-skill" : "mentions";
    default:
      return "mentions";
  }
}

// ---------- stripping a previous overlay (idempotency) ----------

const overlayRuleSet: ReadonlySet<string> = new Set(OVERLAY_RULES);

function stripOverlay(graph: AtlasGraph): AtlasGraph {
  const nodes = graph.nodes.map((n) => {
    const { runtime: _r, evals: _e, ...meta } = n.meta;
    return { ...n, meta };
  });
  const edges = graph.edges
    .filter((e) => e.source !== "runtime")
    .map((e) => {
      if (!e.meta) return { ...e };
      const { runtime: _r, declaredNeverInvoked: _d, ...meta } = e.meta;
      const copy: AtlasEdge = { ...e };
      if (Object.keys(meta).length) copy.meta = meta;
      else delete copy.meta;
      return copy;
    });
  const issues = graph.issues.filter((i) => !overlayRuleSet.has(i.rule));
  const { runtime: _rt, ...meta } = graph.meta;
  return { ...graph, nodes, edges, issues, meta };
}

// ---------- helpers for messages ----------

const pct = (v: number): string => `${Math.round(v * 100)}%`;
const times = (n: number): string => `${n}×`;
const lastSeen = (s?: string): string => (s ? `, last ${s.slice(0, 10)}` : "");
const describe = (n: AtlasNode): string => `${n.kind} "${n.name}"`;
/** How another spec refers to a node of this kind (`expect_subagents` / `expect_skills` / `expect_commands`, `parent`). */
const indirectRole = (kind: NodeKind): string => (kind === "agent" ? "as a subagent or parent" : kind === "skill" ? "as an expected skill" : kind === "command" ? "as an expected command" : "indirectly");

/** Lays a runtime overlay over a static graph. Pure — returns a new graph, never touches `graph` or `runtime`. */
export function applyOverlay(graph: AtlasGraph, runtime: RuntimeOverlay, options: OverlayOptions = {}): AtlasGraph {
  const coverageKinds = options.coverageKinds?.length ? [...options.coverageKinds] : [...DEFAULT_COVERAGE_KINDS];
  const coverageKindSet = new Set<NodeKind>(coverageKinds);
  const g = stripOverlay(graph);
  const idx = indexNodes(g.nodes);
  const issues: LintIssue[] = [];
  const runs = runtime.window.runs;
  const windowLabel = `${runs} run${runs === 1 ? "" : "s"}${runtime.window.branch ? ` on ${runtime.window.branch}` : ""}`;
  const loc = (n: AtlasNode) => (n.path ? { path: n.path } : {});

  // 1. nodes: runtime + evals
  const unmatched: RuntimeUnmatched[] = normalizeUnmatched(runtime.unmatched);
  for (const [key, rawEntry] of Object.entries(runtime.nodes)) {
    const target = resolve(idx, key);
    const entry = normalizeNodeEntry(rawEntry);
    if (!target) {
      unmatched.push({ name: key, ...(entry.runtime ? { invocations: entry.runtime.invocations } : {}) });
      continue;
    }
    if (entry.runtime) target.meta = { ...target.meta, runtime: entry.runtime };
    if (entry.evals) target.meta = { ...target.meta, evals: entry.evals };
  }

  // 2. edges: attach runtime to declared edges, add runtime-only edges (hidden coupling)
  const edgesByPair = new Map<string, AtlasEdge[]>();
  for (const e of g.edges) {
    const k = `${e.from}->${e.to}`;
    (edgesByPair.get(k) ?? edgesByPair.set(k, []).get(k)!).push(e);
  }
  const newEdges: AtlasEdge[] = [];
  for (const [key, rawEntry] of Object.entries(runtime.edges ?? {})) {
    const rt = normalizeEdgeEntry(rawEntry);
    const pair = splitEdgeKey(key);
    if (!rt || !pair) {
      issues.push({ rule: "runtime-unmatched-name", severity: "warning", message: `runtime edge "${key}" is malformed (expected "<fromId>-><toId>" with invocations) — agent-eval export is out of contract, this call is invisible on the map` });
      continue;
    }
    const from = resolve(idx, pair[0]);
    const to = resolve(idx, pair[1]);
    if (!from || !to) {
      const missing = [!from ? pair[0] : undefined, !to ? pair[1] : undefined].filter((x): x is string => x !== undefined);
      for (const m of missing) if (!unmatched.some((u) => u.name === m)) unmatched.push({ name: m, invocations: rt.invocations });
      continue;
    }
    const declared = edgesByPair.get(`${from.id}->${to.id}`);
    if (declared?.length) {
      for (const e of declared) e.meta = { ...(e.meta ?? {}), runtime: rt };
      continue;
    }
    const kind = inferEdgeKind(to);
    const edge: AtlasEdge = {
      from: from.id,
      to: to.id,
      kind,
      source: "runtime",
      confidence: 1,
      evidence: `agent-eval: ${rt.invocations} run${rt.invocations === 1 ? "" : "s"}${lastSeen(rt.lastSeen)}`,
      meta: { runtime: rt },
    };
    newEdges.push(edge);
    edgesByPair.set(`${from.id}->${to.id}`, [edge]);
    issues.push({
      rule: "runtime-undeclared-call",
      severity: "warning",
      message: `hidden coupling: ${describe(from)} calls ${describe(to)} in ${rt.invocations} of ${windowLabel}${lastSeen(rt.lastSeen)}, but neither its prompt nor permission.task declares it — the map lied until now; declare the ${kind} or stop the call`,
      nodeId: from.id,
      ...loc(from),
    });
  }
  g.edges = [...g.edges, ...newEdges];

  // 3. declared call edges that never fired
  for (const e of g.edges) {
    if (e.source === "runtime" || !CALL_EDGE_KINDS.has(e.kind) || e.meta?.runtime) continue;
    const from = idx.byId.get(e.from);
    const to = idx.byId.get(e.to);
    if (!from || !to || !CALL_SOURCE_KINDS.has(from.kind)) continue;
    const fromRt = from.meta.runtime as NodeRuntimeMeta | undefined;
    const fromInvoked = runs >= 1 && fromRt !== undefined && fromRt.invocations > 0;
    // S22: a stub run ("reply in one sentence, do not delegate") says nothing about the flow — the edge stays
    // unverified (info), it is not a dead declaration (warning).
    const stubOnly = fromInvoked && nodeIsStub(from);
    e.meta = { ...(e.meta ?? {}), declaredNeverInvoked: fromInvoked && !stubOnly };
    if (stubOnly) {
      issues.push({
        rule: "declared-never-invoked",
        severity: "info",
        message: `${describe(from)} declares ${e.kind} ${describe(to)} but only its smoke stub ran in ${windowLabel} (${times(fromRt!.invocations)}) — a stub does not exercise the flow, so this is not a verdict; replace the stub with a real scenario to verify the ${e.kind}`,
        nodeId: from.id,
        ...loc(from),
      });
    } else if (fromInvoked) {
      issues.push({
        rule: "declared-never-invoked",
        severity: "warning",
        message: `${describe(from)} declares ${e.kind} ${describe(to)} but in ${windowLabel} (${from.name} ran ${times(fromRt.invocations)}) the call never happened — dead declaration, or the prompt never leads there; check the flow or remove the declaration`,
        nodeId: from.id,
        ...loc(from),
      });
    } else {
      issues.push({
        rule: "declared-never-invoked",
        severity: "info",
        message: `${describe(from)} declares ${e.kind} ${describe(to)} but ${runs === 0 ? "the runtime window has no runs" : `${from.name} was never invoked in ${windowLabel}`} — no data yet, not a verdict; run an eval that exercises ${from.name}`,
        nodeId: from.id,
        ...loc(from),
      });
    }
  }

  // 4. eval coverage per node: covered (real own spec) / stub (only smoke stubs) / indirect (expected by another spec
  //    only) / uncovered
  const byKind: Record<string, CoverageCounts> = {};
  let covered = 0;
  let stub = 0;
  let indirect = 0;
  let total = 0;
  for (const n of g.nodes) {
    const evals = n.meta.evals as NodeEvalMeta | undefined;
    const hasSpecs = evals !== undefined && evals.specs.length > 0;
    const isStub = hasSpecs && evals.stub === true;
    const isIndirect = !hasSpecs && evals?.indirect === true;
    const rt = n.meta.runtime as NodeRuntimeMeta | undefined;
    const usage = rt && rt.invocations > 0 ? ` although it ran ${times(rt.invocations)} in ${windowLabel}` : "";
    if (coverageKindSet.has(n.kind)) {
      total++;
      const bucket = (byKind[n.kind] ??= { total: 0, covered: 0, stub: 0, indirect: 0 });
      bucket.total++;
      if (isStub) {
        stub++;
        bucket.stub++;
        issues.push({
          rule: "eval-coverage-stub",
          severity: "info",
          message: `${describe(n)} has only a smoke stub (${evals.specs.join(", ")})${usage} — the stub proves the ${n.kind} can be invoked, not that it behaves; replace the stub prompt with a real scenario (it does not count as covered)`,
          nodeId: n.id,
          ...loc(n),
        });
      } else if (hasSpecs) {
        covered++;
        bucket.covered++;
      } else if (isIndirect) {
        indirect++;
        bucket.indirect++;
        const via = evals.indirectSpecs?.length ? evals.indirectSpecs.join(", ") : "another spec";
        issues.push({
          rule: "eval-coverage-indirect",
          severity: "warning",
          message: `${describe(n)} is expected by ${via} (${indirectRole(n.kind)}) but has no spec of its own${usage} — its behaviour is tested only through the orchestrator's expectations, a prompt change here is verified indirectly at best; add evals/<name>.eval.yaml with \`${n.kind}: ${n.name}\``,
          nodeId: n.id,
          ...loc(n),
        });
      } else {
        issues.push({
          rule: "no-eval-coverage",
          severity: "warning",
          message: `${describe(n)} has no eval spec${usage} — nothing verifies its behaviour, a prompt change can break it silently; add evals/<name>.eval.yaml or target it from an existing spec`,
          nodeId: n.id,
          ...loc(n),
        });
      }
    }
    if ((hasSpecs || isIndirect) && evals.lastRun) {
      const lr = evals.lastRun;
      const failing = lr.status !== "pass" || (lr.passRate !== undefined && lr.passRate < 1);
      if (failing) {
        const rate = lr.passRate !== undefined ? `, pass rate ${pct(lr.passRate)}` : "";
        const when = lr.timestamp ? ` on ${lr.timestamp.slice(0, 10)}` : "";
        const run = `status ${lr.status}${rate}${lr.runId ? `, run ${lr.runId}` : ""}${when}`;
        issues.push({
          rule: "eval-failing",
          severity: "error",
          message: hasSpecs
            ? `${describe(n)} fails its eval (${evals.specs.join(", ")}: ${run}) — the ${n.kind} does not do what its spec expects; fix the prompt or the spec before shipping`
            : `${describe(n)} is part of a failing eval (${(evals.indirectSpecs ?? []).join(", ") || "indirect spec"}: ${run}) and has no spec of its own — the orchestrator's expectations on it are not met, or the orchestrator itself is broken; add a spec for the ${n.kind} to tell them apart`,
          nodeId: n.id,
          ...loc(n),
        });
      }
    }
  }

  // 5. names agent-eval could not map
  for (const u of unmatched) {
    const what = u.kind ? `${u.kind} "${u.name}"` : `"${u.name}"`;
    const inv = u.invocations !== undefined ? ` (${times(u.invocations)})` : "";
    issues.push({
      rule: "runtime-unmatched-name",
      severity: "warning",
      message: `agent-eval saw ${what}${inv} in runs but no atlas node matches — a renamed or removed ${u.kind ?? "element"}, a typo in a spec, or an alias the atlas cannot resolve; its runtime data is missing from the map`,
    });
  }

  const meta: RuntimeProjectMeta = {
    source: runtime.source,
    ...(runtime.generatedAt ? { generatedAt: runtime.generatedAt } : {}),
    window: { ...runtime.window },
    coverage: { total, covered, stub, indirect, kinds: coverageKinds, byKind },
    unmatched,
  };
  return { ...g, issues: [...g.issues, ...issues], meta: { ...g.meta, runtime: meta } };
}

/** true when the graph went through `applyOverlay` (renderers switch on eval/runtime styling only then). */
export const hasOverlay = (graph: AtlasGraph): boolean => graph.meta.runtime !== undefined;

/**
 * Eval status of a node for renderers and reports (S10/S22 — one semantics for atlas and the dashboard):
 *  - `covered`   ≥ 1 real spec of its own and the last run passed (or never ran)
 *  - `failing`   last run not fully green — own spec (real or stub) or indirect spec alike
 *  - `stub`      only smoke stubs of its own (`meta.evals.stub`) — visible, separate state, never "covered" (S22)
 *  - `indirect`  no spec of its own, but another spec expects it (`meta.evals.indirect`) — visible, separate state
 *  - `uncovered` neither own nor indirect spec (only for kinds that must have coverage)
 *  - `none`      kind outside `coverage.kinds`, or graph without overlay
 */
export type NodeEvalStatus = "covered" | "failing" | "stub" | "indirect" | "uncovered" | "none";

const lastRunFailing = (evals: NodeEvalMeta): boolean => {
  const lr = evals.lastRun;
  return lr !== undefined && (lr.status !== "pass" || (lr.passRate !== undefined && lr.passRate < 1));
};

/** true when the node has at least one eval spec of its own. */
export const nodeHasOwnSpec = (node: AtlasNode): boolean => {
  const evals = node.meta.evals as NodeEvalMeta | undefined;
  return evals !== undefined && evals.specs.length > 0;
};

/** true when every spec of its own is a smoke stub (`stub`, S22). */
export const nodeIsStub = (node: AtlasNode): boolean => {
  const evals = node.meta.evals as NodeEvalMeta | undefined;
  return evals !== undefined && evals.specs.length > 0 && evals.stub === true;
};

/** true when the node has no spec of its own but another spec expects it (`indirect`). */
export const nodeIsIndirect = (node: AtlasNode): boolean => {
  const evals = node.meta.evals as NodeEvalMeta | undefined;
  return evals !== undefined && evals.specs.length === 0 && evals.indirect === true;
};

/** Specs that exercise the node indirectly (empty array when none). */
export const nodeIndirectSpecs = (node: AtlasNode): string[] => {
  const evals = node.meta.evals as NodeEvalMeta | undefined;
  return evals?.indirectSpecs ?? [];
};

export function nodeEvalStatus(graph: AtlasGraph, node: AtlasNode): NodeEvalStatus {
  const evals = node.meta.evals as NodeEvalMeta | undefined;
  if (evals && evals.specs.length) return lastRunFailing(evals) ? "failing" : evals.stub === true ? "stub" : "covered";
  if (evals && evals.indirect === true) return lastRunFailing(evals) ? "failing" : "indirect";
  const kinds = graph.meta.runtime?.coverage.kinds ?? [];
  return graph.meta.runtime && kinds.includes(node.kind) ? "uncovered" : "none";
}

export const nodeInvocations = (node: AtlasNode): number => {
  const rt = node.meta.runtime as NodeRuntimeMeta | undefined;
  return rt?.invocations ?? 0;
};
