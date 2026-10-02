import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, mergeConfig, type AtlasConfigInput } from "../src/config.js";
import { buildGraph } from "../src/core/graph.js";
import { applySeverityOverrides, lintGraph } from "../src/core/lint.js";
import type { AtlasEdge, AtlasGraph, AtlasNode } from "../src/core/model.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => path.join(here, "..", "fixtures", name);

async function build(name: string, override?: AtlasConfigInput): Promise<AtlasGraph> {
  const g = await buildGraph(fixture(name), mergeConfig(DEFAULT_CONFIG, override), { now: () => "2026-01-01T00:00:00.000Z" });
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

  it("D-6: records where every group came from (meta.groupSource)", async () => {
    const g = await build("gauge-wizard");
    const source = (name: string) => g.nodes.find((n) => n.name === name)?.meta.groupSource;
    expect(source("test-wizard/test-wizard-runner")).toBe("folder");
    expect(source("test-wizard")).toBe("prefix");
    expect(source("gauge-code-guard")).toBe("prefix");
    expect(g.nodes.filter((n) => n.group && !n.meta.groupSource)).toEqual([]);
    expect(g.nodes.filter((n) => !n.group && n.meta.groupSource)).toEqual([]);
    const cfg = await build("gauge-wizard", { groups: { shared: ["multiline-parameters"] } });
    expect(cfg.nodes.find((n) => n.name === "multiline-parameters")).toMatchObject({ group: "shared", meta: expect.objectContaining({ groupSource: "config" }) });
  });

  it("D-2: an @mention in a subagent without permission.task is `mentions` (direction unknown), not a delegation", async () => {
    const g = await build("gauge-wizard");
    const tagger = "agent:test-wizard/test-wizard-tagger";
    for (const to of ["agent:test-wizard", "agent:test-summoner"]) {
      expect(edge(g, tagger, to, "delegates-to")).toBeUndefined();
      expect(edge(g, tagger, to, "mentions")).toMatchObject({ rules: ["D2"], meta: { direction: "unknown" } });
    }
    const qualify = "agent:test-wizard/test-wizard-qualify";
    expect(edge(g, qualify, "agent:test-wizard/test-wizard-gauge-validator", "delegates-to")).toBeUndefined();
    expect(edge(g, qualify, "agent:test-wizard/test-wizard-gauge-validator", "mentions")?.meta).toEqual({ direction: "unknown" });
    // orchestrators (with permission.task) still delegate; description-only mentions carry no direction marker
    expect(edge(g, "agent:test-wizard", tagger, "delegates-to")!.rules).toEqual(expect.arrayContaining(["D1", "D2"]));
    expect(edge(g, "agent:test-wizard/test-wizard-composer", "agent:test-wizard", "mentions")?.meta).toBeUndefined();
    expect(g.edges.filter((e) => e.kind === "delegates-to")).toHaveLength(14);
    expect(issues(g, "delegation-without-task-permission").map((i) => i.nodeId).sort()).toEqual([qualify, tagger]);
  });

  it("D-3: reference/*.md next to a SKILL.md path resolves inside that skill; the rest is referenced-path-missing with a line", async () => {
    const g = await build("gauge-wizard");
    const composer = "agent:test-wizard/test-wizard-composer";
    expect(edge(g, composer, "file:.opencode/skills/gauge-spec-guard/reference/rationale.md", "mentions")).toBeDefined();
    expect(edge(g, composer, "file:.opencode/skills/gauge-spec-step-sync/reference/rationale.md", "mentions")).toBeDefined();
    expect(g.nodes.find((n) => n.id === composer)?.meta.unresolvedPaths).toBeUndefined();
    expect(issues(g, "referenced-path-missing").filter((i) => i.nodeId === composer)).toEqual([]);
    // a script path inside a skill directory on the same line also anchors the relative path
    expect(edge(g, "agent:test-wizard/test-wizard-tagger", "file:.opencode/skills/building-test-coverage-map/reference/tag-catalog.json", "mentions")).toBeDefined();
    // genuine typo in the real project: the file is reference/inline-table.md
    const typo = issues(g, "referenced-path-missing").find((i) => i.nodeId === "skill:gauge-code-guard" && i.message.includes("inline-tables.md"));
    expect(typo).toMatchObject({ severity: "warning", path: ".opencode/skills/gauge-code-guard/SKILL.md", line: 16 });
    for (const i of issues(g, "referenced-path-missing")) expect(i.line, i.message).toBeGreaterThan(0);
  });

  it("D-6: a skill used by two families is reported as skill-shared-across-groups (info)", async () => {
    const g = await build("gauge-wizard");
    const shared = issues(g, "skill-shared-across-groups");
    expect(shared.map((i) => i.nodeId).sort()).toEqual(["skill:building-test-coverage-map", "skill:gauge-spec-guard"]);
    expect(shared.every((i) => i.severity === "info")).toBe(true);
    expect(shared.find((i) => i.nodeId === "skill:gauge-spec-guard")!.message).toContain("test-summoner (agent:test-summoner/test-summoner-composer); test-wizard (");
  });

  it("D-4: orphan-skill stays a warning with an explanation; lint.severity can re-classify or silence any rule", async () => {
    const g = await build("gauge-wizard");
    const orphan = issues(g, "orphan-skill");
    expect(orphan.length).toBeGreaterThan(0);
    expect(orphan.every((i) => i.severity === "warning" && i.message.includes("load it on demand"))).toBe(true);

    const tuned = await build("gauge-wizard", { lint: { severity: { "orphan-skill": "info", "skill-shared-across-groups": "off", "declared-file-missing": "error" } } });
    expect(issues(tuned, "orphan-skill").map((i) => i.severity)).toEqual(orphan.map(() => "info"));
    expect(issues(tuned, "skill-shared-across-groups")).toEqual([]);
    expect(issues(tuned, "declared-file-missing").map((i) => i.severity)).toEqual(["error"]);
    // parse-level issues (emitted by graph.ts) are covered too
    const silenced = await build("gauge-wizard", { lint: { severity: { "agent-mentioned-by-short-name": "off" } } });
    expect(issues(silenced, "agent-mentioned-by-short-name")).toEqual([]);
  });
});

