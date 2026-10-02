import type { AtlasEdge, AtlasGraph, AtlasNode, EdgeRuntimeMeta, NodeKind } from "../core/model.js";
import type { Renderer, RenderOptions } from "./types.js";
import { filterGraph } from "./json.js";
import { hasOverlay, nodeEvalStatus, nodeInvocations, type NodeEvalStatus } from "../core/overlay.js";

/**
 * Mermaid renderer — `flowchart LR` ready to paste into a README / PR description. Reads ONLY the AtlasGraph.
 *  - `subgraph` per group, ungrouped nodes at top level
 *  - node shape + `classDef` per NodeKind, label = name
 *  - static edge `-->|kind|`, LLM edge `-.->|kind|`; nodes with an `error` issue get a red outline via `style`
 *  - overlay (only after `atlas overlay`): `classDef covered|indirect|uncovered|failing` per eval status (indirect =
 *    amber dashed: expected by another spec, no spec of its own), `×N` in labels of
 *    invoked nodes, runtime-only edges orange dotted via `linkStyle`, declared-but-never-invoked edges greyed, legend
 *    as `%%` comments
 * No ``` fence by default; `fence: true` (CLI `--fence`) wraps the output in ```mermaid … ```.
 */
export interface MermaidRenderOptions extends RenderOptions {
  fence?: boolean;
}

interface KindStyle {
  /** [open, close] shape delimiters around the quoted label. */
  shape: [string, string];
  fill: string;
  stroke: string;
  dashed?: boolean;
}

export const MERMAID_KIND_STYLES: Record<NodeKind, KindStyle> = {
  agent: { shape: ["{{", "}}"], fill: "#DBEAFE", stroke: "#1D4ED8" },
  skill: { shape: ["[", "]"], fill: "#DCFCE7", stroke: "#15803D" },
  command: { shape: ["([", "])"], fill: "#FEF3C7", stroke: "#B45309" },
  script: { shape: ["[[", "]]"], fill: "#F3E8FF", stroke: "#7E22CE" },
  plugin: { shape: [">", "]"], fill: "#FCE7F3", stroke: "#BE185D" },
  "state-file": { shape: ["[(", ")]"], fill: "#FFEDD5", stroke: "#C2410C" },
  file: { shape: ["[/", "/]"], fill: "#F1F5F9", stroke: "#475569" },
  "mcp-server": { shape: ["((", "))"], fill: "#CFFAFE", stroke: "#0E7490" },
  "instruction-file": { shape: ["[/", "\\]"], fill: "#ECFCCB", stroke: "#4D7C0F" },
  external: { shape: ["[", "]"], fill: "#FFFFFF", stroke: "#9CA3AF", dashed: true },
};

const ERROR_STROKE = "#DC2626";
const UNGROUPED = "_ungrouped";

/** Overlay styling (S5b). Emitted only when `hasOverlay(graph)`. */
export const MERMAID_OVERLAY_STYLES: Record<Exclude<NodeEvalStatus, "none">, string> = {
  covered: "stroke:#16A34A,stroke-width:3px",
  indirect: "stroke:#D97706,stroke-width:3px,stroke-dasharray:6 3",
  stub: "stroke:#7C3AED,stroke-width:2px,stroke-dasharray:2 2",
  uncovered: "stroke:#9CA3AF,stroke-width:2px,stroke-dasharray:4 4",
  failing: "fill:#FECACA,stroke:#DC2626,stroke-width:3px",
};
const RUNTIME_EDGE_STYLE = "stroke:#EA580C,stroke-width:2px,stroke-dasharray:2 2";
const NEVER_INVOKED_EDGE_STYLE = "stroke:#D1D5DB,stroke-width:1px";

const edgeRuntime = (e: AtlasEdge): EdgeRuntimeMeta | undefined => e.meta?.runtime as EdgeRuntimeMeta | undefined;

/** Mermaid labels go in double quotes; `"` becomes the `#quot;` entity. */
const label = (s: string): string => `"${s.replace(/"/g, "#quot;").replace(/\r?\n/g, " ")}"`;

const className = (kind: NodeKind): string => kind.replace(/-/g, "_");

const rawId = (prefix: string, name: string): string => `${prefix}_${name.replace(/[^A-Za-z0-9_]/g, "_")}`;

/** Injective map id → mermaid node id (`[A-Za-z0-9_]`, kind-prefixed so nothing collides with keywords like `end`). */
export function mermaidIdMap(nodes: readonly AtlasNode[]): Map<string, string> {
  const used = new Set<string>();
  const map = new Map<string, string>();
  for (const n of nodes) {
    const base = rawId(className(n.kind), n.name);
    let id = base;
    let i = 2;
    while (used.has(id)) id = `${base}_${i++}`;
    used.add(id);
    map.set(n.id, id);
  }
  return map;
}

