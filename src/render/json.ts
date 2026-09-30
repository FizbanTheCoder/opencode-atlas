import type { AtlasGraph } from "../core/model.js";
import type { Renderer, RenderOptions } from "./types.js";

/** Applies the shared RenderOptions filters. Other renderers should call this first so all formats agree on scope. */
export function filterGraph(graph: AtlasGraph, options: RenderOptions): AtlasGraph {
  const includeLlm = options.includeLlm ?? true;
  const groups = new Set(options.groups ?? []);
  const kinds = new Set(options.kinds ?? []);
  let nodes = graph.nodes.filter((n) => (groups.size === 0 || (n.group !== undefined && groups.has(n.group))) && (kinds.size === 0 || kinds.has(n.kind)));
  if (options.onlyIssues) {
    const flagged = new Set(graph.issues.map((i) => i.nodeId).filter((x): x is string => typeof x === "string"));
    const keep = new Set<string>(flagged);
    for (const e of graph.edges) {
      if (flagged.has(e.from)) keep.add(e.to);
      if (flagged.has(e.to)) keep.add(e.from);
    }
    nodes = nodes.filter((n) => keep.has(n.id));
  }
  const ids = new Set(nodes.map((n) => n.id));
  const edges = graph.edges.filter((e) => ids.has(e.from) && ids.has(e.to) && (includeLlm || e.source !== "llm"));
  const issues = graph.issues.filter((i) => i.nodeId === undefined || ids.has(i.nodeId));
  return { ...graph, nodes, edges, issues };
}

export const jsonRenderer: Renderer = {
  format: "json",
  outputKind: "file",
  description: "filtered graph as JSON (same schema as `atlas scan`)",
  async render(graph, options) {
    return { files: [{ path: options.out, content: JSON.stringify(filterGraph(graph, options), null, 2) + "\n" }] };
  },
};
