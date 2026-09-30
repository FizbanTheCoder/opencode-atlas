import path from "node:path";
import { loadConfig } from "../../config.js";
import { buildGraph } from "../../core/graph.js";
import { formatIssue, summarize, type RegisterCommand } from "../shared.js";

export const register: RegisterCommand = (program) => {
  program
    .command("lint")
    .description("scan a project and print lint issues (exit code 1 on errors)")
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
};
