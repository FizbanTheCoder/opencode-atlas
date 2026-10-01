import { execFile } from "node:child_process";
import { detectCommunities, type Community } from "../core/communities.js";
import type { AtlasEdge, AtlasGraph, AtlasNode, LintIssue } from "../core/model.js";
import { filterGraph } from "./json.js";
import type { RenderOptions, RenderResult, Renderer } from "./types.js";

/**
 * `atlas render --format graphify` (decision D-12): writes the atlas graph in the schema graphify
 * (Graphify-Labs/graphify, Python) reads — `graph.json` as networkx `node_link_data` plus graphify's own fields
 * (`community`, `community_name`, `confidence`, `confidence_score`, `hyperedges`, `built_at_commit`) and a
 * `GRAPH_REPORT.md` in the spirit of graphify's report. Atlas never calls Python: graphify is an external consumer
 * (`graphify export html <dir>/graph.json`, `graphify serve` for the MCP server).
 *
 * Mapping: `name → label`, `kind → file_type: "concept"` + `atlas_kind`, `path → source_file`, `edge.kind → relation`,
 * `source: static|runtime → EXTRACTED`, `llm → INFERRED`, `confidence → confidence_score`, `evidence → source_location`.
 * `community` comes from Louvain (core/communities.ts): `meta.louvainCommunity` when the graph was built by atlas,
 * recomputed from the (filtered) graph otherwise.
 */

export interface GraphifyNode {
  id: string;
  label: string;
  file_type: "concept";
  atlas_kind: string;
  norm_label: string;
  source_file?: string;
  group?: string;
  summary?: string;
  community?: number;
  community_name?: string;
}

export type GraphifyConfidence = "EXTRACTED" | "INFERRED";

export interface GraphifyLink {
  source: string;
  target: string;
  relation: string;
  confidence: GraphifyConfidence;
  confidence_score: number;
  atlas_source: string;
  /** All atlas edge kinds between the pair when more than one (networkx keeps one edge per pair). */
  atlas_relations?: string[];
  source_location?: string;
}

export interface GraphifyGraph {
  directed: true;
  multigraph: false;
  graph: { atlas_project_root: string; atlas_generated_at: string };
  nodes: GraphifyNode[];
  links: GraphifyLink[];
  hyperedges: never[];
  built_at_commit: string | null;
}

export interface GraphifyRenderOptions extends RenderOptions {
  /** Skip `git rev-parse HEAD` and use this value (tests, graphs rendered away from the repo). */
  builtAtCommit?: string | null;
}

/** Degree ranking row of the report. */
export interface GodNode {
  node: AtlasNode;
  inDegree: number;
  outDegree: number;
  degree: number;
}

const normLabel = (s: string): string => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

const byId = <T extends { id: string }>(xs: T[]): Map<string, T> => new Map(xs.map((x) => [x.id, x]));

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** `git rev-parse HEAD` of the scanned repo; null when git is missing, the root is not a repo, or it does not exist. */
export function gitHead(cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile("git", ["rev-parse", "HEAD"], { cwd, shell: false, windowsHide: true, timeout: 5000 }, (err, stdout) => {
        if (err) return resolve(null);
        const sha = stdout.trim();
        resolve(/^[0-9a-f]{40}$/.test(sha) ? sha : null);
      });
    } catch {
      resolve(null);
    }
  });
}

/** Community per node id: the Louvain result stored by atlas (`meta.louvainCommunity`) when present, else a fresh detection. */
export function communitiesOf(graph: AtlasGraph): { communities: Community[]; byNode: Map<string, Community> } {
  const stored = new Map<number, string[]>();
  for (const n of graph.nodes) {
    const c = n.meta.louvainCommunity;
    if (typeof c === "number") (stored.get(c) ?? stored.set(c, []).get(c)!).push(n.id);
  }
  if (stored.size === 0) {
    const fresh = detectCommunities(graph.nodes, graph.edges);
    return { communities: fresh.communities.filter((c) => c.members.length >= 2), byNode: fresh.byNode };
  }
  const nodes = byId(graph.nodes);
  const communities: Community[] = [...stored.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, ids]) => {
      const members = [...ids].sort();
      const first = nodes.get(members[0]!)!;
      const name = typeof first.meta.suggestedGroup === "string" ? first.meta.suggestedGroup : `community-${index + 1}`;
      const confidence = typeof first.meta.suggestedGroupConfidence === "number" ? first.meta.suggestedGroupConfidence : 0;
      const dominant = members.some((id) => nodes.get(id)?.group === name);
      return { index, name, confidence, members, ...(dominant ? { dominantGroup: name } : {}) };
    });
  const map = new Map<string, Community>();
  for (const c of communities) for (const id of c.members) map.set(id, c);
  return { communities, byNode: map };
}