describe("lintGraph on hand-built graphs", () => {
  const node = (id: string, extra: Partial<AtlasNode> = {}): AtlasNode => {
    const [kind, ...rest] = id.split(":");
    return { id, kind: kind as AtlasNode["kind"], name: rest.join(":"), meta: {}, ...extra };
  };
  const e = (from: string, to: string, kind: AtlasEdge["kind"], rule = "D6"): AtlasEdge => ({ from, to, kind, source: "static", confidence: 1, rule, rules: [rule] });

  it("D-6: group-mismatch when a Louvain or LLM proposal disagrees with the assigned group", () => {
    const nodes = [
      node("agent:a", { group: "alpha", meta: { mode: "primary", groupSource: "config", suggestedGroup: "beta", suggestedGroupConfidence: 0.82 } }),
      node("agent:b", { group: "alpha", meta: { mode: "primary", groupSource: "prefix", llmGroup: "gamma" } }),
      node("agent:c", { group: "alpha", meta: { mode: "primary", groupSource: "folder", suggestedGroup: "alpha", llmGroup: "alpha" } }),
      node("skill:s", { meta: { suggestedGroup: "beta" } }),
    ];
    const out = lintGraph(nodes, [e("agent:a", "skill:s", "uses-skill")]).filter((i) => i.rule === "group-mismatch");
    expect(out).toHaveLength(2);
    // S18: agent:a's group is explicit in the config → a strong disagreement (0.82 >= 0.8) is info, not a warning
    expect(out[0]).toMatchObject({ severity: "info", nodeId: "agent:a" });
    expect(out[0]!.message).toContain('"alpha" (explicit in the atlas config)');
    expect(out[0]!.message).toContain('strongly proposes "beta" (confidence 0.82)');
    // agent:b's group is a heuristic (prefix) → still a warning
    expect(out[1]).toMatchObject({ severity: "warning", nodeId: "agent:b" });
    expect(out[1]!.message).toContain('"alpha" (source: prefix)');
    expect(out[1]!.message).toContain("the LLM layer proposes \"gamma\"");
  });

  it("D-6: skill-shared-across-groups counts distinct groups of uses-skill sources only", () => {
    const nodes = [
      node("agent:a", { group: "alpha", meta: { mode: "primary" } }),
      node("agent:b", { group: "beta", meta: { mode: "primary" } }),
      node("command:c", { group: "beta" }),
      node("skill:one", {}),
      node("skill:two", {}),
      node("skill:three", {}),
    ];
    const edges = [
      e("agent:a", "skill:one", "uses-skill"),
      e("agent:b", "skill:one", "uses-skill"),
      e("command:c", "skill:one", "uses-skill"),
      e("agent:a", "skill:two", "uses-skill"),
      e("command:c", "skill:two", "uses-skill"),
      e("agent:a", "skill:three", "uses-skill"),
      e("agent:b", "skill:three", "mentions"),
    ];
    const out = lintGraph(nodes, edges).filter((i) => i.rule === "skill-shared-across-groups");
    expect(out.map((i) => i.nodeId)).toEqual(["skill:one", "skill:two"]);
    expect(out[0]!.message).toContain("alpha (agent:a); beta (agent:b, command:c)");
  });

  it("D-3: unresolvedPathRefs become referenced-path-missing warnings with path and line", () => {
    const nodes = [node("skill:s", { path: ".opencode/skills/s/SKILL.md", meta: { unresolvedPathRefs: [{ path: "reference/x.md", line: 12 }] } })];
    const out = lintGraph(nodes, [e("agent:a", "skill:s", "uses-skill")]).filter((i) => i.rule === "referenced-path-missing");
    expect(out).toEqual([expect.objectContaining({ severity: "warning", nodeId: "skill:s", path: ".opencode/skills/s/SKILL.md", line: 12 })]);
  });

  it("D-4: applySeverityOverrides re-classifies and drops issues", () => {
    const issues = [
      { rule: "orphan-skill", severity: "warning" as const, message: "x" },
      { rule: "orphan-agent", severity: "warning" as const, message: "y" },
      { rule: "duplicate-name", severity: "error" as const, message: "z" },
    ];
    expect(applySeverityOverrides(issues, { "orphan-skill": "off", "orphan-agent": "error", "duplicate-name": "info" }).map((i) => `${i.rule}=${i.severity}`)).toEqual(["orphan-agent=error", "duplicate-name=info"]);
    expect(applySeverityOverrides(issues, {})).toEqual(issues);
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
    expect(issues(g, "orphan-agent").map((i) => i.nodeId)).toEqual(["agent:auditor", "agent:no-description", "agent:scribe"]);
    expect(issues(g, "orphan-script").map((i) => i.nodeId)).toEqual(["script:.opencode/scripts/orphan.js"]);
    expect(issues(g, "orphan-skill").map((i) => i.nodeId).sort()).toEqual(["skill:Bad_Name", "skill:misplaced-skill", "skill:orphan-skill"]);
    expect(issues(g, "unused-task-permission").map((i) => i.message)).toEqual([expect.stringContaining('"inline-reviewer"'), expect.stringContaining('"worker-b"')]);
    // auditor: permission.task "*": deny + @worker-b in the body → delegates-to + error (decision 4, unchanged by D-2)
    expect(issues(g, "delegation-not-permitted")).toEqual([expect.objectContaining({ nodeId: "agent:auditor", line: 8 })]);
    expect(edge(g, "agent:auditor", "agent:worker-b", "delegates-to")!.rules).toEqual(["D2"]);
    // D-3: the broken link in dir-vs-name/SKILL.md
    expect(issues(g, "referenced-path-missing")).toEqual([expect.objectContaining({ nodeId: "skill:coding-conventions", path: ".opencode/skills/dir-vs-name/SKILL.md", line: 7 })]);
  });

  it("D-2: scribe and worker-b (no permission.task) only mention the agents they name; auditor gets group by delegation", async () => {
    const g = await build("synthetic");
    for (const [from, to] of [
      ["agent:scribe", "agent:orchestrator"],
      ["agent:scribe", "agent:worker-a"],
      ["agent:worker-b", "agent:orchestrator"],
    ] as const) {
      expect(edge(g, from, to, "delegates-to"), `${from} -> ${to}`).toBeUndefined();
      expect(edge(g, from, to, "mentions"), `${from} -> ${to}`).toMatchObject({ rules: ["D2"], meta: { direction: "unknown" } });
    }
    expect(issues(g, "delegation-without-task-permission").map((i) => i.nodeId)).toEqual(["agent:scribe", "agent:worker-b"]);
    expect(g.nodes.find((n) => n.id === "agent:auditor")).toMatchObject({ group: "worker", meta: expect.objectContaining({ groupSource: "delegation" }) });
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
