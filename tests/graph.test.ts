import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../src/config.js";
import { buildGraph } from "../src/core/graph.js";
import type { AtlasGraph } from "../src/core/model.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => path.join(here, "..", "fixtures", name);

async function build(name: string): Promise<AtlasGraph> {
  const g = await buildGraph(fixture(name), DEFAULT_CONFIG, { now: () => "2026-01-01T00:00:00.000Z" });
  return { ...g, projectRoot: `<fixtures>/${name}` };
}

const edge = (g: AtlasGraph, from: string, to: string, kind?: string) => g.edges.find((e) => e.from === from && e.to === to && (!kind || e.kind === kind));
const issues = (g: AtlasGraph, rule: string) => g.issues.filter((i) => i.rule === rule);

describe("gauge-wizard fixture (real project, anonymized)", () => {
  it("matches the snapshot", async () => {
    expect(await build("gauge-wizard")).toMatchSnapshot();
  });

  it("names nested agents like OpenCode does and links the orchestrator to every subagent by D1 and D2", async () => {
    const g = await build("gauge-wizard");
    const subs = g.nodes.filter((n) => n.kind === "agent" && n.name.startsWith("test-wizard/"));
    expect(subs.map((n) => n.name)).toContain("test-wizard/test-wizard-composer");
    for (const s of subs) {
      const e = edge(g, "agent:test-wizard", s.id, "delegates-to");
      expect(e, s.id).toBeDefined();
      expect(e!.rules).toEqual(expect.arrayContaining(["D1", "D2"]));
    }
    expect(edge(g, "agent:test-summoner", "agent:test-wizard", "delegates-to")).toBeDefined();
  });

  it("warns once per (agent, target) about short-name mentions of nested agents", async () => {
    const g = await build("gauge-wizard");
    const short = issues(g, "agent-mentioned-by-short-name");
    expect(short.length).toBeGreaterThan(0);
    const keys = short.map((i) => `${i.nodeId}|${i.message.split('"')[3]}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(issues(g, "delegation-not-permitted")).toEqual([]);
    expect(issues(g, "unused-task-permission")).toEqual([]);
  });

  it("finds skills by path and rule-card heading, scripts by node/npm run, and skill ownership of scripts", async () => {
    const g = await build("gauge-wizard");
    expect(edge(g, "agent:test-wizard/test-wizard-composer", "skill:gauge-spec-guard", "uses-skill")!.rules).toEqual(expect.arrayContaining(["D4", "D5"]));
    const lookup = "script:.opencode/skills/building-test-coverage-map/scripts/map-lookup.js";
    expect(edge(g, "agent:test-wizard/test-wizard-qualify", lookup, "runs-script")!.rules).toEqual(expect.arrayContaining(["D7", "D8"]));
    expect(edge(g, "agent:test-wizard/test-wizard-qualify", "skill:building-test-coverage-map", "uses-skill")).toBeDefined();
    expect(edge(g, lookup, "script:.opencode/skills/building-test-coverage-map/scripts/map-builder.js", "runs-script")!.rule).toBe("D14");
    expect(issues(g, "orphan-script")).toEqual([]);
  });

  it("reports the declared-but-missing state file, the frontmatter-less skill and the misplaced skill", async () => {
    const g = await build("gauge-wizard");
    const state = g.nodes.find((n) => n.id === "state-file:.opencode/test-wizard-state.json");
    expect(state?.meta).toMatchObject({ exists: false, declared: true });
    expect(edge(g, "instruction-file:.opencode/checkpoint-protocol.md", state!.id, "mentions")).toBeDefined();
    expect(issues(g, "declared-file-missing").map((i) => i.nodeId)).toEqual([state!.id]);
    expect(issues(g, "skill-missing-frontmatter").map((i) => i.path)).toEqual([".opencode/skills/ai-safety/SKILL.md"]);
    expect(issues(g, "skill-outside-skills-dir").map((i) => i.path)).toEqual([".opencode/api-testing-patterns/SKILL.md"]);
  });

  it("groups by folder / prefix and keeps external tools in meta only", async () => {
    const g = await build("gauge-wizard");
    const groups = Object.fromEntries(g.nodes.filter((n) => n.group).map((n) => [n.name, n.group]));
    expect(groups["test-wizard"]).toBe("test-wizard");
    expect(groups["test-wizard/test-wizard-runner"]).toBe("test-wizard");
    expect(groups["test-summoner/test-summoner-matcher"]).toBe("test-summoner");
    expect(groups["gauge-code-guard"]).toBe("gauge");
    expect(groups["opsx-apply"]).toBe("opsx");
    expect(g.nodes.filter((n) => n.kind === "external")).toEqual([]);
    expect(g.meta.externalTools.some((t) => t.startsWith("npm run build:gauge"))).toBe(true);
  });
});

describe("synthetic fixture (edge cases)", () => {
  it("matches the snapshot", async () => {
    expect(await build("synthetic")).toMatchSnapshot();
  });

  it("merges inline JSON agents/commands, expands permission globs and reads prompt includes", async () => {
    const g = await build("synthetic");
    expect(g.nodes.find((n) => n.id === "agent:inline-reviewer")?.meta).toMatchObject({ inline: true, model: "anthropic/claude-sonnet-5" });
    expect(g.nodes.find((n) => n.id === "agent:worker-a")?.meta).toMatchObject({ inline: true, temperature: 0.3, mode: "subagent" });
    const orch = g.nodes.find((n) => n.id === "agent:orchestrator")!;
    expect(orch.meta.taskAllowList).toEqual(["inline-reviewer", "worker-a", "worker-b"]);
    expect(orch.meta.promptFile).toBe(".opencode/prompts/orchestrator.txt");
    // the prompt include mentions the state file and the helper-tools skill
    expect(edge(g, "agent:orchestrator", "state-file:.opencode/state/plan.json", "mentions")).toBeDefined();
    expect(edge(g, "agent:orchestrator", "skill:helper-tools", "uses-skill")).toBeDefined();
    expect(g.nodes.find((n) => n.id === "command:inline-cmd")).toBeDefined();
    expect(edge(g, "command:inline-cmd", "agent:worker-a", "delegates-to")!.rule).toBe("D10");
    expect(edge(g, "command:inline-cmd", "agent:inline-reviewer", "delegates-to")!.rule).toBe("D2");
  });

  it("command placeholders: @file include is a read, not an agent; /rollback is a command", async () => {
    const g = await build("synthetic");
    expect(g.nodes.find((n) => n.id === "external:agent:deploy")).toBeUndefined();
    expect(edge(g, "command:deploy", "command:rollback", "invokes-command")).toBeDefined();
    expect(edge(g, "command:deploy", "agent:worker-a", "delegates-to")!.rule).toBe("D10");
    expect(g.nodes.find((n) => n.id === "command:deploy")?.meta).toMatchObject({ usesArguments: true, shell: ["git log --oneline -5"], subtask: true });
    expect(edge(g, "command:rollback", "script:.opencode/scripts/rollback.js", "runs-script")).toBeDefined();
  });

  it("lint: descriptions, skill names, misplaced skill, orphans, name mismatch, unused permission", async () => {
    const g = await build("synthetic");
    expect(issues(g, "agent-missing-description").map((i) => i.nodeId).sort()).toEqual(["agent:no-description", "agent:orchestrator"]);
    expect(issues(g, "skill-invalid-name").map((i) => i.nodeId)).toEqual(["skill:Bad_Name"]);
    expect(issues(g, "skill-outside-skills-dir").map((i) => i.path)).toEqual([".opencode/misplaced-skill/SKILL.md"]);
    expect(issues(g, "skill-name-mismatch").map((i) => i.nodeId)).toEqual(["skill:coding-conventions"]);
    expect(issues(g, "orphan-agent").map((i) => i.nodeId)).toEqual(["agent:no-description"]);
    expect(issues(g, "orphan-script").map((i) => i.nodeId)).toEqual(["script:.opencode/scripts/orphan.js"]);
    expect(issues(g, "orphan-skill").map((i) => i.nodeId).sort()).toEqual(["skill:Bad_Name", "skill:misplaced-skill", "skill:orphan-skill"]);
    expect(issues(g, "unused-task-permission").map((i) => i.message)).toEqual([expect.stringContaining('"inline-reviewer"'), expect.stringContaining('"worker-b"')]);
    // worker-b mentions @orchestrator without any permission.task → no permission verdict possible → no error
    expect(issues(g, "delegation-not-permitted")).toEqual([]);
  });

  it("mcp servers, plugins and instruction files become nodes; npm plugin packages stay in meta", async () => {
    const g = await build("synthetic");
    expect(g.nodes.filter((n) => n.kind === "mcp-server").map((n) => n.name)).toEqual(["context7", "filesystem"]);
    expect(g.nodes.find((n) => n.id === "plugin:.opencode/plugins/audit.ts")?.meta).toMatchObject({ declaredInConfig: true, autoLoaded: true });
    expect(g.meta.externalPlugins).toEqual(["@acme/opencode-notify@1.2.0"]);
    expect(g.nodes.filter((n) => n.kind === "instruction-file").map((n) => n.path).sort()).toEqual([".opencode/rules/no-force-push.md", "AGENTS.md"]);
    expect(edge(g, "instruction-file:AGENTS.md", "agent:worker-b", "mentions")).toBeDefined();
    expect(g.nodes.find((n) => n.id === "script:.opencode/tools/lint-report.ts")?.meta.role).toBe("tool");
  });
});
