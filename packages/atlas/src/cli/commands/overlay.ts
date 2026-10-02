import path from "node:path";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { loadConfig } from "../../config.js";
import { buildGraph } from "../../core/graph.js";
import type { AtlasGraph, NodeKind, RuntimeOverlay } from "../../core/model.js";
import { applyOverlay, assertRuntimeOverlay, DEFAULT_COVERAGE_KINDS } from "../../core/overlay.js";
import { coverageReport } from "../../core/coverage.js";
import type { RegisterCommand } from "../shared.js";

/*
 * `atlas overlay <graph.json> <atlas-runtime.json> [--out graph.json]` — lays agent-eval runtime + eval data over a
 * static graph, writes the enriched graph and prints what the architect should look at first.
 * The graph/runtime loaders below are shared with `atlas coverage` (src/cli/commands/coverage.ts).
 */

const isErrno = (err: unknown, code: string): boolean => typeof err === "object" && err !== null && (err as { code?: string }).code === code;

async function readJson(file: string, what: string): Promise<unknown> {
  const abs = path.resolve(file);
  let text: string;
  try {
    text = await readFile(abs, "utf8");
  } catch (err) {
    if (isErrno(err, "ENOENT")) throw new Error(`${what} ${file}: no such file`);
    if (isErrno(err, "EISDIR")) throw new Error(`${what} ${file}: is a directory, expected a JSON file`);
    throw err;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (err) {
    throw new Error(`${what} ${file}: invalid JSON (${err instanceof Error ? err.message : String(err)})`);
  }
}

/** Reads a graph.json written by `atlas scan` / `atlas enrich` / `atlas overlay`. */
export async function readGraphFile(file: string): Promise<AtlasGraph> {
  const raw = (await readJson(file, "graph")) as Partial<AtlasGraph> | null;
  if (!raw || raw.version !== 1 || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges) || !Array.isArray(raw.issues) || typeof raw.meta !== "object" || raw.meta === null) {
    throw new Error(`${file} is not an atlas graph (expected {version: 1, nodes, edges, issues, meta} as written by \`atlas scan --out\`)`);
  }
  return raw as AtlasGraph;
}

/** `<dir>` → scan; `<file>.json` → graph from disk. Mirrors `atlas render`'s target handling. */
export async function loadGraphTarget(target: string, configPath?: string): Promise<AtlasGraph> {
  const abs = path.resolve(target);
  let st;
  try {
    st = await stat(abs);
  } catch (err) {
    if (isErrno(err, "ENOENT")) throw new Error(`${target}: no such file or directory`);
    throw err;
  }
  if (st.isFile()) {
    if (!/\.json$/i.test(abs)) throw new Error(`${target} is a file but not *.json — pass a project directory or a graph.json`);
    return readGraphFile(abs);
  }
  const config = await loadConfig(abs, configPath);
  return buildGraph(abs, config);
}

/** Reads and validates an atlas-runtime.json (contract in docs/tasks/overlay-coverage.md). */
export async function readRuntimeFile(file: string): Promise<RuntimeOverlay> {
  return assertRuntimeOverlay(await readJson(file, "runtime overlay"), file);
}

const VALID_KINDS: ReadonlySet<string> = new Set<NodeKind>(["agent", "skill", "command", "script", "plugin", "state-file", "file", "mcp-server", "instruction-file", "external"]);

/** `--kinds agent,skill` → NodeKind[]; rejects typos loudly instead of silently reporting 0 nodes. */
export function parseCoverageKinds(csv?: string): NodeKind[] | undefined {
  if (csv === undefined) return undefined;
  const kinds = csv
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const bad = kinds.filter((k) => !VALID_KINDS.has(k));
  if (bad.length) throw new Error(`--kinds: unknown node kind(s) ${bad.join(", ")} (valid: ${[...VALID_KINDS].join(", ")})`);
  return kinds.length ? (kinds as NodeKind[]) : undefined;
}

const pct = (covered: number, total: number): string => (total === 0 ? "n/a" : `${Math.round((covered / total) * 1000) / 10}%`);

