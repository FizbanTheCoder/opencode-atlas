import type { Command } from "commander";
import type { AtlasGraph, LintIssue } from "../core/model.js";

/**
 * Every file in src/cli/commands/ exports `register(program)` and is auto-loaded by src/cli/index.ts.
 * Parallel work streams add a new file there instead of editing index.ts (no merge conflicts).
 */
export type RegisterCommand = (program: Command) => void;

export function summarize(graph: AtlasGraph): string {
  const byKind = new Map<string, number>();
  for (const n of graph.nodes) byKind.set(n.kind, (byKind.get(n.kind) ?? 0) + 1);
  const byEdge = new Map<string, number>();
  for (const e of graph.edges) byEdge.set(e.kind, (byEdge.get(e.kind) ?? 0) + 1);
  const bySeverity = { error: 0, warning: 0, info: 0 };
  for (const i of graph.issues) bySeverity[i.severity]++;
  const fmt = (m: Map<string, number>) => [...m.entries()].sort().map(([k, v]) => `${k}=${v}`).join("  ");
  return [
    `project:  ${graph.projectRoot}`,
    `nodes:    ${graph.nodes.length}  (${fmt(byKind)})`,
    `edges:    ${graph.edges.length}  (${fmt(byEdge)})`,
    `issues:   ${graph.issues.length}  (errors=${bySeverity.error} warnings=${bySeverity.warning} info=${bySeverity.info})`,
    graph.meta.externalTools.length ? `external tools: ${graph.meta.externalTools.length}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function formatIssue(i: LintIssue): string {
  const sev = i.severity.toUpperCase().padEnd(7);
  const loc = i.path ? `${i.path}${i.line ? `:${i.line}` : ""}` : (i.nodeId ?? "");
  return `${sev} ${i.rule.padEnd(34)} ${loc}\n        ${i.message}`;
}
