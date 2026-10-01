import { describe, expect, it } from "vitest";
import { extractReferences, type Registry } from "../src/core/parsers/references.js";

const registry: Registry = {
  agents: new Set(["orchestrator"]),
  agentAliases: new Map(),
  skills: new Set(["gauge-spec-guard", "coding-conventions"]),
  skillDirs: new Map([
    ["gauge-spec-guard", "gauge-spec-guard"],
    ["dir-vs-name", "coding-conventions"],
  ]),
  commands: new Set(),
  stopwords: new Set(),
};

const refs = (text: string, source: Parameters<typeof extractReferences>[1]["source"] = "agent") =>
  extractReferences(text, { source, registry, startLine: 1 });

describe("D18 skill:// URI", () => {
  it("resolves a skill URI to uses-skill from an agent prompt", () => {
    const r = refs("Load skill://gauge-spec-guard before editing specs.");
    expect(r).toContainEqual(expect.objectContaining({ rule: "D18", target: "skill", name: "gauge-spec-guard", edge: "uses-skill", line: 1 }));
  });
  it("maps a directory name to the frontmatter name and records `via`", () => {
    const r = refs("see skill://dir-vs-name");
    expect(r).toContainEqual(expect.objectContaining({ rule: "D18", name: "coding-conventions", via: "dir-vs-name" }));
  });
  it("keeps unknown names so the graph can report an external skill", () => {
    const r = refs("uses skill://typescript for checks");
    expect(r).toContainEqual(expect.objectContaining({ rule: "D18", name: "typescript" }));
  });
  it("is `mentions` outside agent/command prompts", () => {
    expect(refs("skill://gauge-spec-guard", "skill")[0]!.edge).toBe("mentions");
    expect(refs("skill://gauge-spec-guard", "command")[0]!.edge).toBe("uses-skill");
  });
  it("finds several URIs on one line and drops trailing punctuation", () => {
    const r = refs("skill://gauge-spec-guard and skill://coding-conventions.");
    expect(r.map((x) => x.name)).toEqual(["gauge-spec-guard", "coding-conventions"]);
  });
});
