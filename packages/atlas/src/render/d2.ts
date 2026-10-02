import path from "node:path";
import { spawnSync } from "node:child_process";
import type { AtlasEdge, AtlasGraph, AtlasNode, EdgeRuntimeMeta, NodeKind } from "../core/model.js";
import type { Renderer, RenderOptions, RenderedFile } from "./types.js";
import { filterGraph } from "./json.js";
import { hasOverlay, nodeEvalStatus, nodeInvocations } from "../core/overlay.js";

/**
 * D2 renderer (https://d2lang.com). Reads ONLY the AtlasGraph.
 *  - one container per `group`, ungrouped nodes at top level
 *  - shape + colour per NodeKind via `classes`, label = name, tooltip = summary (≤ 60 chars)
 *  - edge label = EdgeKind; LLM edges dashed (`class: llm`); nodes with an `error` issue outlined in red (`class: error`)
 *  - if the `d2` binary is on PATH, an `.svg` is rendered next to the `.d2` (via stdin/stdout — no temp files)
 *  - overlay (only when the graph went through `atlas overlay`): node class `covered` (green outline) / `indirect`
 *    (amber dashed — expected by another spec, no spec of its own) / `uncovered` (grey dashed) / `failing` (red fill);
 *    `×N` label + bold for invoked nodes; runtime-only edges orange dotted
 *    (`class: runtime`), declared-but-never-invoked edges greyed (`class: never_invoked`); a `legend` container
 */
export interface D2RenderOptions extends RenderOptions {
  /** Also render `<out>.svg` when the `d2` binary is available. Default true. */
  svg?: boolean;
}

interface KindStyle {
  shape: string;
  fill: string;
  stroke: string;
  dashed?: boolean;
}

export const D2_KIND_STYLES: Record<NodeKind, KindStyle> = {
  agent: { shape: "hexagon", fill: "#DBEAFE", stroke: "#1D4ED8" },
  skill: { shape: "package", fill: "#DCFCE7", stroke: "#15803D" },
  command: { shape: "oval", fill: "#FEF3C7", stroke: "#B45309" },
  script: { shape: "page", fill: "#F3E8FF", stroke: "#7E22CE" },
  plugin: { shape: "step", fill: "#FCE7F3", stroke: "#BE185D" },
  "state-file": { shape: "cylinder", fill: "#FFEDD5", stroke: "#C2410C" },
  file: { shape: "document", fill: "#F1F5F9", stroke: "#475569" },
  "mcp-server": { shape: "cloud", fill: "#CFFAFE", stroke: "#0E7490" },
  "instruction-file": { shape: "parallelogram", fill: "#ECFCCB", stroke: "#4D7C0F" },
  external: { shape: "rectangle", fill: "#FFFFFF", stroke: "#9CA3AF", dashed: true },
};

const ERROR_STROKE = "#DC2626";
const UNGROUPED = "_ungrouped";

/** Overlay styling (S5b). Emitted only when `hasOverlay(graph)`. */
export const D2_OVERLAY_STYLES = {
  covered: { stroke: "#16A34A" },
  /** S10: tested only through another spec's expectations — amber dashed, between green (own spec) and grey (nothing). */
  indirect: { stroke: "#D97706" },
  /** S22: only a smoke stub of its own — violet dotted; proves invocation, not behaviour. */
  stub: { stroke: "#7C3AED" },
  uncovered: { stroke: "#9CA3AF" },
  failing: { fill: "#FECACA", stroke: "#DC2626" },
  runtimeEdge: { stroke: "#EA580C" },
  neverInvokedEdge: { stroke: "#D1D5DB" },
} as const;

// d2 reads `$` inside a double-quoted string as the start of a substitution (`${var}`): command descriptions such as
// "Deploy for environment $1" made the whole diagram uncompilable ("substitutions must begin on {"), so it is escaped too (S14).
const quote = (s: string): string => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\$/g, "\\$").replace(/\r?\n/g, " ")}"`;

export const truncate = (s: string, max = 60): string => (s.length <= max ? s : s.slice(0, max - 1).trimEnd() + "…");

/** D2 keys are case-insensitive and must not contain `.`, `/`, `-`, spaces… → lowercase `[a-z0-9_]` with a kind prefix. */
const rawD2Id = (prefix: string, name: string): string => `${prefix}_${name.toLowerCase().replace(/[^a-z0-9_]/g, "_")}`;

const kindPrefix = (kind: NodeKind): string => kind.replace(/-/g, "_");

/** Builds an injective map id → d2 identifier (collisions after sanitising get a numeric suffix). */
export function d2IdMap(nodes: readonly AtlasNode[]): Map<string, string> {
  const used = new Set<string>();
  const map = new Map<string, string>();
  for (const n of nodes) {
    const base = rawD2Id(kindPrefix(n.kind), n.name);
    let id = base;
    let i = 2;
    while (used.has(id)) id = `${base}_${i++}`;
    used.add(id);
    map.set(n.id, id);
  }
  return map;
}

