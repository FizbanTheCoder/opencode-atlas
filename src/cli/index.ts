import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { Command } from "commander";
import { loadConfig } from "../config.js";
import { buildGraph } from "../core/graph.js";
import type { AtlasGraph, LintIssue } from "../core/model.js";

const program = new Command();
program.name("atlas").description("OpenCode configuration atlas — scan, graph and lint .opencode/ projects").version("0.1.0");

function summarize(graph: AtlasGraph): string {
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

function formatIssue(i: LintIssue): string {
  const sev = i.severity.toUpperCase().padEnd(7);
  const loc = i.path ? `${i.path}${i.line ? `:${i.line}` : ""}` : (i.nodeId ?? "");
  return `${sev} ${i.rule.padEnd(34)} ${loc}\n        ${i.message}`;
}

program
  .command("scan")
  .argument("<dir>", "project directory containing .opencode/ and/or opencode.json")
  .option("-o, --out <file>", "write graph JSON here", "graph.json")
  .option("-c, --config <file>", "atlas.config.{ts,js,mjs,json}")
  .option("--stdout", "print the graph JSON to stdout instead of writing a file")
  .action(async (dir: string, opts: { out: string; config?: string; stdout?: boolean }) => {
    const root = path.resolve(dir);
    const config = await loadConfig(root, opts.config);
    const graph = await buildGraph(root, config);
    const json = JSON.stringify(graph, null, 2);
    if (opts.stdout) {
      process.stdout.write(json + "\n");
      return;
    }
    const out = path.resolve(opts.out);
    await mkdir(path.dirname(out), { recursive: true });
    await writeFile(out, json + "\n", "utf8");
    console.log(summarize(graph));
    console.log(`graph:    ${out}`);
  });

program
  .command("lint")
  .argument("<dir>", "project directory")
  .option("-c, --config <file>", "atlas.config.{ts,js,mjs,json}")
  .option("--json", "print issues as JSON")
  .option("--min-severity <level>", "error|warning|info", "info")
  .action(async (dir: string, opts: { config?: string; json?: boolean; minSeverity: string }) => {
    const root = path.resolve(dir);
    const config = await loadConfig(root, opts.config);
    const graph = await buildGraph(root, config);
    const rank: Record<string, number> = { error: 0, warning: 1, info: 2 };
    const max = rank[opts.minSeverity] ?? 2;
    const issues = graph.issues.filter((i) => rank[i.severity]! <= max);
    if (opts.json) {
      process.stdout.write(JSON.stringify(issues, null, 2) + "\n");
    } else {
      for (const i of issues) console.log(formatIssue(i));
      console.log("");
      console.log(summarize(graph));
    }
    if (issues.some((i) => i.severity === "error")) process.exitCode = 1;
  });

program.parseAsync(process.argv).catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 2;
});
