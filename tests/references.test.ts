import { describe, expect, it } from "vitest";
import {
  extractCommandPlaceholders,
  extractReferences,
  extractRelativeImports,
  extractWriteSections,
  parsePromptInclude,
  type Registry,
} from "../src/core/parsers/references.js";

const registry: Registry = {
  agents: new Set(["orchestrator", "worker-a", "test-wizard", "test-wizard/test-wizard-builder"]),
  agentAliases: new Map([["test-wizard-builder", "test-wizard/test-wizard-builder"]]),
  skills: new Set(["gauge-spec-guard", "migration", "coding-conventions"]),
  skillDirs: new Map([
    ["gauge-spec-guard", "gauge-spec-guard"],
    ["migration", "migration"],
    ["dir-vs-name", "coding-conventions"],
  ]),
  commands: new Set(["rollback", "opsx-apply"]),
  stopwords: new Set(["migration"]),
};

const refs = (text: string, source: Parameters<typeof extractReferences>[1]["source"] = "agent") =>
  extractReferences(text, { source, registry, startLine: 10 });

describe("D2 @mentions", () => {
  it("resolves agents and reports the file line", () => {
    const r = refs("first line\nDelegate to `@worker-a` now.");
    expect(r).toEqual([expect.objectContaining({ rule: "D2", target: "agent", name: "worker-a", edge: "delegates-to", line: 11 })]);
  });
  it("ignores Java/TS annotations, emails and npm scopes", () => {
    const r = refs("Use @Test and @InjectMocks; mail me@example.com; dep @ai-sdk/openai-compatible and @anthropic-ai/sdk");
    expect(r.filter((x) => x.target === "agent")).toEqual([]);
  });
  it("resolves the short name of a nested agent through the alias and records `via`", () => {
    const r = refs("Ask @test-wizard-builder.");
    expect(r[0]).toMatchObject({ name: "test-wizard/test-wizard-builder", via: "test-wizard-builder" });
  });
  it("accepts the folder/name form directly", () => {
    const r = refs("Ask @test-wizard/test-wizard-builder now");
    expect(r[0]).toMatchObject({ name: "test-wizard/test-wizard-builder" });
    expect(r[0]!.via).toBeUndefined();
  });
  it("keeps unknown kebab-case mentions (they become externals) but drops unknown single words", () => {
    const r = refs("see @ghost-agent and @mention");
    expect(r.map((x) => x.name)).toEqual(["ghost-agent"]);
  });
  it("uses `mentions` for skills, instructions and descriptions", () => {
    expect(refs("@worker-a", "skill")[0]!.edge).toBe("mentions");
    expect(refs("@worker-a", "agent-description")[0]!.edge).toBe("mentions");
    expect(refs("@worker-a", "command")[0]!.edge).toBe("delegates-to");
  });
});

describe("skills (D4, D5, D6)", () => {
  it("D4 path to SKILL.md", () => {
    const r = refs("- `.opencode/skills/gauge-spec-guard/SKILL.md` → rationale");
    expect(r).toContainEqual(expect.objectContaining({ rule: "D4", target: "skill", name: "gauge-spec-guard", edge: "uses-skill" }));
  });
  it("D4 maps a directory name to the frontmatter name", () => {
    const r = refs("read .opencode/skills/dir-vs-name/SKILL.md");
    expect(r[0]).toMatchObject({ name: "coding-conventions" });
  });
  it("D5 rule-card heading", () => {
    const r = refs("### gauge-spec-guard rule card");
    expect(r).toContainEqual(expect.objectContaining({ rule: "D5", name: "gauge-spec-guard" }));
  });
  it("D6 backticked skill name, stopword needs the word skill", () => {
    expect(refs("load `gauge-spec-guard`")).toContainEqual(expect.objectContaining({ rule: "D6", name: "gauge-spec-guard" }));
    expect(refs("the `migration` state is reset")).toEqual([]);
    expect(refs("use the `migration` skill")).toContainEqual(expect.objectContaining({ rule: "D6", name: "migration" }));
  });
  it("D6 resolves a backticked skill directory name", () => {
    expect(refs("load `dir-vs-name`")[0]).toMatchObject({ name: "coding-conventions" });
  });
  it("skill→skill is `mentions`", () => {
    expect(refs("see `gauge-spec-guard`", "skill")[0]!.edge).toBe("mentions");
  });
});

