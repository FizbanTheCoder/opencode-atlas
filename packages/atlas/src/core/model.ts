/**
 * Graph model — the single source of truth for every renderer.
 * Kinds follow PLAN-opencode-atlas.md §2 with two additions justified in docs/conventions.md §8:
 *  - "file": any project file referenced from a prompt that is not a state file (reference docs, allowed write targets)
 *  - "instruction-file": files listed in opencode.json `instructions` (plus AGENTS.md) — they carry references too
 */
export type NodeKind =
  | "agent"
  | "skill"
  | "command"
  | "script"
  | "plugin"
  | "state-file"
  | "file"
  | "mcp-server"
  | "instruction-file"
  | "external";

export interface AtlasNode {
  id: string;
  kind: NodeKind;
  name: string;
  /** Path relative to projectRoot, posix separators. Absent for inline (JSON-only) and external nodes. */
  path?: string;
  summary?: string;
  /**
   * Free-form per-kind metadata. Documented keys (all optional):
   *  - `groupSource: GroupSource` — where `group` came from (set by groups.ts on every grouped node)
   *  - `suggestedGroup: string`, `suggestedGroupConfidence?: number` — structural (Louvain, S9) proposal; never
   *    overrides `group`, lint `group-mismatch` compares the two
   *  - `llmGroup: string`, `llmGroupConfidence?: number` — LLM (S3) proposal when the node already has a group;
   *    same contract as `suggestedGroup`
   *  - `unresolvedPaths: string[]` — path-like tokens that resolved to nothing (kept for renderers)
   *  - `unresolvedPathRefs: UnresolvedPathRef[]` — the same with the referencing line; lint `referenced-path-missing`
   */
  meta: Record<string, unknown>;
  group?: string;
}

/** Origin of `AtlasNode.group` (docs/conventions.md §5): config list, agent sub-directory, dash prefix, "for @parent" hint, majority of delegation targets. */
export type GroupSource = "config" | "folder" | "prefix" | "parent" | "delegation";

export interface UnresolvedPathRef {
  path: string;
  line: number;
}

export type EdgeKind =
  | "uses-skill"
  | "delegates-to"
  | "runs-script"
  | "reads"
  | "writes"
  | "invokes-command"
  | "mentions";

/** "runtime" = edge seen only in agent-eval runs (added by `applyOverlay`), never declared in a prompt / permission.task. */
export type EdgeSource = "static" | "llm" | "runtime";

export interface AtlasEdge {
  from: string;
  to: string;
  kind: EdgeKind;
  source: EdgeSource;
  /** static = 1.0 */
  confidence: number;
  /** "<path>:<line>: <matched line>" for static edges; a quote for llm edges. */
  evidence?: string;
  /** Detection rule id (D1..D17) of the first hit for static edges. */
  rule?: string;
  /** Every rule that produced this edge (an edge found by both permission.task and an @mention lists D1 and D2). */
  rules?: string[];
  /**
   * Optional edge metadata. Documented keys:
   *  - `direction: "unknown"` — a D2 `@mention` inside an agent prompt whose agent declares no `permission.task`
   *    (decision D-2): the edge is `mentions`, not `delegates-to`, because the prose may describe a caller, not a callee.
   *  - `runtime: EdgeRuntimeMeta` and `declaredNeverInvoked: true` written by `applyOverlay` (S5b).
   */
  meta?: Record<string, unknown>;
}

export type IssueSeverity = "error" | "warning" | "info";

export interface LintIssue {
  rule: string;
  severity: IssueSeverity;
  message: string;
  nodeId?: string;
  path?: string;
  line?: number;
}

export interface ProjectMeta {
  configPath?: string;
  /** npm packages / git urls from opencode.json `plugin` — not nodes (decision 6: external tools live in meta). */
  externalPlugins: string[];
  /** Tools invoked from prompts that are not scripts in the repo (mvn, gauge, git, tsc …). */
  externalTools: string[];
  defaultAgent?: string;
  subagentDepth?: number;
  instructions: string[];
  /** Present only after `applyOverlay` (S5b): where the runtime data came from and the eval-coverage totals. */
  runtime?: RuntimeProjectMeta;
}