const edgeRuntime = (e: AtlasEdge): EdgeRuntimeMeta | undefined => e.meta?.runtime as EdgeRuntimeMeta | undefined;

export function renderD2(graph: AtlasGraph, options: RenderOptions): string {
  const g = filterGraph(graph, options);
  const ids = d2IdMap(g.nodes);
  const errorNodes = new Set(g.issues.filter((i) => i.severity === "error" && i.nodeId).map((i) => i.nodeId as string));
  const overlay = hasOverlay(g);

  const groups = new Map<string, AtlasNode[]>();
  for (const n of g.nodes) {
    const key = n.group ?? UNGROUPED;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(n);
  }
  const groupNames = [...groups.keys()].filter((k) => k !== UNGROUPED).sort();
  const groupIds = new Map<string, string>();
  const usedGroupIds = new Set<string>();
  for (const name of groupNames) {
    const base = rawD2Id("grp", name);
    let id = base;
    let i = 2;
    while (usedGroupIds.has(id)) id = `${base}_${i++}`;
    usedGroupIds.add(id);
    groupIds.set(name, id);
  }

  /** Fully qualified D2 path of a node (container.node for grouped nodes). */
  const ref = (n: AtlasNode): string => (n.group !== undefined && groupIds.has(n.group) ? `${groupIds.get(n.group)}.${ids.get(n.id)}` : ids.get(n.id)!);
  const byId = new Map(g.nodes.map((n) => [n.id, n]));

  const out: string[] = [];
  out.push(`# opencode-atlas — ${g.projectRoot} (${g.generatedAt})`);
  out.push(`# nodes: ${g.nodes.length}, edges: ${g.edges.length}, issues: ${g.issues.length}`);
  out.push("direction: right");
  out.push("");
  out.push("classes: {");
  for (const kind of Object.keys(D2_KIND_STYLES) as NodeKind[]) {
    const s = D2_KIND_STYLES[kind];
    const dash = s.dashed ? "; style.stroke-dash: 5" : "";
    out.push(`  ${kindPrefix(kind)}: { shape: ${s.shape}; style.fill: ${quote(s.fill)}; style.stroke: ${quote(s.stroke)}${dash} }`);
  }
  out.push("  llm: { style.stroke-dash: 3 }");
  out.push(`  error: { style.stroke: ${quote(ERROR_STROKE)}; style.stroke-width: 3 }`);
  if (overlay) {
    const o = D2_OVERLAY_STYLES;
    out.push(`  covered: { style.stroke: ${quote(o.covered.stroke)}; style.stroke-width: 3 }`);
    out.push(`  indirect: { style.stroke: ${quote(o.indirect.stroke)}; style.stroke-dash: 4; style.stroke-width: 3 }`);
    out.push(`  stub: { style.stroke: ${quote(o.stub.stroke)}; style.stroke-dash: 2; style.stroke-width: 2 }`);
    out.push(`  uncovered: { style.stroke: ${quote(o.uncovered.stroke)}; style.stroke-dash: 4; style.stroke-width: 2 }`);
    out.push(`  failing: { style.fill: ${quote(o.failing.fill)}; style.stroke: ${quote(o.failing.stroke)}; style.stroke-width: 3 }`);
    out.push("  invoked: { style.bold: true }");
    out.push(`  runtime: { style.stroke: ${quote(o.runtimeEdge.stroke)}; style.stroke-dash: 2; style.stroke-width: 2 }`);
    out.push(`  never_invoked: { style.stroke: ${quote(o.neverInvokedEdge.stroke)}; style.opacity: 0.6 }`);
  }
  out.push("}");
  out.push("");

  const nodeBlock = (n: AtlasNode, indent: string): void => {
    const classes = [kindPrefix(n.kind)];
    if (errorNodes.has(n.id)) classes.push("error");
    let labelText = n.name;
    if (overlay) {
      const status = nodeEvalStatus(g, n);
      if (status !== "none") classes.push(status);
      const inv = nodeInvocations(n);
      if (inv > 0) {
        classes.push("invoked");
        labelText = `${n.name} ×${inv}`;
      }
    }
    out.push(`${indent}${ids.get(n.id)}: ${quote(labelText)} {`);
    out.push(`${indent}  class: ${classes.length === 1 ? classes[0] : `[${classes.join("; ")}]`}`);
    if (n.summary) out.push(`${indent}  tooltip: ${quote(truncate(n.summary))}`);
    out.push(`${indent}}`);
  };

  for (const name of groupNames) {
    out.push(`${groupIds.get(name)}: ${quote(name)} {`);
    for (const n of groups.get(name)!) nodeBlock(n, "  ");
    out.push("}");
    out.push("");
  }
  for (const n of groups.get(UNGROUPED) ?? []) nodeBlock(n, "");
  if (groups.has(UNGROUPED)) out.push("");

  for (const e of g.edges) {
    const from = byId.get(e.from);
    const to = byId.get(e.to);
    if (!from || !to) continue;
    const classes: string[] = [];
    if (e.source === "llm") classes.push("llm");
    let edgeLabel: string = e.kind;
    if (overlay) {
      const rt = edgeRuntime(e);
      if (e.source === "runtime") classes.push("runtime");
      else if (e.meta?.declaredNeverInvoked === true) classes.push("never_invoked");
      if (rt && rt.invocations > 0) edgeLabel = `${e.kind} ×${rt.invocations}`;
    }
    const suffix = classes.length === 0 ? "" : classes.length === 1 ? ` { class: ${classes[0]} }` : ` { class: [${classes.join("; ")}] }`;
    out.push(`${ref(from)} -> ${ref(to)}: ${edgeLabel}${suffix}`);
  }

  if (overlay) {
    const rt = g.meta.runtime!;
    const pct = rt.coverage.total === 0 ? "n/a" : `${Math.round((rt.coverage.covered / rt.coverage.total) * 100)}%`;
    const indirect = rt.coverage.indirect ?? 0;
    const stub = rt.coverage.stub ?? 0;
    out.push("");
    out.push(`legend: ${quote(`Legend — evals ${rt.coverage.covered}/${rt.coverage.total} (${pct})${stub ? ` +${stub} stub` : ""}${indirect ? ` +${indirect} indirect` : ""}, ${rt.window.runs} runs (${rt.source})`)} {`);
    out.push("  near: bottom-left");
    out.push(`  covered: ${quote("covered by own eval (last run passed)")} { class: [agent; covered] }`);
    out.push(`  failing: ${quote("eval FAILING")} { class: [agent; failing] }`);
    out.push(`  indirect: ${quote("indirect only (expected by another spec, no spec of its own)")} { class: [agent; indirect] }`);
    out.push(`  stub: ${quote("stub only (smoke stub, not a real scenario)")} { class: [agent; stub] }`);
    out.push(`  uncovered: ${quote("no eval spec")} { class: [agent; uncovered] }`);
    out.push(`  invoked: ${quote("invoked ×N in runs")} { class: [agent; invoked] }`);
    out.push(`  declared: ${quote("declared")} { class: skill }`);
    out.push(`  hidden: ${quote("seen in runs")} { class: skill }`);
    out.push(`  dead: ${quote("declared, never ran")} { class: skill }`);
    out.push(`  invoked -> declared: ${quote("declared + observed ×N")}`);
    out.push(`  invoked -> hidden: ${quote("runtime only (undeclared)")} { class: runtime }`);
    out.push(`  invoked -> dead: ${quote("declared, never invoked")} { class: never_invoked }`);
    out.push("}");
  }
  return out.join("\n") + "\n";
}

