import type { AtlasEdge, AtlasGraph, AtlasNode, LintIssue } from "./model.js";

/**
 * Structural diff of two graph snapshots (PLAN-parallel §2.4).
 * Identity: node = `id`, edge = `from|to|kind`, issue = `rule|nodeId|path`.
 * Every list is sorted by identity so the output is deterministic regardless of input order.
 */
export interface GraphDiff {
  addedNodes: AtlasNode[];
  removedNodes: AtlasNode[];
  changedNodes: { before: AtlasNode; after: AtlasNode; fields: string[] }[];
  addedEdges: AtlasEdge[];
  removedEdges: AtlasEdge[];
  addedIssues: LintIssue[];
  resolvedIssues: LintIssue[];
}

export const edgeKey = (e: AtlasEdge): string => `${e.from}|${e.to}|${e.kind}`;
export const issueKey = (i: LintIssue): string => `${i.rule}|${i.nodeId ?? ""}|${i.path ?? ""}`;

/** Scalar node fields compared by `changedNodes` (`id` is the identity; `meta` is compared per key below). */
const SCALAR_NODE_FIELDS = ["kind", "name", "path", "summary", "group"] as const;

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "undefined";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

/**
 * Returns the changed fields of a node. Scalars are compared directly; `meta` is compared shallowly by key,
 * each value by stable JSON, so the result lists `meta.<key>` rather than an opaque `meta`.
 */
export function changedFields(before: AtlasNode, after: AtlasNode): string[] {
  const fields: string[] = [];
  for (const f of SCALAR_NODE_FIELDS) if (before[f] !== after[f]) fields.push(f);
  const metaKeys = new Set([...Object.keys(before.meta ?? {}), ...Object.keys(after.meta ?? {})]);
  for (const k of [...metaKeys].sort()) {
    if (stableStringify(before.meta?.[k]) !== stableStringify(after.meta?.[k])) fields.push(`meta.${k}`);
  }
  return fields;
}

function byKey<T>(items: T[], key: (t: T) => string): Map<string, T> {
  const m = new Map<string, T>();
  for (const it of items) if (!m.has(key(it))) m.set(key(it), it);
  return m;
}

function sortedByKey<T>(items: T[], key: (t: T) => string): T[] {
  return [...items].sort((x, y) => (key(x) < key(y) ? -1 : key(x) > key(y) ? 1 : 0));
}

export function diffGraphs(a: AtlasGraph, b: AtlasGraph): GraphDiff {
  const nodesA = byKey(a.nodes, (n) => n.id);
  const nodesB = byKey(b.nodes, (n) => n.id);
  const edgesA = byKey(a.edges, edgeKey);
  const edgesB = byKey(b.edges, edgeKey);
  const issuesA = byKey(a.issues, issueKey);
  const issuesB = byKey(b.issues, issueKey);

  const addedNodes: AtlasNode[] = [];
  const removedNodes: AtlasNode[] = [];
  const changedNodes: GraphDiff["changedNodes"] = [];
  for (const [id, after] of nodesB) {
    const before = nodesA.get(id);
    if (!before) {
      addedNodes.push(after);
      continue;
    }
    const fields = changedFields(before, after);
    if (fields.length > 0) changedNodes.push({ before, after, fields });
  }
  for (const [id, before] of nodesA) if (!nodesB.has(id)) removedNodes.push(before);

  const nodeKey = (n: AtlasNode) => n.id;
  return {
    addedNodes: sortedByKey(addedNodes, nodeKey),
    removedNodes: sortedByKey(removedNodes, nodeKey),
    changedNodes: sortedByKey(changedNodes, (c) => c.after.id),
    addedEdges: sortedByKey([...edgesB.values()].filter((e) => !edgesA.has(edgeKey(e))), edgeKey),
    removedEdges: sortedByKey([...edgesA.values()].filter((e) => !edgesB.has(edgeKey(e))), edgeKey),
    addedIssues: sortedByKey([...issuesB.values()].filter((i) => !issuesA.has(issueKey(i))), issueKey),
    resolvedIssues: sortedByKey([...issuesA.values()].filter((i) => !issuesB.has(issueKey(i))), issueKey),
  };
}

export function isEmptyDiff(d: GraphDiff): boolean {
  return (
    d.addedNodes.length === 0 &&
    d.removedNodes.length === 0 &&
    d.changedNodes.length === 0 &&
    d.addedEdges.length === 0 &&
    d.removedEdges.length === 0 &&
    d.addedIssues.length === 0 &&
    d.resolvedIssues.length === 0
  );
}

/** One-line summary, e.g. `+1/-0 nodes, ~2 nodes, +3/-1 edges, +1/-2 issues`. */
export function summarizeDiff(d: GraphDiff): string {
  return [
    `+${d.addedNodes.length}/-${d.removedNodes.length} nodes`,
    `~${d.changedNodes.length} nodes`,
    `+${d.addedEdges.length}/-${d.removedEdges.length} edges`,
    `+${d.addedIssues.length}/-${d.resolvedIssues.length} issues`,
  ].join(", ");
}

const fmtNode = (n: AtlasNode): string => `${n.id}${n.path ? `  (${n.path})` : ""}`;
const fmtEdge = (e: AtlasEdge): string => `${e.from} -[${e.kind}]-> ${e.to}${e.source === "llm" ? "  (llm)" : ""}`;
const fmtIssue = (i: LintIssue): string => {
  const loc = i.path ? `${i.path}${i.line ? `:${i.line}` : ""}` : (i.nodeId ?? "");
  return `${i.severity} ${i.rule}${loc ? `  ${loc}` : ""}: ${i.message}`;
};

/** Human-readable report. Empty diff → `no changes`. */
export function formatDiff(d: GraphDiff): string {
  if (isEmptyDiff(d)) return "no changes";
  const out: string[] = [];
  const section = (title: string, lines: string[]): void => {
    if (lines.length === 0) return;
    out.push(`${title} (${lines.length})`);
    for (const l of lines) out.push(`  ${l}`);
  };
  section("+ nodes", d.addedNodes.map(fmtNode));
  section("- nodes", d.removedNodes.map(fmtNode));
  section(
    "~ nodes",
    d.changedNodes.map((c) => `${c.after.id}: ${c.fields.join(", ")}`),
  );
  section("+ edges", d.addedEdges.map(fmtEdge));
  section("- edges", d.removedEdges.map(fmtEdge));
  section("+ issues", d.addedIssues.map(fmtIssue));
  section("✓ resolved issues", d.resolvedIssues.map(fmtIssue));
  out.push("");
  out.push(summarizeDiff(d));
  return out.join("\n");
}
