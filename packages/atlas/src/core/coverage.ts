import type {
  AtlasGraph,
  AtlasNode,
  CoverageEdgeFinding,
  CoverageFailingNode,
  CoverageReport,
  CoverageRow,
  CoverageUncoveredNode,
  NodeEvalMeta,
  NodeKind,
  RuntimeUnmatched,
} from "./model.js";
import { DEFAULT_COVERAGE_KINDS, nodeEvalStatus, nodeInvocations } from "./overlay.js";

/**
 * Eval-coverage report over a graph that went through `applyOverlay` (S5b). Reads ONLY the graph.
 * A graph without an overlay still gets a report — with `hasOverlay: false`, 0 % everywhere and a loud note — because
 * "no data" must look different from "all covered".
 */
export type CoverageFormat = "table" | "md" | "json";
export type CoverageGroupBy = "group" | "kind";

export interface CoverageOptions {
  /** Kinds counted towards coverage. Default: the kinds recorded by `applyOverlay`, else agent+command+skill. */
  kinds?: NodeKind[];
}

const UNGROUPED = "(ungrouped)";

const percent = (covered: number, total: number): number => (total === 0 ? 0 : Math.round((covered / total) * 1000) / 10);

const emptyRow = (key: string): CoverageRow => ({ key, total: 0, covered: 0, percent: 0, failing: 0, neverInvoked: 0 });

export function coverageReport(graph: AtlasGraph, options: CoverageOptions = {}): CoverageReport {
  const rt = graph.meta.runtime;
  const kinds: NodeKind[] = options.kinds?.length ? [...options.kinds] : rt?.coverage.kinds.length ? [...rt.coverage.kinds] : [...DEFAULT_COVERAGE_KINDS];
  const kindSet = new Set<NodeKind>(kinds);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));

  const neverInvokedByNode = new Map<string, number>();
  for (const i of graph.issues) {
    if (i.rule === "declared-never-invoked" && i.severity === "warning" && i.nodeId) neverInvokedByNode.set(i.nodeId, (neverInvokedByNode.get(i.nodeId) ?? 0) + 1);
  }

  const totals = emptyRow("total");
  const groups = new Map<string, CoverageRow>();
  const kindRows = new Map<string, CoverageRow>();
  for (const k of kinds) kindRows.set(k, emptyRow(k));
  const uncovered: CoverageUncoveredNode[] = [];
  const failing: CoverageFailingNode[] = [];

  const bump = (row: CoverageRow, covered: boolean, isFailing: boolean, neverInvoked: number) => {
    row.total++;
    if (covered) row.covered++;
    if (isFailing) row.failing++;
    row.neverInvoked += neverInvoked;
  };

  const describeNode = (n: AtlasNode): CoverageUncoveredNode => ({
    id: n.id,
    kind: n.kind,
    name: n.name,
    ...(n.path ? { path: n.path } : {}),
    ...(n.group ? { group: n.group } : {}),
    ...(nodeInvocations(n) > 0 ? { invocations: nodeInvocations(n) } : {}),
  });

  for (const n of graph.nodes) {
    const status = rt ? nodeEvalStatus(graph, n) : "uncovered";
    const inKinds = kindSet.has(n.kind);
    if (!inKinds && status === "none") continue;
    const isCovered = status === "covered" || status === "failing";
    const isFailing = status === "failing";
    const never = neverInvokedByNode.get(n.id) ?? 0;
    if (inKinds) {
      bump(totals, isCovered, isFailing, never);
      const gKey = n.group ?? UNGROUPED;
      bump(groups.get(gKey) ?? groups.set(gKey, emptyRow(gKey)).get(gKey)!, isCovered, isFailing, never);
      bump(kindRows.get(n.kind)!, isCovered, isFailing, never);
      if (!isCovered) uncovered.push(describeNode(n));
    }
    if (isFailing) {
      const evals = n.meta.evals as NodeEvalMeta;
      failing.push({ ...describeNode(n), specs: evals.specs, ...(evals.lastRun ? { lastRun: evals.lastRun } : {}) });
    }
  }
  const finish = (row: CoverageRow): CoverageRow => ({ ...row, percent: percent(row.covered, row.total) });

  const neverInvoked: CoverageEdgeFinding[] = [];
  const undeclaredCalls: CoverageEdgeFinding[] = [];
  const messageFor = (rule: string, nodeId: string): string => graph.issues.find((i) => i.rule === rule && i.nodeId === nodeId)?.message ?? "";
  for (const e of graph.edges) {
    if (e.source === "runtime") undeclaredCalls.push({ from: e.from, to: e.to, kind: e.kind, message: messageFor("runtime-undeclared-call", e.from) });
    else if (e.meta?.declaredNeverInvoked === true) {
      const from = byId.get(e.from);
      const to = byId.get(e.to);
      const specific = graph.issues.find((i) => i.rule === "declared-never-invoked" && i.severity === "warning" && i.nodeId === e.from && to && i.message.includes(`"${to.name}"`));
      neverInvoked.push({ from: e.from, to: e.to, kind: e.kind, message: specific?.message ?? (from ? messageFor("declared-never-invoked", from.id) : "") });
    }
  }

  const unmatched: RuntimeUnmatched[] = rt ? rt.unmatched.map((u) => ({ ...u })) : [];

  // most urgent gaps first: nodes that run a lot but nobody tests
  uncovered.sort((a, b) => (b.invocations ?? 0) - (a.invocations ?? 0) || a.id.localeCompare(b.id));
  failing.sort((a, b) => a.id.localeCompare(b.id));

  return {
    projectRoot: graph.projectRoot,
    generatedAt: graph.generatedAt,
    hasOverlay: rt !== undefined,
    ...(rt ? { source: rt.source, window: rt.window } : {}),
    kinds,
    totals: finish(totals),
    byGroup: [...groups.values()].sort((a, b) => a.key.localeCompare(b.key)).map(finish),
    byKind: [...kindRows.values()].map(finish),
    uncovered,
    failing,
    neverInvoked,
    undeclaredCalls,
    unmatched,
  };
}

