import { describe, expect, it } from "vitest";
import { extractReferences, type Registry } from "../src/core/parsers/references.js";

const base: Registry = {
  agents: new Set(["worker-a"]),
  agentAliases: new Map(),
  skills: new Set(),
  skillDirs: new Map(),
  commands: new Set(),
  stopwords: new Set(),
  agentMentionIgnore: [],
};

const refs = (text: string, ignore: RegExp[] = []) =>
  extractReferences(text, {
    source: "skill",
    registry: { ...base, agentMentionIgnore: ignore },
    startLine: 1,
  }).filter((r) => r.target === "agent");

describe("agentMentionIgnore", () => {
  it("reports an unknown kebab mention when nothing is ignored", () => {
    expect(refs("tag `@tc-001`").map((r) => r.name)).toEqual(["tc-001"]);
  });

  it("drops mentions matching an ignore pattern", () => {
    expect(refs("tag `@tc-001`", [/^tc-/]).map((r) => r.name)).toEqual([]);
  });

  it("still reports a genuine dangling agent that no pattern covers", () => {
    // The rule must keep working — this is the whole point of not silencing it.
    expect(refs("delegate to `@ghost-agent`", [/^tc-/]).map((r) => r.name)).toEqual(["ghost-agent"]);
  });

  it("keeps resolved agents working regardless of the patterns", () => {
    expect(refs("ask `@worker-a`", [/^tc-/])[0]).toMatchObject({ name: "worker-a" });
  });

  it("ignores case variants such as @UI-COVER", () => {
    expect(refs("@UI-COVER", [/^ui-/i]).map((r) => r.name)).toEqual([]);
  });
});