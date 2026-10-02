// @vitest-environment jsdom
/**
 * Renders are validated by the real tools, not only by snapshots (S14): the Mermaid parser (mermaid + jsdom), the d2
 * compiler (skipped when `d2` is not installed) and an Obsidian-vault check (frontmatter parses, wikilinks resolve,
 * file names are legal on Windows). Run on the small fixtures (with and without runtime overlay, incl. the stub /
 * indirect / failing states) and on the bundled gauge-wizard + synthetic projects.
 */
import path from "node:path";
import os from "node:os";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mermaid from "mermaid";
import { parse as parseYaml } from "yaml";
import type { AtlasGraph, RuntimeOverlay } from "../src/core/model.js";
import { applyOverlay } from "../src/core/overlay.js";
import { buildGraph } from "../src/core/graph.js";
import { loadConfig } from "../src/config.js";
import { getRenderer } from "../src/render/index.js";
import { renderD2 } from "../src/render/d2.js";
import { renderMermaid } from "../src/render/mermaid.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const load = <T>(name: string): T => JSON.parse(readFileSync(path.join(here, "fixtures", name), "utf8")) as T;
const small = load<AtlasGraph>("graph.small.json");
const runtime = load<RuntimeOverlay>("runtime.small.json");

const graphs: Array<[string, AtlasGraph]> = [];
/** Option variants every renderer must survive: the full graph, no LLM edges, only nodes with issues, a kind filter. */
const variants: Array<[string, Partial<{ includeLlm: boolean; onlyIssues: boolean; kinds: string[] }>]> = [
  ["full", {}],
  ["no-llm", { includeLlm: false }],
  ["only-issues", { onlyIssues: true }],
  ["agents+skills", { kinds: ["agent", "skill"] }],
];
const tmp = mkdtempSync(path.join(os.tmpdir(), "atlas-validate-"));

beforeAll(async () => {
  graphs.push(["small", small], ["small+overlay", applyOverlay(small, runtime)]);
  for (const name of ["gauge-wizard", "synthetic"]) {
    const root = path.join(here, "..", "fixtures", name);
    if (!existsSync(root)) continue;
    const g = await buildGraph(root, await loadConfig(root));
    graphs.push([name, g]);
  }
  // Extra real projects (read-only scan): ATLAS_VALIDATE_EXTRA="C:/path/a;C:/path/b" — e.g. a client repo, not stored in this repo.
  for (const root of (process.env["ATLAS_VALIDATE_EXTRA"] ?? "").split(";").map((r) => r.trim()).filter(Boolean)) {
    graphs.push([path.basename(root), await buildGraph(root, await loadConfig(root))]);
  }
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });
}, 60_000);

afterAll(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe("mermaid output is accepted by the Mermaid parser", () => {
  it("parses every graph, with and without overlay, for every option variant", async () => {
    expect(graphs.length).toBeGreaterThanOrEqual(2);
    for (const [name, g] of graphs) {
      for (const [variant, opts] of variants) {
        const text = renderMermaid(g, { out: "atlas.mmd", ...opts });
        const parsed = await mermaid.parse(text);
        expect(parsed, `${name} / ${variant}`).toMatchObject({ diagramType: "flowchart-v2" });
      }
    }
  }, 120_000);
});

function hasD2(): boolean {
  const r = spawnSync("d2", ["--version"], { encoding: "utf8", shell: process.platform === "win32" });
  return r.status === 0;
}

// REQUIRE_D2=1 (set in CI where d2 is installed) turns "d2 missing" into a failure instead of a silent skip.
describe.skipIf(!hasD2() && !process.env["REQUIRE_D2"])("d2 output compiles to SVG with the real d2 binary", () => {
  it("compiles every graph, with and without overlay, for every option variant", () => {
    for (const [name, g] of graphs) {
      for (const [variant, opts] of variants) {
        const base = `${name.replace(/\W+/g, "_")}-${variant.replace(/\W+/g, "_")}`;
        const src = path.join(tmp, `${base}.d2`);
        const out = path.join(tmp, `${base}.svg`);
        writeFileSync(src, renderD2(g, { out: src, ...opts }), "utf8");
        const r = spawnSync("d2", [src, out], { encoding: "utf8", shell: process.platform === "win32", timeout: 120_000 });
        expect(r.status, `${name} / ${variant}: ${r.stderr}`).toBe(0);
        const svg = readFileSync(out, "utf8");
        expect(svg.includes("<svg"), `${name} / ${variant}`).toBe(true);
      }
    }
  }, 600_000);
});

describe("d2 text escaping", () => {
  it("escapes `$` in labels and tooltips (d2 reads a bare $ as a substitution) — independent of the d2 binary", () => {
    const g: AtlasGraph = {
      ...small,
      nodes: small.nodes.map((n) => (n.kind === "command" ? { ...n, summary: "Deploy for environment $1 and ${ARGUMENTS} with \"quotes\"" } : n)),
    };
    const text = renderD2(g, { out: "x.d2" });
    expect(text).toContain("environment \\$1 and \\${ARGUMENTS} with \\\"quotes\\\"");
    expect(text).not.toMatch(/[^\\]\$\{/);
    expect(text).not.toMatch(/"[^"\n]*[^\\]\$1/);
  });
});

describe("obsidian vault is consistent (frontmatter, wikilinks, file names)", () => {
  const ILLEGAL_WINDOWS = /[<>:"|?*\u0000-\u001f]/;

  it("every note has parseable frontmatter, every wikilink resolves, names are legal", async () => {
    for (const [name, g] of graphs) {
      const result = await getRenderer("obsidian").render(g, { out: path.join(tmp, "vault") } as never);
      const files = result.files;
      const paths = new Set(files.map((f) => f.path.replace(/\\/g, "/")));
      expect(paths.size, `${name}: duplicate paths`).toBe(files.length);
      const byLower = new Set([...paths].map((p) => p.toLowerCase()));
      expect(byLower.size, `${name}: paths that differ only by case collide on Windows/macOS`).toBe(paths.size);
      // Obsidian resolves [[a/b/c]] by full vault path (with or without .md) or by unique file name
      const resolvable = new Set<string>();
      for (const p of paths) {
        resolvable.add(p.replace(/\.md$/, ""));
        resolvable.add(p.replace(/\.md$/, "").split("/").pop()!);
      }
      const broken: string[] = [];
      for (const f of files) {
        const p = f.path.replace(/\\/g, "/");
        for (const seg of p.split("/")) expect(ILLEGAL_WINDOWS.test(seg), `${name}: illegal file name ${p}`).toBe(false);
        if (!p.endsWith(".md")) continue;
        const text = f.content;
        if (text.startsWith("---\n")) {
          const end = text.indexOf("\n---", 4);
          expect(end, `${name}: unterminated frontmatter in ${p}`).toBeGreaterThan(0);
          const fm = parseYaml(text.slice(4, end)) as Record<string, unknown>;
          expect(fm && typeof fm === "object", `${name}: frontmatter of ${p} is not a mapping`).toBe(true);
          if (typeof fm["eval_coverage"] === "string") expect(["covered", "stub", "indirect", "uncovered", "failing"], `${name}: ${p}`).toContain(fm["eval_coverage"]);
        }
        for (const m of text.matchAll(/\[\[([^\]\n]+)\]\]/g)) {
          const target = m[1]!.split("|")[0]!.split("#")[0]!.trim();
          if (target && !resolvable.has(target)) broken.push(`${p} -> [[${target}]]`);
        }
      }
      expect(broken.slice(0, 10), `${name}: ${broken.length} broken wikilinks`).toEqual([]);
    }
  }, 120_000);
});
