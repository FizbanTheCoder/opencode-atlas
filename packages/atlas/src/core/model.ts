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

export type EdgeSource = "static" | "llm";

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