// ---------- formatting ----------

const pctStr = (v: number): string => `${v % 1 === 0 ? v.toFixed(0) : v.toFixed(1)}%`;
const shortDate = (s?: string): string => (s ? s.slice(0, 10) : "");

function rowsFor(report: CoverageReport, by: CoverageGroupBy): CoverageRow[] {
  return by === "kind" ? report.byKind : report.byGroup;
}

function windowLine(report: CoverageReport): string {
  if (!report.window) return "";
  const w = report.window;
  const range = w.from || w.to ? ` ${shortDate(w.from) || "…"} → ${shortDate(w.to) || "…"}` : "";
  return `${w.runs} run${w.runs === 1 ? "" : "s"}${w.branch ? ` on ${w.branch}` : ""}${range}${report.source ? ` (${report.source})` : ""}`;
}

const NO_OVERLAY_NOTE = "NO RUNTIME OVERLAY — coverage is 0% because nothing was measured, not because nothing is tested. Run `atlas overlay <graph.json> <atlas-runtime.json>` or pass --runtime.";

function formatTable(report: CoverageReport, by: CoverageGroupBy): string {
  const lines: string[] = [];
  lines.push(`project:   ${report.projectRoot}`);
  if (report.hasOverlay) lines.push(`window:    ${windowLine(report)}`);
  else lines.push(`!! ${NO_OVERLAY_NOTE}`);
  lines.push(`kinds:     ${report.kinds.join(", ")}`);
  const t = report.totals;
  lines.push(`coverage:  ${t.covered} / ${t.total} (${pctStr(t.percent)})   failing: ${t.failing}   never-invoked: ${t.neverInvoked}   undeclared calls: ${report.undeclaredCalls.length}   unmatched: ${report.unmatched.length}`);
  lines.push("");

  const rows = rowsFor(report, by);
  const head = [by, "total", "covered", "%", "failing", "never-invoked"];
  const body = rows.map((r) => [r.key, String(r.total), String(r.covered), pctStr(r.percent), String(r.failing), String(r.neverInvoked)]);
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i]!.length)));
  const fmt = (cells: string[]) => cells.map((c, i) => (i === 0 ? c.padEnd(widths[i]!) : c.padStart(widths[i]!))).join("  ");
  lines.push(fmt(head));
  lines.push(widths.map((w) => "-".repeat(w)).join("  "));
  for (const b of body) lines.push(fmt(b));
  lines.push("");

  if (report.failing.length) {
    lines.push(`FAILING EVALS (${report.failing.length}):`);
    for (const f of report.failing) {
      const lr = f.lastRun;
      lines.push(`  ✗ ${f.id}  ${f.path ?? ""}  ${f.specs.join(", ")}${lr ? `  status=${lr.status}${lr.passRate !== undefined ? ` passRate=${Math.round(lr.passRate * 100)}%` : ""}${lr.runId ? ` run=${lr.runId}` : ""}` : ""}`);
    }
    lines.push("");
  }
  lines.push(`UNCOVERED (${report.uncovered.length}):`);
  if (report.uncovered.length) for (const u of report.uncovered) lines.push(`  - ${u.id}  ${u.path ?? "(inline)"}${u.invocations ? `  ran ${u.invocations}×` : ""}`);
  else lines.push("  none");
  lines.push("");
  if (report.neverInvoked.length) {
    lines.push(`DECLARED BUT NEVER INVOKED (${report.neverInvoked.length}):`);
    for (const e of report.neverInvoked) lines.push(`  - ${e.from} --${e.kind}--> ${e.to}`);
    lines.push("");
  }
  if (report.undeclaredCalls.length) {
    lines.push(`UNDECLARED RUNTIME CALLS (${report.undeclaredCalls.length}):`);
    for (const e of report.undeclaredCalls) lines.push(`  - ${e.from} --${e.kind}--> ${e.to}`);
    lines.push("");
  }
  if (report.unmatched.length) {
    lines.push(`UNMATCHED NAMES FROM RUNS (${report.unmatched.length}):`);
    for (const u of report.unmatched) lines.push(`  - ${u.kind ? `${u.kind} ` : ""}${u.name}${u.invocations !== undefined ? ` (${u.invocations}×)` : ""}`);
    lines.push("");
  }
  return lines.join("\n");
}