/** Short, decision-oriented summary printed after `atlas overlay`. */
export function overlaySummary(graph: AtlasGraph): string {
  const rt = graph.meta.runtime;
  if (!rt) return "no overlay applied";
  const report = coverageReport(graph);
  const count = (rule: string, severity?: string) => graph.issues.filter((i) => i.rule === rule && (severity === undefined || i.severity === severity)).length;
  const w = rt.window;
  const lines = [
    `runtime:  ${rt.source}, ${w.runs} run${w.runs === 1 ? "" : "s"}${w.branch ? ` on ${w.branch}` : ""}${w.from || w.to ? ` (${(w.from ?? "…").slice(0, 10)} → ${(w.to ?? "…").slice(0, 10)})` : ""}`,
    `coverage: ${rt.coverage.covered} / ${rt.coverage.total} (${pct(rt.coverage.covered, rt.coverage.total)}) of ${rt.coverage.kinds.join("+")}${rt.coverage.stub ? ` (+${rt.coverage.stub} stub)` : ""}${rt.coverage.indirect ? ` (+${rt.coverage.indirect} indirect)` : ""}  ${Object.entries(rt.coverage.byKind)
      .map(([k, c]) => `${k}=${c.covered}/${c.total}${c.stub ? `+${c.stub}s` : ""}${c.indirect ? `+${c.indirect}i` : ""}`)
      .join("  ")}`,
    `failing evals:          ${count("eval-failing")}${report.failing.length ? `   ← ${report.failing.map((f) => f.id).join(", ")}` : ""}`,
    `uncovered:              ${count("no-eval-coverage")}${report.uncovered.length ? `   ← ${report.uncovered.slice(0, 5).map((u) => u.id).join(", ")}${report.uncovered.length > 5 ? ", …" : ""}` : ""}`,
    `indirect only:          ${count("eval-coverage-indirect")}${report.indirect.length ? `   ← ${report.indirect.slice(0, 5).map((u) => u.id).join(", ")}${report.indirect.length > 5 ? ", …" : ""}   (expected by another spec, no spec of its own)` : ""}`,
    `stub only:              ${count("eval-coverage-stub")}${report.stub.length ? `   ← ${report.stub.slice(0, 5).map((u) => u.id).join(", ")}${report.stub.length > 5 ? ", …" : ""}   (smoke stub, not a real scenario — not counted as covered)` : ""}`,
    `undeclared calls:       ${count("runtime-undeclared-call")}${report.undeclaredCalls.length ? `   ← ${report.undeclaredCalls.map((e) => `${e.from} → ${e.to}`).join(", ")}` : ""}`,
    `declared never invoked: ${count("declared-never-invoked", "warning")} (${count("declared-never-invoked", "info")} without data)`,
    `unmatched names:        ${count("runtime-unmatched-name")}${rt.unmatched.length ? `   ← ${rt.unmatched.map((u) => u.name).join(", ")}` : ""}`,
  ];
  if (w.runs === 0) lines.push("note:     the window has 0 runs — runtime findings are all 'no data', only eval coverage is meaningful");
  return lines.join("\n");
}

export const register: RegisterCommand = (program) => {
  program
    .command("overlay")
    .description("lay agent-eval runtime + eval coverage (atlas-runtime.json) over a graph.json; writes the enriched graph")
    .argument("<graph.json>", "graph written by `atlas scan --out` (or `atlas enrich`)")
    .argument("<atlas-runtime.json>", "runtime overlay written by `agent-eval export-atlas --out`")
    .option("-o, --out <path>", "where to write the enriched graph (default: overwrite <graph.json>)")
    .option("--kinds <a,b>", `node kinds that must have eval coverage (default: ${DEFAULT_COVERAGE_KINDS.join(",")})`)
    .option("--json", "print the enriched graph to stdout instead of the summary (still writes --out when given)")
    .action(async (graphFile: string, runtimeFile: string, opts: { out?: string; kinds?: string; json?: boolean }) => {
      const coverageKinds = parseCoverageKinds(opts.kinds);
      const [graph, runtime] = await Promise.all([readGraphFile(graphFile), readRuntimeFile(runtimeFile)]);
      const out = applyOverlay(graph, runtime, coverageKinds ? { coverageKinds } : {});
      const target = path.resolve(opts.out ?? graphFile);
      const st = await stat(target).catch(() => undefined);
      if (st?.isDirectory()) throw new Error(`${target} is a directory; --out must be a file path`);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, JSON.stringify(out, null, 2) + "\n", "utf8");
      if (opts.json) {
        process.stdout.write(JSON.stringify(out, null, 2) + "\n");
        return;
      }
      console.log(`project:  ${out.projectRoot}`);
      console.log(`written:  ${target}`);
      console.log(overlaySummary(out));
    });
};