/** True when a `d2` executable answers `--version` (no shell involved). */
export function hasD2Binary(): boolean {
  const res = spawnSync("d2", ["--version"], { shell: false, stdio: "ignore", timeout: 5000 });
  return !res.error && res.status === 0;
}

/** Renders SVG through `d2 - -` (stdin → stdout). `svg` is undefined on failure; `note` always explains what happened. */
function d2ToSvg(source: string): { svg?: string; note: string } {
  const res = spawnSync("d2", ["-", "-"], { shell: false, input: source, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 60000 });
  if (res.error) return { note: `d2 failed to start: ${res.error.message}` };
  if (res.status !== 0) return { note: `d2 exited with ${res.status}: ${(res.stderr ?? "").trim().split(/\r?\n/)[0] ?? ""}` };
  return { svg: res.stdout, note: "d2 binary found, svg written" };
}

export const d2Renderer: Renderer = {
  format: "d2",
  outputKind: "file",
  description: "D2 diagram (containers per group, shapes per kind; .svg alongside when the d2 binary is on PATH)",
  async render(graph, options) {
    const source = renderD2(graph, options);
    const files: RenderedFile[] = [{ path: options.out, content: source }];
    const wantSvg = (options as D2RenderOptions).svg ?? true;
    if (!wantSvg) return { files };
    if (!hasD2Binary()) return { files, note: "d2 binary not found on PATH — .svg skipped (https://d2lang.com/tour/install)" };
    const { svg, note } = d2ToSvg(source);
    if (svg !== undefined) {
      const abs = path.resolve(options.out);
      const svgPath = path.join(path.dirname(abs), path.basename(abs, path.extname(abs)) + ".svg");
      files.push({ path: svgPath, content: svg });
    }
    return { files, note };
  },
};
