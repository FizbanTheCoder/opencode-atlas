import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../src/config.js";
import { buildGraph } from "../src/core/graph.js";
import { parseMarkdown } from "../src/core/parsers/frontmatter.js";

const DUPLICATE_KEY = `---
description: Start the Gauge test-building workflow. Use when the user pastes a test case. Contains checkpoints — not fire-and-forget.
mode: all
permission:
  task:
    "*": deny
    "test-wizard/test-wizard-tagger": allow
    "test-wizard/test-wizard-tagger": allow
  bash: deny
---

You are the Test Wizard.
`;

describe("YAML errors in the frontmatter", () => {
  it("points at the line of the error and keeps only its first line", () => {
    const p = parseMarkdown(DUPLICATE_KEY);
    expect(p.error).toBe("duplicated mapping key at line 8, column 5:");
    expect(p.errorLine).toBe(8);
    expect(p.data).toEqual({});
    expect(p.error).not.toContain("\n");
  });

  it("reports the same error every time the same broken text is parsed (the library cache must not swallow it)", () => {
    const first = parseMarkdown(DUPLICATE_KEY);
    const second = parseMarkdown(DUPLICATE_KEY);
    const third = parseMarkdown(DUPLICATE_KEY);
    expect([first.error, second.error, third.error]).toEqual(Array(3).fill("duplicated mapping key at line 8, column 5:"));
  });

  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "atlas-fm-"));
    mkdirSync(path.join(dir, ".opencode", "agents"), { recursive: true });
    writeFileSync(path.join(dir, ".opencode", "agents", "broken.md"), DUPLICATE_KEY);
    writeFileSync(path.join(dir, ".opencode", "agents", "plain.md"), "---\nmode: all\n---\nNo description here.\n");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("reports the root cause, not a missing description, for a file whose YAML cannot be parsed; a really missing description still counts", async () => {
    const g = await buildGraph(dir, DEFAULT_CONFIG);
    const byRule = (rule: string) => g.issues.filter((i) => i.rule === rule);
    const parse = byRule("frontmatter-parse-error");
    expect(parse).toHaveLength(1);
    expect(parse[0]).toMatchObject({ nodeId: "agent:broken", line: 8, severity: "error" });
    expect(parse[0]!.message).toContain("broken.md:8: duplicated mapping key");
    expect(parse[0]!.message).toContain("Remove the repeated key");
    expect(parse[0]!.message).toContain("not read until this is fixed");
    expect(byRule("agent-missing-description").map((i) => i.nodeId)).toEqual(["agent:plain"]); // broken.md is not blamed for a "missing" description
  });
});
