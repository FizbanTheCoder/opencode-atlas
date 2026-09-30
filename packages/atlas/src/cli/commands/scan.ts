import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { loadConfig } from "../../config.js";
import { buildGraph } from "../../core/graph.js";
import { summarize, type RegisterCommand } from "../shared.js";

export const register: RegisterCommand = (program) => {
  program
    .command("scan")
    .description("scan a project and write graph.json")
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
};
