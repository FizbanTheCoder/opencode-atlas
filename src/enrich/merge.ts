import type { AtlasEdge, AtlasGraph, AtlasNode, EdgeKind, LintIssue, NodeKind, ProjectMeta } from "../core/model.js";
import type { EnrichFinding, EnrichResult } from "./llm.js";

export interface EnrichOutcome {
  nodeId: string;
  result: EnrichResult;
}

export interface MergeOptions {
  /**
   * File contents by nodeId. When present, a finding whose `evidence` is not a substring of the file (after whitespace
   * normalisation) is rejected like a missing quote — the quote is the whole point of an LLM edge.
   */
  contents?: ReadonlyMap<string, string>;
  /** Upper bound for LLM confidence (static edges own 1.0). */
  maxConfidence?: number;
}

export interface MergeStats {
  /** New edges with source "llm". */
  llmEdges: number;
  /** Findings that matched an existing static edge (rule "LLM" appended, nothing else changed). */
  confirmed: number;
  /** Findings dropped: no evidence / quote not in file / self-reference. */
  rejected: number;
  /** Findings whose target does not exist in the graph (issue `llm-unresolved-reference`). */
  unresolved: number;
}

/** Extra project-level meta written by the merge (additive to ProjectMeta; the model stays frozen for S3). */
export interface LlmProjectMeta {
  llmEdges: number;
  llmRejected: number;
  llmUnresolved: number;
  llmConfirmed: number;
  llmEnrichedNodes: number;
}

export const MAX_LLM_CONFIDENCE = 0.95;

const normWs = (s: string) => s.replace(/\s+/g, " ").trim();
const stripQuote = (s: string) => normWs(s).replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, "").replace(/(\.\.\.|…)$/g, "").trim();

// ---------- target resolution (mirrors the static registry: canonical name, short alias, skill dir, path) ----------

interface Index {
  byId: Map<string, AtlasNode>;
  agents: Map<string, AtlasNode>;
  agentAliases: Map<string, AtlasNode>;
  skills: Map<string, AtlasNode>;
  skillDirs: Map<string, AtlasNode>;
  commands: Map<string, AtlasNode>;
  byPath: Map<string, AtlasNode>;
  byBasename: Map<string, AtlasNode[]>;
}

function buildIndex(nodes: AtlasNode[]): Index {
  const idx: Index = { byId: new Map(), agents: new Map(), agentAliases: new Map(), skills: new Map(), skillDirs: new Map(), commands: new Map(), byPath: new Map(), byBasename: new Map() };
  const shortCounts = new Map<string, number>();
  for (const n of nodes) {
    idx.byId.set(n.id, n);
    if (n.kind === "agent") {
      idx.agents.set(n.name, n);
      const short = typeof n.meta.shortName === "string" ? n.meta.shortName : undefined;
      if (short) shortCounts.set(short, (shortCounts.get(short) ?? 0) + 1);
    } else if (n.kind === "skill") {
      idx.skills.set(n.name, n);
      if (typeof n.meta.dirName === "string") idx.skillDirs.set(n.meta.dirName, n);
    } else if (n.kind === "command") {
      idx.commands.set(n.name, n);
    }
    if (n.path) {
      idx.byPath.set(n.path, n);
      const base = n.path.split("/").pop()!;
      idx.byBasename.set(base, [...(idx.byBasename.get(base) ?? []), n]);
    }
  }
  for (const n of idx.agents.values()) {
    const short = typeof n.meta.shortName === "string" ? n.meta.shortName : undefined;
    if (short && shortCounts.get(short) === 1 && !idx.agents.has(short)) idx.agentAliases.set(short, n);
  }
  return idx;
}

