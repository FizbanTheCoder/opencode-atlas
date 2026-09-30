import { describe, expect, it } from "vitest";
import { evaluateTaskPermission, explicitTaskRules } from "../src/core/parsers/permission.js";
import { parseJsonc } from "../src/core/scanner.js";
import { parseMarkdown } from "../src/core/parsers/frontmatter.js";

describe("permission.task", () => {
  const task = { "*": "deny", "worker-*": "allow", "worker-b": "ask", "test-wizard/test-wizard-builder": "allow" };
  it("last matching rule wins", () => {
    expect(evaluateTaskPermission(task, "worker-a")).toBe("allow");
    expect(evaluateTaskPermission(task, "worker-b")).toBe("ask");
    expect(evaluateTaskPermission(task, "reviewer")).toBe("deny");
    expect(evaluateTaskPermission(task, "test-wizard/test-wizard-builder")).toBe("allow");
  });
  it("string form and unspecified", () => {
    expect(evaluateTaskPermission("allow", "x")).toBe("allow");
    expect(evaluateTaskPermission(undefined, "x")).toBeUndefined();
    expect(evaluateTaskPermission({ "worker-*": "allow" }, "other")).toBeUndefined();
  });
  it("explicit rules skip the bare wildcard", () => {
    expect(explicitTaskRules(task).map((r) => r.pattern)).toEqual(["worker-*", "worker-b", "test-wizard/test-wizard-builder"]);
  });
});

describe("parseJsonc", () => {
  it("strips comments and trailing commas but keeps strings intact", () => {
    const text = `{
      // line comment
      "url": "https://x.y/z", /* block */
      "list": [1, 2,],
      "s": "a // not a comment",
    }`;
    expect(parseJsonc(text)).toEqual({ url: "https://x.y/z", list: [1, 2], s: "a // not a comment" });
  });
});

describe("parseMarkdown", () => {
  it("reports where the body starts", () => {
    const p = parseMarkdown("---\ndescription: x\nmode: subagent\n---\n\nBody line");
    expect(p.hasFrontmatter).toBe(true);
    expect(p.data).toEqual({ description: "x", mode: "subagent" });
    expect(p.content.split("\n")[p.bodyStartLine - 5]).toBeDefined();
    expect(p.bodyStartLine).toBe(5);
  });
  it("handles files without frontmatter and a BOM", () => {
    const p = parseMarkdown("﻿# Title\nbody");
    expect(p.hasFrontmatter).toBe(false);
    expect(p.content.startsWith("# Title")).toBe(true);
  });
});
