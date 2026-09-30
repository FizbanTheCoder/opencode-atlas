import path from "node:path";
import { loadConfig } from "../../config.js";
import { diffGraphs } from "../../core/diff.js";
import type { AtlasGraph } from "../../core/model.js";
import { listRenderers, renderToDisk, type RenderOptions } from "../../render/index.js";
import { watchProject } from "../../watch/watcher.js";
import type { RegisterCommand } from "../shared.js";

interface WatchCliOptions {
  format: string;
  out: string;
  config?: string;
  groups?: string;
  kinds?: string;
  onlyIssues?: boolean;
  llm: boolean;
  debounce: string;
  polling?: boolean;
}

const list = (s: string | undefined): string[] => (s ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const clock = (): string => new Date().toTimeString().slice(0, 8);

export const register: RegisterCommand = (program) => {
  program
    .command("watch")
    .description("rescan and rerender on every change to the project's OpenCode files (Ctrl+C to stop)")
    .argument("<dir>", "project directory")
    .requiredOption("-f, --format <format>", `output format: ${listRenderers().map((r) => r.format).join("|")}`)
    .requiredOption("-o, --out <path>", "output file (or directory for multi-file formats)")
    .option("-c, --config <file>", "atlas.config.{ts,js,mjs,json}")
    .option("--groups <a,b>", "only these groups")
    .option("--kinds <a,b>", "only these node kinds")
    .option("--only-issues", "only nodes with lint issues (plus neighbours)")
    .option("--no-llm", "drop edges with source \"llm\"")
    .option("--debounce <ms>", "quiet period before a rescan", "300")
    .option("--polling", "poll the file system instead of using native events")
    .action(async (dir: string, opts: WatchCliOptions) => {
      const root = path.resolve(dir);
      const debounceMs = Number.parseInt(opts.debounce, 10);
      if (!Number.isFinite(debounceMs) || debounceMs < 0) throw new Error(`--debounce must be a non-negative number of milliseconds, got "${opts.debounce}"`);
      const renderOptions: RenderOptions = {
        out: path.resolve(opts.out),
        includeLlm: opts.llm,
        groups: list(opts.groups),
        kinds: list(opts.kinds),
        onlyIssues: opts.onlyIssues ?? false,
      };
      const config = await loadConfig(root, opts.config);
      const watcher = await watchProject(root, { debounceMs, config, ...(opts.polling ? { usePolling: true } : {}) });

      let previous: AtlasGraph | undefined;
      let chain: Promise<void> = Promise.resolve();
      const render = async (graph: AtlasGraph): Promise<void> => {
        try {
          const { written, note } = await renderToDisk(graph, opts.format, renderOptions);
          const target = written.length === 1 ? written[0]! : renderOptions.out;
          const stats = previous
            ? (() => {
                const d = diffGraphs(previous, graph);
                return `+${d.addedNodes.length}/-${d.removedNodes.length} nodes, +${d.addedEdges.length}/-${d.removedEdges.length} edges vs previous`;
              })()
            : `${graph.nodes.length} nodes, ${graph.edges.length} edges`;
          console.log(`${clock()}  ${previous ? "rerendered" : "rendered"} ${opts.format} → ${target}  (${stats})${note ? `  ${note}` : ""}`);
          previous = graph;
        } catch (err) {
          console.error(`${clock()}  render failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      };

      watcher.on("graph", (graph, changedPaths) => {
        if (changedPaths.length) console.log(`${clock()}  changed: ${changedPaths.join(", ")}`);
        chain = chain.then(() => render(graph));
      });
      watcher.on("error", (err) => console.error(`${clock()}  scan failed: ${err.message}`));
      console.log(`watching ${root}  (debounce ${debounceMs} ms, Ctrl+C to stop)`);

      let closing = false;
      const stop = (): void => {
        if (closing) return;
        closing = true;
        void (async () => {
          await watcher.close();
          await chain;
          process.exit(0);
        })();
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
};