export interface AtlasGraph {
  version: 1;
  projectRoot: string;
  generatedAt: string;
  nodes: AtlasNode[];
  edges: AtlasEdge[];
  issues: LintIssue[];
  meta: ProjectMeta;
}

export const nodeId = (kind: NodeKind, name: string): string => `${kind}:${name}`;

export const externalId = (expectedKind: NodeKind, name: string): string => `external:${expectedKind}:${name}`;

// ---------------------------------------------------------------------------------------------------------------------
// Runtime overlay (S5b, plan phase 5). Produced by agent-eval (`agent-eval export-atlas`), consumed by `applyOverlay`.
// Everything below is additive: a graph without an overlay never carries these fields.
// ---------------------------------------------------------------------------------------------------------------------

/** How often a node was invoked in the runtime window. Stored as `node.meta.runtime`. */
export interface NodeRuntimeMeta {
  invocations: number;
  /** ISO timestamp of the most recent run that invoked the node. */
  lastSeen?: string;
  runIds?: string[];
}

/** How often a caller→callee pair was observed in the runtime window. Stored as `edge.meta.runtime`. */
export interface EdgeRuntimeMeta {
  invocations: number;
  lastSeen?: string;
}

export type EvalRunStatus = "pass" | "fail" | "error";

export interface EvalLastRun {
  runId?: string;
  status: EvalRunStatus;
  /** passed test cases / total test cases, 0..1 */
  passRate?: number;
  timestamp?: string;
}

/** Eval specs that target a node. Stored as `node.meta.evals`. A node without this field has no eval coverage. */
export interface NodeEvalMeta {
  /** Spec files relative to the project root, e.g. `evals/test-wizard.eval.yaml`. */
  specs: string[];
  /** Total test cases across the specs. */
  cases?: number;
  lastRun?: EvalLastRun;
  /**
   * true when the node has no spec of its own and is only reached through another spec (`expect_subagents` /
   * `expect_skills` / `expect_commands`, `parent`, a command's agent). Renderers and reports show this as the separate
   * state `indirect` (S10) — never as "covered", never as "uncovered".
   */
  indirect?: boolean;
  /** Specs that exercise the node indirectly (see `indirect`). Also present on covered nodes that other specs expect. */
  indirectSpecs?: string[];
  /**
   * true when every spec of its own is a smoke stub (all test cases tagged `stub`, e.g. `agent-eval init --from-opencode`
   * or the dashboard's "Generate eval stub"). Shown as the separate state `stub` (S22): a stub proves the element can be
   * invoked, not that it behaves — it never counts as "covered" and never inflates the percentage.
   */
  stub?: boolean;
}

export interface RuntimeWindow {
  from?: string;
  to?: string;
  /** Number of runs in the window. 0 means "no runtime data" — never-invoked checks then degrade to info. */
  runs: number;
  branch?: string;
}

export interface RuntimeOverlayNode {
  runtime?: NodeRuntimeMeta;
  evals?: NodeEvalMeta;
}

/** A name agent-eval saw in runs but could not map onto an atlas node id. */
export interface RuntimeUnmatched {
  name: string;
  kind?: string;
  invocations?: number;
}

/**
 * `atlas-runtime.json` — the contract between agent-eval (producer) and atlas (consumer), see docs/tasks/overlay-coverage.md.
 * Keys of `nodes` are atlas node ids (`agent:test-wizard`); keys of `edges` are `<fromId>-><toId>`.
 */
export interface RuntimeOverlay {
  version: 1;
  source: string;
  projectRoot?: string;
  generatedAt?: string;
  window: RuntimeWindow;
  nodes: Record<string, RuntimeOverlayNode>;
  edges?: Record<string, EdgeRuntimeMeta>;
  unmatched?: (RuntimeUnmatched | string)[];
}