const cleanPath = (s: string) => s.replace(/^\.\//, "").replace(/\\/g, "/").replace(/^\/+/, "");

function resolveTarget(idx: Index, rawTarget: string, kind: EdgeKind): AtlasNode | undefined {
  const t = stripQuote(rawTarget);
  if (!t) return undefined;
  if (idx.byId.has(t)) return idx.byId.get(t);
  const name = t.replace(/^@/, "");
  const cmd = name.replace(/^\//, "");
  const p = cleanPath(name);
  const agent = () => idx.agents.get(name) ?? idx.agentAliases.get(name);
  const skill = () => idx.skills.get(name) ?? idx.skillDirs.get(name);
  const command = () => idx.commands.get(cmd);
  const file = () => {
    const direct = idx.byPath.get(p) ?? idx.byPath.get(`.opencode/${p}`);
    if (direct) return direct;
    const cands = idx.byBasename.get(p.split("/").pop()!) ?? [];
    return cands.length === 1 ? cands[0] : undefined;
  };
  const order: (() => AtlasNode | undefined)[] =
    kind === "delegates-to" ? [agent, command, skill, file]
    : kind === "uses-skill" ? [skill, agent, command, file]
    : kind === "invokes-command" ? [command, agent, skill, file]
    : [file, agent, skill, command];
  for (const f of order) {
    const n = f();
    if (n) return n;
  }
  return undefined;
}

// ---------- merge ----------

/**
 * Applies LLM results to a static graph (PLAN-parallel §2.5 + docs/tasks/enrich.md §4). Pure: returns a new graph.
 * - existing static edge from|to|kind → `rules` gains "LLM", nothing else changes;
 * - new edge → source "llm", confidence ≤ 0.95, evidence = the quote;
 * - no/unverifiable evidence → rejected (meta.llmRejected); unknown target → issue `llm-unresolved-reference`;
 * - summary/group only fill gaps (frontmatter wins); checkpoints/risks land in node.meta.
 */
export function mergeEnrichment(graph: AtlasGraph, results: readonly EnrichOutcome[], options: MergeOptions = {}): AtlasGraph & { meta: ProjectMeta & LlmProjectMeta; llmStats: MergeStats } {
  const maxConf = options.maxConfidence ?? MAX_LLM_CONFIDENCE;
  const nodes = graph.nodes.map((n) => ({ ...n, meta: { ...n.meta } }));
  const edges = graph.edges.map((e) => ({ ...e, ...(e.rules ? { rules: [...e.rules] } : {}) }));
  const issues: LintIssue[] = [...graph.issues];
  const idx = buildIndex(nodes);
  const edgeByKey = new Map<string, AtlasEdge>(edges.map((e) => [`${e.from}|${e.to}|${e.kind}`, e]));
  const stats: MergeStats = { llmEdges: 0, confirmed: 0, rejected: 0, unresolved: 0 };
  let enrichedNodes = 0;

  for (const { nodeId, result } of results) {
    const node = idx.byId.get(nodeId);
    if (!node) continue;
    enrichedNodes++;
    const content = options.contents?.get(nodeId);
    const nodeStats = { edges: 0, confirmed: 0, rejected: 0, unresolved: 0 };

    for (const f of result.findings) {
      const verdict = checkEvidence(f, content);
      if (verdict !== "ok") {
        stats.rejected++;
        nodeStats.rejected++;
        continue;
      }
      const target = resolveTarget(idx, f.target, f.kind);
      if (!target) {
        stats.unresolved++;
        nodeStats.unresolved++;
        issues.push({
          rule: "llm-unresolved-reference",
          severity: "warning",
          message: `LLM reports ${f.kind} → "${f.target}" (confidence ${f.confidence.toFixed(2)}) but no such agent/skill/command/file exists: "${f.evidence}"`,
          nodeId,
          ...(node.path ? { path: node.path } : {}),
        });
        continue;
      }
      if (target.id === nodeId) {
        stats.rejected++;
        nodeStats.rejected++;
        continue;
      }
      const key = `${nodeId}|${target.id}|${f.kind}`;
      const existing = edgeByKey.get(key);
      if (existing) {
        if (existing.source === "static") {
          const rules = existing.rules ?? (existing.rule ? [existing.rule] : []);
          if (!rules.includes("LLM")) existing.rules = [...rules, "LLM"];
          stats.confirmed++;
          nodeStats.confirmed++;
        } else if (f.confidence > existing.confidence) {
          existing.confidence = Math.min(maxConf, f.confidence);
          existing.evidence = f.evidence;
        }
        continue;
      }
      const edge: AtlasEdge = { from: nodeId, to: target.id, kind: f.kind, source: "llm", confidence: Math.min(maxConf, f.confidence), evidence: f.evidence, rule: "LLM", rules: ["LLM"] };
      edges.push(edge);
      edgeByKey.set(key, edge);
      stats.llmEdges++;
      nodeStats.edges++;
    }

    if (result.summary) {
      if (node.summary) node.meta.llmSummary = result.summary;
      else {
        node.summary = result.summary;
        node.meta.summarySource = "llm";
      }
    }
    if (result.group) {
      if (node.group === undefined) {
        node.group = result.group;
        node.meta.groupSource = "llm";
        node.meta.groupConfidence = result.groupConfidence ?? 0.5;
      } else if (result.group !== node.group) {
        node.meta.llmGroupSuggestion = result.group;
        node.meta.llmGroupConfidence = result.groupConfidence ?? 0.5;
      }
    }
    if (result.checkpoints.length) node.meta.checkpoints = [...result.checkpoints];
    if (result.risks.length) node.meta.risks = [...result.risks];
    node.meta.llm = nodeStats;
  }

  const llmMeta: LlmProjectMeta = { llmEdges: stats.llmEdges, llmRejected: stats.rejected, llmUnresolved: stats.unresolved, llmConfirmed: stats.confirmed, llmEnrichedNodes: enrichedNodes };
  const meta = Object.assign({}, graph.meta, llmMeta) as ProjectMeta & LlmProjectMeta;
  return { ...graph, nodes, edges, issues, meta, llmStats: stats };
}

function checkEvidence(f: EnrichFinding, content: string | undefined): "ok" | "missing" | "not-in-file" {
  const quote = stripQuote(f.evidence);
  if (!quote) return "missing";
  if (content === undefined) return "ok";
  const hay = normWs(content).toLowerCase();
  return hay.includes(quote.toLowerCase()) ? "ok" : "not-in-file";
}

/** Node kinds that have a prompt worth reading. Exported for the CLI default of `--kinds`. */
export const DEFAULT_ENRICH_KINDS: readonly NodeKind[] = ["agent", "skill", "command"];
