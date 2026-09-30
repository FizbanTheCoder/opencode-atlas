import path from "node:path";
import { readdir, readFile, stat } from "node:fs/promises";
import { loadConfig } from "../../config.js";
import { buildGraph } from "../../core/graph.js";
import type { AtlasGraph } from "../../core/model.js";
import { getRenderer, listRenderers, renderToDisk } from "../../render/index.js";
import { filterGraph } from "../../render/json.js";
import type { D2RenderOptions } from "../../render/d2.js";
import type { MermaidRenderOptions } from "../../render/mermaid.js";
import type { RegisterCommand } from "../shared.js";

interface RenderCliOptions {
  format: string;
  out?: string;
  config?: string;
  groups?: string;
  kinds?: string;
  onlyIssues?: boolean;
  /** commander: `--no-llm` → false, default true */
  llm: boolean;
  force?: boolean;
  fence?: boolean;
  /** commander: `--no-svg` → false, default true */
  svg: boolean;
}

const csv = (v?: string): string[] => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : []);

const isErrno = (err: unknown, code: string): boolean => typeof err === "object" && err !== null && (err as { code?: string }).code === code;

/** `<dir>` → scan; `<file>.json` → graph from disk (the way an S3-enriched graph reaches the renderers). */
async function loadTarget(target: string, configPath?: string): Promise<AtlasGraph> {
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
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(abs, "utf8"));
    } catch (err) {
      throw new Error(`${target}: invalid JSON (${err instanceof Error ? err.message : String(err)})`);
    }
    const g = raw as Partial<AtlasGraph> | null;
    if (!g || g.version !== 1 || !Array.isArray(g.nodes) || !Array.isArray(g.edges) || !Array.isArray(g.issues) || typeof g.meta !== "object") {
      throw new Error(`${target} is not an atlas graph (expected {version: 1, nodes, edges, issues, meta} as written by \`atlas scan\`)`);
    }
    return g as AtlasGraph;
  }
  const config = await loadConfig(abs, configPath);
  return buildGraph(abs, config);
}

/** true when `dir` exists and has entries; false when it does not exist; throws when it is a file. */
async function isNonEmptyDir(dir: string): Promise<boolean> {
  try {
    return (await readdir(dir)).length > 0;
  } catch (err) {
    if (isErrno(err, "ENOENT")) return false;
    if (isErrno(err, "ENOTDIR")) throw new Error(`${dir} exists and is not a directory`);
    throw err;
  }
}

export const register: RegisterCommand = (program) => {
  const formats = listRenderers()
    .map((r) => r.format)
    .join("|");
  program
    .command("render")
    .description("render the graph of a project (or a graph.json) as d2, mermaid, obsidian vault or filtered json")
    .argument("<target>", "project directory, or a graph.json written by `atlas scan` / `atlas enrich`")
    .requiredOption("-f, --format <format>", formats)
    .option("-o, --out <path>", "output file (d2, mermaid, json) or directory (obsidian); omitted → single-file formats go to stdout")
    .option("-c, --config <file>", "atlas.config.{ts,js,mjs,json} (only when <target> is a directory)")
    .option("--groups <a,b>", "only nodes of these groups")
    .option("--kinds <a,b>", "only nodes of these kinds (agent, skill, command, script, plugin, state-file, file, mcp-server, instruction-file, external)")
    .option("--only-issues", "only nodes with lint issues plus their direct neighbours")
    .option("--no-llm", 'drop edges with source "llm"')
    .option("--force", "obsidian: write into an existing non-empty directory")
    .option("--fence", "mermaid: wrap the output in a ```mermaid fence")
    .option("--no-svg", "d2: do not render .svg even if the d2 binary is on PATH")
    .action(async (target: string, opts: RenderCliOptions) => {
      const renderer = getRenderer(opts.format);
      const graph = await loadTarget(target, opts.config);
      const base: Omit<D2RenderOptions & MermaidRenderOptions, "out"> = {
        includeLlm: opts.llm,
        groups: csv(opts.groups),
        kinds: csv(opts.kinds),
        onlyIssues: opts.onlyIssues === true,
        fence: opts.fence === true,
        svg: opts.svg,
      };
      const filtered = filterGraph(graph, { out: "", ...base });

      if (opts.out === undefined) {
        if (renderer.outputKind === "dir") throw new Error(`--out <dir> is required for --format ${renderer.format}`);
        const stdoutOptions: D2RenderOptions = { ...base, out: `atlas.${renderer.format}`, svg: false };
        const result = await renderer.render(graph, stdoutOptions);
        process.stdout.write(result.files[0]?.content ?? "");
        return;
      }

      const out = path.resolve(opts.out);
      if (renderer.outputKind === "dir") {
        if (!opts.force && (await isNonEmptyDir(out))) throw new Error(`${out} exists and is not empty — pass --force to write into it anyway`);
      } else {
        const st = await stat(out).catch(() => undefined);
        if (st?.isDirectory()) throw new Error(`${out} is a directory; --out must be a file path for --format ${renderer.format}`);
      }

      const { written, note } = await renderToDisk(graph, renderer.format, { ...base, out });
      console.log(`format:   ${renderer.format}`);
      console.log(`project:  ${graph.projectRoot}`);
      console.log(`nodes:    ${filtered.nodes.length} / ${graph.nodes.length}    edges: ${filtered.edges.length} / ${graph.edges.length}    issues: ${filtered.issues.length} / ${graph.issues.length}`);
      console.log(`written:  ${written.length} file(s) → ${renderer.outputKind === "dir" ? out : written.join(", ")}`);
      if (note) console.log(`note:     ${note}`);
    });
};