const mdCell = (s: string): string => s.replace(/\|/g, "\\|");

function formatMarkdown(report: CoverageReport, by: CoverageGroupBy): string {
  const t = report.totals;
  const lines: string[] = [];
  lines.push(`## Eval coverage — ${t.covered} / ${t.total} (${pctStr(t.percent)})`);
  lines.push("");
  if (report.hasOverlay) lines.push(`Window: ${windowLine(report)}. Kinds: ${report.kinds.join(", ")}.`);
  else lines.push(`> ⚠️ **${NO_OVERLAY_NOTE}**`);
  lines.push("");
  const badges = [
    `**failing:** ${t.failing}`,
    `**never-invoked:** ${t.neverInvoked}`,
    `**undeclared calls:** ${report.undeclaredCalls.length}`,
    `**unmatched names:** ${report.unmatched.length}`,
  ];
  lines.push(badges.join(" · "));
  lines.push("");
  lines.push(`| ${by} | total | covered | % | failing | never-invoked |`);
  lines.push("|---|---:|---:|---:|---:|---:|");
  for (const r of rowsFor(report, by)) lines.push(`| ${mdCell(r.key)} | ${r.total} | ${r.covered} | ${pctStr(r.percent)} | ${r.failing} | ${r.neverInvoked} |`);
  lines.push("");

  if (report.failing.length) {
    lines.push(`### ❌ Failing evals (${report.failing.length})`);
    lines.push("");
    lines.push("| node | spec | status | pass rate | run | path |");
    lines.push("|---|---|---|---:|---|---|");
    for (const f of report.failing) {
      const lr = f.lastRun;
      lines.push(`| \`${f.id}\` | ${f.specs.map((s) => `\`${s}\``).join(", ")} | ${lr?.status ?? ""} | ${lr?.passRate !== undefined ? `${Math.round(lr.passRate * 100)}%` : ""} | ${lr?.runId ?? ""} | ${f.path ? `\`${f.path}\`` : ""} |`);
    }
    lines.push("");
  }

  lines.push(`### Uncovered (${report.uncovered.length})`);
  lines.push("");
  if (report.uncovered.length) {
    lines.push("| node | kind | group | invocations | path |");
    lines.push("|---|---|---|---:|---|");
    for (const u of report.uncovered) lines.push(`| \`${u.id}\` | ${u.kind} | ${u.group ?? ""} | ${u.invocations ?? 0} | ${u.path ? `\`${u.path}\`` : "_inline_"} |`);
  } else lines.push("_none — every " + report.kinds.join("/") + " has at least one eval spec_");
  lines.push("");

  if (report.neverInvoked.length) {
    lines.push(`### ⚠️ Declared but never invoked (${report.neverInvoked.length})`);
    lines.push("");
    for (const e of report.neverInvoked) lines.push(`- \`${e.from}\` —${e.kind}→ \`${e.to}\``);
    lines.push("");
  }
  if (report.undeclaredCalls.length) {
    lines.push(`### ⚠️ Undeclared runtime calls — hidden coupling (${report.undeclaredCalls.length})`);
    lines.push("");
    for (const e of report.undeclaredCalls) lines.push(`- \`${e.from}\` —${e.kind}→ \`${e.to}\` — ${e.message}`);
    lines.push("");
  }
  if (report.unmatched.length) {
    lines.push(`### ⚠️ Names seen in runs that match no node (${report.unmatched.length})`);
    lines.push("");
    for (const u of report.unmatched) lines.push(`- ${u.kind ? `${u.kind} ` : ""}\`${u.name}\`${u.invocations !== undefined ? ` (${u.invocations}×)` : ""}`);
    lines.push("");
  }
  return lines.join("\n");
}

export function formatCoverage(report: CoverageReport, format: CoverageFormat, by: CoverageGroupBy = "group"): string {
  switch (format) {
    case "json":
      return JSON.stringify(report, null, 2) + "\n";
    case "md":
      return formatMarkdown(report, by);
    case "table":
      return formatTable(report, by);
    default: {
      const never: never = format;
      throw new Error(`unknown coverage format ${String(never)} (expected table|md|json)`);
    }
  }
}