describe("scripts (D7, D8) and commands (D9)", () => {
  it("D7 node with a .opencode/ path and bash with .sh", () => {
    const r = refs("run `node .opencode/skills/x/scripts/map-lookup.js find \"a\"` then bash .opencode/scripts/format.sh");
    expect(r.filter((x) => x.rule === "D7").map((x) => x.name)).toEqual([".opencode/skills/x/scripts/map-lookup.js", ".opencode/scripts/format.sh"]);
  });
  it("D8 npm run and npm test", () => {
    const r = refs("npm run build:gauge && npm test && pnpm run lint -- --fix");
    expect(r.filter((x) => x.rule === "D8").map((x) => x.name)).toEqual(["build:gauge", "test", "lint"]);
  });
  it("D9 slash commands only when they exist", () => {
    const r = refs("invoke `/rollback`; see /v1/users and /opsx-apply");
    expect(r.filter((x) => x.rule === "D9").map((x) => x.name)).toEqual(["rollback", "opsx-apply"]);
  });
});

describe("paths (D13, D15)", () => {
  it("D15 backticked path with extension, D13 markdown link", () => {
    const r = refs("state in `.opencode/test-wizard-state.json`; see [rationale](reference/rationale.md); not `gauge/specs/**/*.spec`");
    expect(r.map((x) => [x.rule, x.name])).toEqual([
      ["D15", ".opencode/test-wizard-state.json"],
      ["D13", "reference/rationale.md"],
    ]);
  });
  it("D15 quoted literals only for plugin sources", () => {
    expect(refs('const p = ".opencode/twu/permissions.json";', "plugin")).toContainEqual(expect.objectContaining({ rule: "D15", name: ".opencode/twu/permissions.json" }));
    expect(refs('const p = ".opencode/twu/permissions.json";', "agent")).toEqual([]);
  });
});

describe("D16 write sections", () => {
  it("collects allowed and denied paths until the next heading", () => {
    const text = ["## Where you may write", "- `tests/gauge-ts/` — steps", "- `tests/shared/`", "## Where you must NEVER write", "- `gauge/specs/` — composer", "## Rules", "- `env/` is fine here"].join("\n");
    const s = extractWriteSections(text, 1);
    expect(s.allowed.map((p) => p.path)).toEqual(["tests/gauge-ts/", "tests/shared/"]);
    expect(s.denied.map((p) => p.path)).toEqual(["gauge/specs/"]);
  });
});

describe("D17 command placeholders / D12 prompt include / D14 imports", () => {
  it("shell, includes and arguments", () => {
    const p = extractCommandPlaceholders("Deploy $1 with $ARGUMENTS\nConfig: @deploy/config.yaml\n!`git log -1`\nping @worker-a", 1);
    expect(p.shell).toEqual(["git log -1"]);
    expect(p.includes.map((i) => i.path)).toEqual(["deploy/config.yaml"]);
    expect(p.usesArguments).toBe(true);
  });
  it("prompt include", () => {
    expect(parsePromptInclude("{file:./prompts/x.txt}")).toBe("./prompts/x.txt");
    expect(parsePromptInclude("You are …")).toBeUndefined();
  });
  it("relative imports at statement start only", () => {
    const src = ["const { buildMap } = require('./map-builder');", "import x from \"../lib/x.js\";", "  lines.push(`import y from './generated';`);", "  \"import type { A } from './types';\","].join("\n");
    expect(extractRelativeImports(src).map((i) => i.path)).toEqual(["./map-builder", "../lib/x.js"]);
  });

  it("ignores imports inside multi-line template literals (code generators)", () => {
    const src = [
      "import { a } from './real';",
      "function render() {",
      "  return `// generated",
      "",
      "import type { X } from './requestDefinition';",
      "import { y } from '../core/normalizers';",
      "`;",
      "}",
      "const b = require('./also-real');",
    ].join("\n");
    expect(extractRelativeImports(src).map((i) => i.path)).toEqual(["./real", "./also-real"]);
  });
});
