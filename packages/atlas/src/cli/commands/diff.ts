import path from "node:path";
import { readFile } from "node:fs/promises";
import { diffGraphs, formatDiff } from "../../core/diff.js";
import type { AtlasGraph } from "../../core/model.js";
import type { RegisterCommand } from "../shared.js";

async function readGraph(file: string): Promise<AtlasGraph> {
  const abs = path.resolve(file);
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(abs, "utf8"));
  } catch (err) {
    throw new Error(`cannot read graph ${abs}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const g = parsed as Partial<AtlasGraph> | null;
  if (!g || g.version !== 1 || !Array.isArray(g.nodes) || !Array.isArray(g.edges) || !Array.isArray(g.issues)) {
    throw new Error(`${abs} is not an atlas graph (expected version 1 with nodes/edges/issues)`);
  }
  return g as AtlasGraph;
}

export const register: RegisterCommand = (program) => {
  program
    .command("diff")
    .description("compare two graph.json snapshots (report only — exit code is always 0)")
    .argument("<a.json>", "older graph")
    .argument("<b.json>", "newer graph")
    .option("--json", "print the GraphDiff as JSON")
    .action(async (a: string, b: string, opts: { json?: boolean }) => {
      const [before, after] = await Promise.all([readGraph(a), readGraph(b)]);
      const d = diffGraphs(before, after);
      if (opts.json) process.stdout.write(JSON.stringify(d, null, 2) + "\n");
      else console.log(formatDiff(d));
    });
};