export function toGraphifyNode(n: AtlasNode, community?: Community): GraphifyNode {
  return {
    id: n.id,
    label: n.name,
    file_type: "concept",
    atlas_kind: n.kind,
    norm_label: normLabel(n.name),
    ...(n.path !== undefined ? { source_file: n.path } : {}),
    ...(n.group !== undefined ? { group: n.group } : {}),
    ...(n.summary !== undefined ? { summary: n.summary } : {}),
    ...(community ? { community: community.index, community_name: community.name } : {}),
  };
}

const SOURCE_RANK: Record<string, number> = { static: 0, runtime: 1, llm: 2 };

/** One link per (source, target): the static edge wins, then the most confident; other kinds listed in `atlas_relations`. */
export function toGraphifyLinks(edges: AtlasEdge[]): GraphifyLink[] {
  const groups = new Map<string, AtlasEdge[]>();
  for (const e of edges) {
    const key = `${e.from}\u0000${e.to}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(e);
  }
  const links: GraphifyLink[] = [];
  for (const group of groups.values()) {
    const sorted = [...group].sort((a, b) => (SOURCE_RANK[a.source] ?? 9) - (SOURCE_RANK[b.source] ?? 9) || b.confidence - a.confidence || cmp(a.kind, b.kind));
    const e = sorted[0]!;
    const kinds = [...new Set(sorted.map((x) => x.kind))];
    links.push({
      source: e.from,
      target: e.to,
      relation: e.kind,
      confidence: e.source === "llm" ? "INFERRED" : "EXTRACTED",
      confidence_score: e.confidence,
      atlas_source: e.source,
      ...(kinds.length > 1 ? { atlas_relations: kinds } : {}),
      ...(e.evidence !== undefined ? { source_location: e.evidence } : {}),
    });
  }
  return links.sort((a, b) => cmp(a.source, b.source) || cmp(a.target, b.target));
}

export function godNodes(graph: AtlasGraph, limit = 10): GodNode[] {
  const inDeg = new Map<string, number>();
  const outDeg = new Map<string, number>();
  for (const e of graph.edges) {
    outDeg.set(e.from, (outDeg.get(e.from) ?? 0) + 1);
    inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
  }
  return graph.nodes
    .map((node) => {
      const inDegree = inDeg.get(node.id) ?? 0;
      const outDegree = outDeg.get(node.id) ?? 0;
      return { node, inDegree, outDegree, degree: inDegree + outDegree };
    })
    .filter((g) => g.degree > 0)
    .sort((a, b) => b.degree - a.degree || b.inDegree - a.inDegree || cmp(a.node.id, b.node.id))
    .slice(0, limit);
}

/** Pure mapping AtlasGraph → graphify `graph.json` object (no git, no filters). */
export function toGraphify(graph: AtlasGraph, builtAtCommit: string | null): GraphifyGraph {
  const { byNode } = communitiesOf(graph);
  return {
    directed: true,
    multigraph: false,
    graph: { atlas_project_root: graph.projectRoot, atlas_generated_at: graph.generatedAt },
    nodes: [...graph.nodes].sort((a, b) => cmp(a.id, b.id)).map((n) => toGraphifyNode(n, byNode.get(n.id))),
    links: toGraphifyLinks(graph.edges),
    hyperedges: [],
    built_at_commit: builtAtCommit,
  };
}

const md = (s: string): string => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

export function renderReport(graph: AtlasGraph, builtAtCommit: string | null): string {
  const { communities, byNode } = communitiesOf(graph);
  const nodes = byId(graph.nodes);
  const lines: string[] = [];
  lines.push("# Graph report (opencode-atlas → graphify)", "");
  lines.push(`- project: \`${graph.projectRoot}\``);
  lines.push(`- generated: ${graph.generatedAt}`);
  lines.push(`- built_at_commit: ${builtAtCommit ? `\`${builtAtCommit}\`` : "_unknown (not a git repo or git not on PATH)_"}`);
  lines.push(`- nodes: ${graph.nodes.length}, links: ${toGraphifyLinks(graph.edges).length} (atlas edges: ${graph.edges.length}), issues: ${graph.issues.length}`);
  lines.push("");

  const kinds = new Map<string, number>();
  for (const n of graph.nodes) kinds.set(n.kind, (kinds.get(n.kind) ?? 0) + 1);
  lines.push("## Nodes by kind", "");
  lines.push("| kind | count |", "|---|---|");
  for (const [k, c] of [...kinds.entries()].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]))) lines.push(`| ${k} | ${c} |`);
  lines.push("");

  lines.push("## God nodes (highest degree)", "");
  const gods = godNodes(graph);
  if (gods.length === 0) lines.push("_no edges_");
  else {
    lines.push("| # | node | kind | group | in | out | degree |", "|---|---|---|---|---|---|---|");
    gods.forEach((g, i) => lines.push(`| ${i + 1} | \`${md(g.node.id)}\` | ${g.node.kind} | ${g.node.group ?? "—"} | ${g.inDegree} | ${g.outDegree} | ${g.degree} |`));
  }
  lines.push("");

  lines.push("## Groups (config / folder / prefix / parent / delegation)", "");
  const groups = new Map<string, AtlasNode[]>();
  for (const n of graph.nodes) {
    const g = n.group ?? "(ungrouped)";
    (groups.get(g) ?? groups.set(g, []).get(g)!).push(n);
  }
  lines.push("| group | nodes | kinds |", "|---|---|---|");
  for (const [g, ns] of [...groups.entries()].sort((a, b) => (a[0] === "(ungrouped)" ? 1 : b[0] === "(ungrouped)" ? -1 : b[1].length - a[1].length || cmp(a[0], b[0])))) {
    const kc = new Map<string, number>();
    for (const n of ns) kc.set(n.kind, (kc.get(n.kind) ?? 0) + 1);
    lines.push(`| ${md(g)} | ${ns.length} | ${[...kc.entries()].sort((a, b) => cmp(a[0], b[0])).map(([k, c]) => `${k} ${c}`).join(", ")} |`);
  }
  lines.push("");

  lines.push("## Communities (Louvain, structural)", "");
  if (communities.length === 0) lines.push("_no community of two or more agent/skill/command/script nodes_");
  else {
    lines.push("| community | suggested group | confidence | size | members |", "|---|---|---|---|---|");
    for (const c of communities) {
      lines.push(`| ${c.index} | ${md(c.name)} | ${c.confidence.toFixed(2)} | ${c.members.length} | ${c.members.map((id) => `\`${md(id)}\``).join(", ")} |`);
    }
    const mismatches = graph.nodes.filter((n) => n.group !== undefined && byNode.get(n.id) !== undefined && byNode.get(n.id)!.name !== n.group);
    lines.push("");
    if (mismatches.length === 0) lines.push("Every grouped node sits in a community named after its own group.");
    else {
      lines.push(`${mismatches.length} node(s) sit in a community named after another group (lint \`group-mismatch\`):`, "");
      for (const n of mismatches.sort((a, b) => cmp(a.id, b.id))) {
        lines.push(`- \`${md(n.id)}\` — group \`${n.group}\` (${String(n.meta.groupSource ?? "unknown")}), community says \`${byNode.get(n.id)!.name}\``);
      }
    }
  }
  lines.push("");

  lines.push("## Issues", "");
  if (graph.issues.length === 0) lines.push("_none_");
  else {
    const byRule = new Map<string, LintIssue[]>();
    for (const i of graph.issues) (byRule.get(i.rule) ?? byRule.set(i.rule, []).get(i.rule)!).push(i);
    const sev = { error: 0, warning: 1, info: 2 } as const;
    lines.push("| severity | rule | count | nodes |", "|---|---|---|---|");
    for (const [rule, issues] of [...byRule.entries()].sort((a, b) => sev[a[1][0]!.severity] - sev[b[1][0]!.severity] || b[1].length - a[1].length || cmp(a[0], b[0]))) {
      const ids = [...new Set(issues.map((i) => i.nodeId).filter((x): x is string => typeof x === "string"))].sort();
      const shown = ids.slice(0, 6).map((id) => `\`${md(nodes.get(id)?.name ?? id)}\``);
      if (ids.length > 6) shown.push(`… +${ids.length - 6}`);
      lines.push(`| ${issues[0]!.severity} | \`${rule}\` | ${issues.length} | ${shown.join(", ")} |`);
    }
  }
  lines.push("");

  lines.push("## How to open", "");
  lines.push("```bash");
  lines.push("graphify export html graph.json      # graph.html viewer next to graph.json");
  lines.push("graphify serve                       # MCP server over this graph (run from this directory)");
  lines.push("```");
  lines.push("");
  lines.push("graphify refuses to overwrite a `graph.json` that would shrink; a graphify command that rewrites this file needs `force=True` / `--force`. Atlas itself never calls Python.");
  lines.push("");
  return lines.join("\n");
}

export async function renderGraphify(graph: AtlasGraph, options: GraphifyRenderOptions): Promise<RenderResult> {
  const filtered = filterGraph(graph, options);
  const commit = options.builtAtCommit !== undefined ? options.builtAtCommit : await gitHead(graph.projectRoot);
  const data = toGraphify(filtered, commit);
  return {
    files: [
      { path: "graph.json", content: JSON.stringify(data, null, 2) + "\n" },
      { path: "GRAPH_REPORT.md", content: renderReport(filtered, commit) },
    ],
    note: commit ? `built_at_commit ${commit.slice(0, 12)} — open with: graphify export html <out>/graph.json` : "no git HEAD for the scanned project (built_at_commit: null) — open with: graphify export html <out>/graph.json",
  };
}

export const graphifyRenderer: Renderer = {
  format: "graphify",
  outputKind: "dir",
  description: "graph.json in the graphify (Graphify-Labs) schema + GRAPH_REPORT.md; open with `graphify export html` / `graphify serve`",
  render: renderGraphify,
};
