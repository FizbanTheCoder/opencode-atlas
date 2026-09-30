import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { AtlasGraph } from "../src/core/model.js";
import { getRenderer } from "../src/render/index.js";
import type { RenderOptions } from "../src/render/types.js";
import { assignNotePaths, flattenMeta, obsidianRenderer, renderObsidian, safeFileName, yamlScalar } from "../src/render/obsidian.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const graph = JSON.parse(readFileSync(path.join(here, "fixtures", "graph.small.json"), "utf8")) as AtlasGraph;
const render = (opts: Partial<RenderOptions> = {}) => renderObsidian(graph, { out: "vault", ...opts });
const asMap = (files: { path: string; content: string }[]) => Object.fromEntries(files.map((f) => [f.path, f.content]));

// Windows-forbidden characters, path separators and Obsidian link syntax must never appear in a note name.
const FORBIDDEN = /[<>:"|?*\\/#^[\]\u0000-\u001f]/;

describe("obsidian renderer", () => {
  it("is registered under --format obsidian and returns out-relative posix paths", async () => {
    expect(getRenderer("obsidian")).toBe(obsidianRenderer);
    expect(obsidianRenderer.outputKind).toBe("dir");
    const res = await obsidianRenderer.render(graph, { out: "C:/somewhere/vault" });
    for (const f of res.files) {
      expect(path.isAbsolute(f.path)).toBe(false);
      expect(f.path).not.toContain("\\");
    }
  });

  it("matches the snapshot", () => {
    expect(asMap(render())).toMatchSnapshot();
  });

  it("writes one note per node under <group|_ungrouped>/<kind>/, an _index.md per group and _atlas.md", () => {
    const files = render().map((f) => f.path).sort();
    expect(files).toContain("_atlas.md");
    expect(files).toContain("test-wizard/_index.md");
    expect(files).toContain("test-summoner/_index.md");
    expect(files).toContain("_ungrouped/_index.md");
    expect(files).toContain("test-wizard/agent/test-wizard__test-wizard-composer.md");
    expect(files).toContain("_ungrouped/mcp-server/context7.md");
    const notes = files.filter((f) => !f.endsWith("/_index.md") && f !== "_atlas.md");
    expect(notes).toHaveLength(graph.nodes.length);
    for (const f of files) for (const seg of f.split("/")) expect(seg.replace(/\.md$/, ""), f).not.toMatch(FORBIDDEN);
  });

  it("resolves every wikilink to a note in the vault", () => {
    const files = render();
    const names = new Set(files.map((f) => f.path.replace(/\.md$/, "")));
    let count = 0;
    for (const f of files) {
      for (const m of f.content.matchAll(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)) {
        count++;
        expect(names.has(m[1]!), `${f.path} → ${m[1]}`).toBe(true);
      }
    }
    expect(count).toBeGreaterThan(graph.edges.length * 2);
  });

  it("puts flat, Dataview-friendly frontmatter on every note", () => {
    const vault = asMap(render());
    const note = vault["test-wizard/agent/test-wizard.md"]!;
    const fm = note.split("---")[1]!;
    expect(fm).toContain('\nid: "agent:test-wizard"\n');
    expect(fm).toContain("\nkind: agent\n");
    expect(fm).toContain("\ngroup: test-wizard\n");
    expect(fm).toContain("\ntags: [atlas, agent, test-wizard]\n");
    expect(fm).toContain("\nmeta_mode: all\n");
    expect(fm).toContain("\nmeta_temperature: 0.1\n");
    for (const line of fm.trim().split("\n")) expect(line, line).toMatch(/^[A-Za-z0-9_-]+: \S/);
    const ungrouped = vault["_ungrouped/plugin/notify.md"]!;
    expect(ungrouped).toContain("tags: [atlas, plugin]\n");
    expect(ungrouped).not.toMatch(/^group:/m);
    expect(ungrouped).toContain("meta_hooks: [session.idle]");
  });

  it("lists Outgoing / Incoming with evidence quotes and marks LLM edges", () => {
    const vault = asMap(render());
    const wizard = vault["test-wizard/agent/test-wizard.md"]!;
    expect(wizard).toContain("## Outgoing\n\n- `delegates-to` → [[test-wizard/agent/test-wizard__test-wizard-composer|test-wizard/test-wizard-composer]]\n  > .opencode/agents/test-wizard.md: permission.task.\"test-wizard/test-wizard-composer\": allow");
    expect(wizard).toContain("_(llm, confidence 0.8)_\n  > \"After each checkpoint");
    expect(wizard).toContain("## Incoming\n\n- [[test-summoner/agent/test-summoner|test-summoner]] → `delegates-to`");
    const state = vault["test-wizard/state-file/opencode__test-wizard-state.json.md"]!;
    expect(state).toContain("## Outgoing\n\n_none_");
    expect(state).toContain("## Issues\n\n- **warning** `declared-file-missing`");
    expect(state).toContain("severity: warning\n");
  });

  it("indexes groups and issues in _atlas.md and _index.md", () => {
    const vault = asMap(render());
    expect(vault["_atlas.md"]).toContain("- [[test-wizard/_index|test-wizard]] — 5 nodes");
    expect(vault["_atlas.md"]).toContain("- [[test-summoner/_index|test-summoner]] — 3 nodes, 1 error(s)");
    expect(vault["_atlas.md"]).toContain("## Issues (2)");
    expect(vault["test-wizard/_index.md"]).toContain("## agent\n\n- [[test-wizard/agent/test-wizard|test-wizard]]");
    expect(vault["test-wizard/_index.md"]).toContain("## Issues\n\n- **warning** `declared-file-missing`");
    expect(vault["_ungrouped/_index.md"]).toContain("# (ungrouped)");
  });

  it("makes file names safe on Windows and unique per folder (case-insensitively)", () => {
    expect(safeFileName("test-wizard/test-wizard-composer")).toBe("test-wizard__test-wizard-composer");
    expect(safeFileName(".opencode/state/plan.json")).toBe("opencode__state__plan.json");
    expect(safeFileName('a<b>c:d"e|f?g*h#i^j[k]l')).toBe("a_b_c_d_e_f_g_h_i_j_k_l");
    expect(safeFileName("CON")).toBe("_CON");
    expect(safeFileName("trailing. ")).toBe("trailing");
    expect(safeFileName("...")).toBe("_");
    const refs = assignNotePaths([
      { id: "skill:Bad_Name", kind: "skill", name: "Bad_Name", meta: {} },
      { id: "skill:bad_name", kind: "skill", name: "bad_name", meta: {} },
      { id: "skill:bad/name", kind: "skill", name: "bad/name", meta: {} },
      { id: "agent:bad_name", kind: "agent", name: "bad_name", meta: {} },
    ]);
    expect([...refs.values()].map((r) => r.notePath)).toEqual(["_ungrouped/skill/Bad_Name", "_ungrouped/skill/bad_name-2", "_ungrouped/skill/bad__name", "_ungrouped/agent/bad_name"]);
  });

  it("serialises YAML scalars and flattens meta", () => {
    expect(yamlScalar("all")).toBe("all");
    expect(yamlScalar("yes")).toBe('"yes"');
    expect(yamlScalar("a: b")).toBe('"a: b"');
    expect(yamlScalar(3)).toBe("3");
    expect(yamlScalar(false)).toBe("false");
    expect(yamlScalar(null)).toBe("null");
    expect(flattenMeta({ permission: { task: { "a/b": "allow" }, bash: "deny" }, list: [1, "x"], nested: [{ a: 1 }], skip: undefined })).toEqual([
      ["meta_permission_task_a_b", "allow"],
      ["meta_permission_bash", "deny"],
      ["meta_list", "[1, x]"],
      ["meta_nested", '"[{\\"a\\":1}]"'],
    ]);
  });

  it("shrinks with --groups, --only-issues and --no-llm", () => {
    const full = render();
    const wizard = render({ groups: ["test-wizard"] });
    expect(wizard.length).toBeLessThan(full.length);
    expect(wizard.map((f) => f.path)).not.toContain("test-summoner/_index.md");
    expect(render({ onlyIssues: true }).length).toBeLessThan(full.length);
    const noLlm = asMap(render({ includeLlm: false }));
    expect(noLlm["test-wizard/agent/test-wizard.md"]).not.toContain("(llm,");
    expect(noLlm["test-wizard/agent/test-wizard.md"]).toContain("outgoing: 2\n");
  });

  it("reads only the graph — no node:fs / node:path import", () => {
    const src = readFileSync(path.join(here, "..", "src", "render", "obsidian.ts"), "utf8");
    expect(src).not.toMatch(/from "(node:)?(fs|fs\/promises|path|child_process)"/);
    expect(asMap(renderObsidian({ ...graph, projectRoot: "Z:/does/not/exist" }, { out: "v" }))["_atlas.md"]).toContain("Z:/does/not/exist");
  });
});
