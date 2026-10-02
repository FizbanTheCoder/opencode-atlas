import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { coverageReport, formatCoverage, type CoverageFormat, type CoverageGroupBy } from "../../core/coverage.js";
import { applyOverlay } from "../../core/overlay.js";
import type { RegisterCommand } from "../shared.js";
import { loadGraphTarget, parseCoverageKinds, readRuntimeFile } from "./overlay.js";

/*
 * `atlas coverage <graph.json|dir> [--runtime atlas-runtime.json] [--format table|md|json] [--by group|kind]`
 * Eval-coverage report per group / kind + the lists an architect acts on (uncovered, indirect-only, failing,
 * never-invoked, undeclared). Exit code 1 when any eval is failing — usable as a PR gate.
 */

const FORMATS: readonly CoverageFormat[] = ["table", "md", "json"];
const GROUP_BYS: readonly CoverageGroupBy[] = ["group", "kind"];

interface CoverageCliOptions {
  runtime?: string;
  format: string;
  by: string;
  kinds?: string;
  out?: string;
  config?: string;
  /** commander `--no-exit-code` → false; default true */
  exitCode: boolean;
}

export const register: RegisterCommand = (program) => {
  program
    .command("coverage")
    .description("eval-coverage report from an overlaid graph.json (or a project dir + --runtime); exit code 1 when an eval is failing")
    .argument("<target>", "graph.json written by `atlas overlay` (or by `atlas scan` when --runtime is given), or a project directory")
    .option("-r, --runtime <file>", "atlas-runtime.json to apply before reporting (required when <target> has no overlay yet)")
    .option("-f, --format <format>", FORMATS.join("|"), "table")
    .option("--by <dimension>", GROUP_BYS.join("|"), "group")
    .option("--kinds <a,b>", "node kinds counted towards coverage (default: kinds recorded by `atlas overlay`, else agent,command,skill)")
    .option("-o, --out <path>", "write the report to a file instead of stdout")
    .option("-c, --config <file>", "atlas.config.{ts,js,mjs,json} (only when <target> is a directory)")
    .option("--no-exit-code", "always exit 0, even with failing evals (report only)")
    .action(async (target: string, opts: CoverageCliOptions) => {
      if (!FORMATS.includes(opts.format as CoverageFormat)) throw new Error(`--format: unknown format "${opts.format}" (expected ${FORMATS.join("|")})`);
      if (!GROUP_BYS.includes(opts.by as CoverageGroupBy)) throw new Error(`--by: unknown dimension "${opts.by}" (expected ${GROUP_BYS.join("|")})`);
      const kinds = parseCoverageKinds(opts.kinds);

      let graph = await loadGraphTarget(target, opts.config);
      if (opts.runtime) {
        const runtime = await readRuntimeFile(opts.runtime);
        graph = applyOverlay(graph, runtime, kinds ? { coverageKinds: kinds } : {});
      }
      const report = coverageReport(graph, kinds ? { kinds } : {});
      const text = formatCoverage(report, opts.format as CoverageFormat, opts.by as CoverageGroupBy);

      if (opts.out) {
        const abs = path.resolve(opts.out);
        await mkdir(path.dirname(abs), { recursive: true });
        await writeFile(abs, text, "utf8");
        console.log(`written:  ${abs}`);
        console.log(`coverage: ${report.totals.covered} / ${report.totals.total} own${report.totals.stub ? ` (+${report.totals.stub} stub)` : ""}${report.totals.indirect ? ` (+${report.totals.indirect} indirect)` : ""}   uncovered: ${report.totals.uncovered}   failing: ${report.totals.failing}${report.hasOverlay ? "" : "   (NO RUNTIME OVERLAY)"}`);
      } else {
        process.stdout.write(text.endsWith("\n") ? text : text + "\n");
      }
      if (!report.hasOverlay && opts.format !== "json") console.error("warning: no runtime overlay on this graph — pass --runtime <atlas-runtime.json> or run `atlas overlay` first");
      if (opts.exitCode && report.failing.length > 0) process.exitCode = 1;
    });
};
