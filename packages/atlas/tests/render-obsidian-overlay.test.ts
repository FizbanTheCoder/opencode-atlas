import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { AtlasGraph, RuntimeOverlay } from "../src/core/model.js";
import { applyOverlay } from "../src/core/overlay.js";
import { renderObsidian } from "../src/render/obsidian.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const load = <T>(name: string): T => JSON.parse(readFileSync(path.join(here, "fixtures", name), "utf8")) as T;
const graph = load<AtlasGraph>("graph.small.json");
const overlaid = applyOverlay(graph, load<RuntimeOverlay>("runtime.small.json"));
const asMap = (g: AtlasGraph) => Object.fromEntries(renderObsidian(g, { out: "vault" }).map((f) => [f.path, f.content]));

describe("obsidian renderer with runtime overlay", () => {
  const vault = asMap(overlaid);
  const plain = asMap(graph);

  it("matches the overlay snapshot", () => {
    expect(vault).toMatchSnapshot();
  });

  it("adds eval_covered / eval_coverage / eval_status / runtime_invocations frontmatter only with an overlay", () => {
    for (const content of Object.values(plain)) {
      expect(content).not.toContain("eval_covered");
      expect(content).not.toContain("eval_coverage");
      expect(content).not.toContain("## Evals");
      expect(content).not.toContain("## Eval coverage");
    }
    const wizard = vault["test-wizard/agent/test-wizard.md"]!;
    expect(wizard).toContain("\neval_covered: true\neval_coverage: covered\neval_status: pass\nruntime_invocations: 42\n");
    const composer = vault["test-wizard/agent/test-wizard__test-wizard-composer.md"]!;
    expect(composer).toContain("\neval_covered: true\neval_coverage: failing\neval_status: fail\nruntime_invocations: 40\n");
    const skill = vault["test-wizard/skill/gauge-spec-guard.md"]!;
    expect(skill).toContain("\neval_covered: false\neval_coverage: uncovered\neval_status: none\nruntime_invocations: 17\n");
    const summoner = vault["test-summoner/agent/test-summoner.md"]!;
    // S22: a stub spec is a spec of its own (eval_covered) but the coverage state is `stub`, never `covered`
    expect(summoner).toContain("\neval_covered: true\neval_coverage: stub\neval_status: pass\nruntime_invocations: 0\n");
    // indirect: no own spec (eval_covered false) but a visible state of its own, last run = the orchestrator spec's run
    const summon = vault["test-summoner/command/summon.md"]!;
    expect(summon).toContain("\neval_covered: false\neval_coverage: indirect\neval_status: pass\nruntime_invocations: 5\n");
    expect(summon).toContain("meta_evals_indirect: true");
    expect(summon).toContain("meta_evals_indirectSpecs: [evals/test-wizard.eval.yaml]");
    // kinds outside coverage without runtime data get no eval fields
    expect(vault["_ungrouped/plugin/notify.md"]).not.toContain("eval_covered");
    // meta itself is still flattened for Dataview
    expect(wizard).toContain("meta_evals_specs: [evals/test-wizard.eval.yaml]");
    expect(wizard).toContain("meta_runtime_invocations: 42");
  });

  it("writes an Evals section per node that says covered / FAILING / indirect only / no spec", () => {
    expect(vault["test-wizard/agent/test-wizard.md"]).toContain(
      "## Evals\n\n- status: **covered ✅**\n- specs: `evals/test-wizard.eval.yaml`\n- cases: 7\n- last run: pass, pass rate 100%, run `run-0042`, 2026-01-31\n- runtime invocations: 42",
    );
    expect(vault["test-wizard/agent/test-wizard__test-wizard-composer.md"]).toContain("- status: **FAILING ❌**");
    expect(vault["test-wizard/agent/test-wizard__test-wizard-composer.md"]).toContain("- last run: fail, pass rate 80%, run `run-0042`, 2026-01-31");
    expect(vault["test-wizard/skill/gauge-spec-guard.md"]).toContain("## Evals\n\n⚠️ **No eval spec** — nothing verifies this skill although it ran ×17 in the window.");
    expect(vault["test-summoner/agent/test-summoner.md"]).toContain("- status: **stub only ◌**\n- _smoke stub only (every case tagged `stub`) — proves the agent can be invoked, not that it behaves; not counted as covered.");
    expect(vault["test-summoner/agent/test-summoner.md"]).toContain("- specs: `evals/test-summoner.eval.yaml`");
    expect(vault["test-summoner/command/summon.md"]).toContain(
      "## Evals\n\n- status: **indirect only ◐**\n- expected by: `evals/test-wizard.eval.yaml` _(expect_* / parent — no spec of its own; its behaviour is tested only through the orchestrator, although it ran ×5 in the window)_\n- last run of that spec: pass, pass rate 100%, run `run-0042`, 2026-01-31\n- runtime invocations: 5",
    );
    expect(vault["test-summoner/command/summon.md"]).not.toContain("No eval spec");
  });

  it("annotates edges: observed ×N, runtime-only undeclared, declared never invoked", () => {
    const wizard = vault["test-wizard/agent/test-wizard.md"]!;
    expect(wizard).toContain("- `delegates-to` → [[test-wizard/agent/test-wizard__test-wizard-composer|test-wizard/test-wizard-composer]] _(observed ×40, last 2026-01-31)_");
    expect(wizard).toContain("- `uses-skill` → [[test-wizard/skill/gauge-spec-guard|gauge-spec-guard]] ⚠️ _(runtime only — **undeclared**, 12 runs, last 2026-01-29)_\n  > agent-eval: 12 runs, last 2026-01-29");
    expect(vault["test-wizard/skill/gauge-spec-guard.md"]).toContain(
      "- `runs-script` → [[test-wizard/script/opencode__skills__gauge-spec-guard__scripts__check-spec.js|.opencode/skills/gauge-spec-guard/scripts/check-spec.js]] ⚠️ _(declared, **never invoked** while the caller ran)_",
    );
    // no-data edge stays unannotated
    expect(vault["test-summoner/agent/test-summoner.md"]).toContain("- `delegates-to` → [[test-wizard/agent/test-wizard|test-wizard]]\n");
  });

  it("_atlas.md carries an Eval coverage section with failing, uncovered, indirect, undeclared, never-invoked and unmatched", () => {
    const root = vault["_atlas.md"]!;
    expect(root).toContain("eval_covered_nodes: 2\neval_indirect_nodes: 1\neval_stub_nodes: 1\neval_total_nodes: 5\nruntime_runs: 42\n");
    expect(root).toContain("## Eval coverage\n\n**2 / 5 (40%)** of agent, command, skill covered by own specs, **+1 stub** (smoke stubs only), **+1 indirect** (expected by another spec only) — 42 runs on main (agent-eval, 2026-02-01).");
    expect(root).toContain("### ◌ Stub only — smoke stub, not a real scenario; not counted as covered (1)\n\n- [[test-summoner/agent/test-summoner|test-summoner]] — stub `evals/test-summoner.eval.yaml`");
    expect(root).toContain("### ◐ Indirect only — expected by another spec, no spec of its own (1)\n\n- [[test-summoner/command/summon|summon]] — via `evals/test-wizard.eval.yaml`, ran ×5");
    expect(root).toContain("### ❌ Failing (1)\n\n- [[test-wizard/agent/test-wizard__test-wizard-composer|test-wizard/test-wizard-composer]] — `evals/test-wizard-composer.eval.yaml`");
    expect(root).toContain("### Uncovered (1)\n\n- [[test-wizard/skill/gauge-spec-guard|gauge-spec-guard]] — ran ×17, **no spec**\n\n###");
    expect(root).toContain("### ⚠️ Undeclared runtime calls (1)");
    expect(root).toContain("### ⚠️ Declared but never invoked (1)");
    expect(root).toContain("### ⚠️ Names from runs matching no node (1)\n\n- agent `spec-validator` (×3)");
    // group index has its own, scoped coverage line
    expect(vault["test-summoner/_index.md"]).toContain("**0 / 2 (0%)** of agent, command, skill covered by own specs, **+1 stub** (smoke stubs only), **+1 indirect** (expected by another spec only) — 42 runs");
    expect(vault["test-summoner/_index.md"]).toContain("### ◐ Indirect only");
    expect(vault["test-wizard/_index.md"]).toContain("**2 / 3 (67%)** of agent, command, skill covered by own specs — 42 runs");
    expect(vault["test-wizard/_index.md"]).not.toContain("Indirect only");
    expect(vault["test-wizard/_index.md"]).not.toContain("Undeclared runtime calls");
  });
});