export interface CoverageCounts {
  /** Nodes of the coverage kinds. */
  total: number;
  /** Nodes with at least one real eval spec of their own (`indirect` and `stub` ones are NOT counted here). */
  covered: number;
  /** Nodes whose only own specs are smoke stubs (`meta.evals.stub`, S22). */
  stub: number;
  /** Nodes without a spec of their own that another spec expects (`meta.evals.indirect`). `total - covered - stub - indirect` = uncovered. */
  indirect: number;
}

/** `graph.meta.runtime` after `applyOverlay`. */
export interface RuntimeProjectMeta {
  source: string;
  generatedAt?: string;
  window: RuntimeWindow;
  coverage: CoverageCounts & {
    /** Kinds that count towards coverage (default agent, command, skill). */
    kinds: NodeKind[];
    byKind: Record<string, CoverageCounts>;
  };
  /** Names from runs that matched no node (also reported as `runtime-unmatched-name` issues). */
  unmatched: RuntimeUnmatched[];
}

/** One row of the coverage report (a group, a kind, or the whole project). */
export interface CoverageRow {
  key: string;
  total: number;
  /** Nodes with a real spec of their own (includes failing ones; stubs excluded). */
  covered: number;
  /** Nodes whose only own specs are smoke stubs — a separate, visible state, not "covered" (S22). */
  stub: number;
  /** Nodes reached only through another spec's expectations — a separate, visible state, not "covered" (S10). */
  indirect: number;
  /** Nodes with neither an own nor an indirect spec. */
  uncovered: number;
  /** covered / total in percent (real own specs only — stub and indirect do not count), 0 when total is 0. */
  percent: number;
  /** Nodes whose last eval run did not fully pass. */
  failing: number;
  /** Declared edges from nodes in this bucket that never fired in the runtime window (`declared-never-invoked` warnings). */
  neverInvoked: number;
}

export interface CoverageUncoveredNode {
  id: string;
  kind: NodeKind;
  name: string;
  path?: string;
  group?: string;
  /** Invocations in the window — an uncovered node that runs often is the most urgent gap. */
  invocations?: number;
}

/** A node whose only own specs are smoke stubs (every test case tagged `stub`). */
export interface CoverageStubNode extends CoverageUncoveredNode {
  /** The stub spec files. */
  specs: string[];
}

/** A node without a spec of its own that other specs expect (`expect_*` / `parent`). */
export interface CoverageIndirectNode extends CoverageUncoveredNode {
  /** Specs that exercise the node indirectly. */
  indirectSpecs: string[];
}

export interface CoverageFailingNode extends CoverageUncoveredNode {
  /** Own specs; empty when the node is failing through an indirect spec only. */
  specs: string[];
  /** Set when the failing run belongs to a spec that reaches the node indirectly. */
  indirectSpecs?: string[];
  lastRun?: EvalLastRun;
}

export interface CoverageEdgeFinding {
  from: string;
  to: string;
  kind: EdgeKind;
  message: string;
}

/** Output of `coverageReport(graph)`; rendered by `formatCoverage` as table / markdown / json. */
export interface CoverageReport {
  projectRoot: string;
  generatedAt: string;
  /** false when the graph carries no overlay — every coverage number is then 0 and the report says so loudly. */
  hasOverlay: boolean;
  source?: string;
  window?: RuntimeWindow;
  kinds: NodeKind[];
  totals: CoverageRow;
  byGroup: CoverageRow[];
  byKind: CoverageRow[];
  uncovered: CoverageUncoveredNode[];
  /** Nodes tested only through another spec — most-invoked first (S10). */
  indirect: CoverageIndirectNode[];
  /** Nodes whose only own specs are smoke stubs — most-invoked first (S22). */
  stub: CoverageStubNode[];
  failing: CoverageFailingNode[];
  neverInvoked: CoverageEdgeFinding[];
  undeclaredCalls: CoverageEdgeFinding[];
  unmatched: RuntimeUnmatched[];
}