export function renderMermaid(graph: AtlasGraph, options: RenderOptions): string {
  const g = filterGraph(graph, options);
  const ids = mermaidIdMap(g.nodes);
  const errorNodes = new Set(g.issues.filter((i) => i.severity === "error" && i.nodeId).map((i) => i.nodeId as string));
  const overlay = hasOverlay(g);

  const groups = new Map<string, AtlasNode[]>();
  for (const n of g.nodes) {
    const key = n.group ?? UNGROUPED;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(n);
  }
  const groupNames = [...groups.keys()].filter((k) => k !== UNGROUPED).sort();
  const usedGroupIds = new Set<string>();
  const groupIds = new Map<string, string>();
  for (const name of groupNames) {
    const base = rawId("g", name);
    let id = base;
    let i = 2;
    while (usedGroupIds.has(id)) id = `${base}_${i++}`;
    usedGroupIds.add(id);
    groupIds.set(name, id);
  }

  const out: string[] = [];
  out.push(`%% opencode-atlas — ${g.projectRoot} (${g.generatedAt})`);
  out.push(`%% nodes: ${g.nodes.length}, edges: ${g.edges.length}, issues: ${g.issues.length}`);
  if (overlay) {
    const rt = g.meta.runtime!;
    const pct = rt.coverage.total === 0 ? "n/a" : `${Math.round((rt.coverage.covered / rt.coverage.total) * 100)}%`;
    const indirect = rt.coverage.indirect ?? 0;
    const stub = rt.coverage.stub ?? 0;
    out.push(`%% overlay: ${rt.source}, ${rt.window.runs} runs${rt.window.branch ? ` on ${rt.window.branch}` : ""}; evals ${rt.coverage.covered}/${rt.coverage.total} (${pct})${stub ? ` +${stub} stub` : ""}${indirect ? ` +${indirect} indirect` : ""} of ${rt.coverage.kinds.join("+")}`);
    out.push("%% legend: green outline = covered by own eval (last run passed) | red fill = eval FAILING | violet dotted = stub only (smoke stub, not a real scenario) | amber dashed = indirect only (expected by another spec, no spec of its own) | grey dashed = no eval spec");
    out.push("%%         \"name ×N\" = invoked N times in runs | -->|kind ×N| declared + observed | orange dotted -.-> = runtime call nobody declared");
    out.push("%%         light grey --> = declared but never invoked (with the caller running)");
  }
  out.push("flowchart LR");

  const nodeLine = (n: AtlasNode, indent: string): void => {
    const [open, close] = MERMAID_KIND_STYLES[n.kind].shape;
    const inv = overlay ? nodeInvocations(n) : 0;
    out.push(`${indent}${ids.get(n.id)}${open}${label(inv > 0 ? `${n.name} ×${inv}` : n.name)}${close}`);
  };

  for (const name of groupNames) {
    out.push(`  subgraph ${groupIds.get(name)}[${label(name)}]`);
    for (const n of groups.get(name)!) nodeLine(n, "    ");
    out.push("  end");
  }
  for (const n of groups.get(UNGROUPED) ?? []) nodeLine(n, "  ");

  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  if (g.edges.length) out.push("");
  const linkStyles: string[] = [];
  let linkIndex = 0;
  for (const e of g.edges) {
    if (!byId.has(e.from) || !byId.has(e.to)) continue;
    const arrow = e.source === "llm" || e.source === "runtime" ? "-.->" : "-->";
    let edgeLabel: string = e.kind;
    if (overlay) {
      const rt = edgeRuntime(e);
      if (rt && rt.invocations > 0) edgeLabel = `${e.kind} ×${rt.invocations}`;
      if (e.source === "runtime") linkStyles.push(`  linkStyle ${linkIndex} ${RUNTIME_EDGE_STYLE}`);
      else if (e.meta?.declaredNeverInvoked === true) linkStyles.push(`  linkStyle ${linkIndex} ${NEVER_INVOKED_EDGE_STYLE}`);
    }
    out.push(`  ${ids.get(e.from)} ${arrow}|${edgeLabel}| ${ids.get(e.to)}`);
    linkIndex++;
  }

  out.push("");
  const present = new Set(g.nodes.map((n) => n.kind));
  for (const kind of Object.keys(MERMAID_KIND_STYLES) as NodeKind[]) {
    if (!present.has(kind)) continue;
    const s = MERMAID_KIND_STYLES[kind];
    const dash = s.dashed ? ",stroke-dasharray:5 5" : "";
    out.push(`  classDef ${className(kind)} fill:${s.fill},stroke:${s.stroke},color:#111827${dash}`);
    const members = g.nodes.filter((n) => n.kind === kind).map((n) => ids.get(n.id)!);
    out.push(`  class ${members.join(",")} ${className(kind)}`);
  }
  for (const n of g.nodes) {
    if (errorNodes.has(n.id)) out.push(`  style ${ids.get(n.id)} stroke:${ERROR_STROKE},stroke-width:3px`);
  }
  if (overlay) {
    for (const status of Object.keys(MERMAID_OVERLAY_STYLES) as (keyof typeof MERMAID_OVERLAY_STYLES)[]) {
      const members = g.nodes.filter((n) => nodeEvalStatus(g, n) === status).map((n) => ids.get(n.id)!);
      if (!members.length) continue;
      out.push(`  classDef ${status} ${MERMAID_OVERLAY_STYLES[status]}`);
      out.push(`  class ${members.join(",")} ${status}`);
    }
    out.push(...linkStyles);
  }

  const body = out.join("\n") + "\n";
  return (options as MermaidRenderOptions).fence ? "```mermaid\n" + body + "```\n" : body;
}

export const mermaidRenderer: Renderer = {
  format: "mermaid",
  outputKind: "file",
  description: "Mermaid flowchart LR (subgraph per group, classDef per kind) for README / PR descriptions",
  async render(graph, options) {
    return { files: [{ path: options.out, content: renderMermaid(graph, options) }] };
  },
};
