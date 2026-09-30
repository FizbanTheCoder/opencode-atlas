import type { EdgeKind, NodeKind } from "../core/model.js";

/**
 * Bump on EVERY change to SYSTEM_PROMPT, buildUserMessage or RESULT_SCHEMA — it is part of the cache key
 * (src/enrich/cache.ts), so a bump invalidates every cached result and forces a re-analysis.
 */
export const PROMPT_VERSION = "1";

/** Names of entities that exist in the scanned project — the LLM must only refer to these. */
export interface KnownEntities {
  /** Canonical agent names (`test-wizard/test-wizard-tagger`) with their short aliases when unambiguous. */
  agents: { name: string; short?: string }[];
  skills: string[];
  commands: string[];
  /** Project-relative posix paths of state files. */
  stateFiles: string[];
}

export const EDGE_KINDS: readonly EdgeKind[] = ["delegates-to", "uses-skill", "invokes-command", "runs-script", "reads", "writes", "mentions"];

export const SYSTEM_PROMPT = `You analyse one prompt file of an OpenCode project (an agent, skill or command written in Markdown with YAML frontmatter) and report, as JSON, the relationships that are described in PROSE only.

A deterministic scanner has already extracted every relationship that is explicit in the text: \`@agent-name\` mentions, \`permission.task\` in frontmatter, skill names in backticks, paths to SKILL.md, \`node/bash/npm run <script>\`, \`/command\` invocations, file paths in backticks and markdown links, "Where you may write" sections. DO NOT report those again. Report only what the scanner cannot see:

- delegation described in words without an @mention ("pass the diff to the reviewer", "hand off to the composer subagent") → kind "delegates-to";
- a skill used by name in plain prose (no backticks, no path) → kind "uses-skill";
- a command invoked in prose ("run the archive command") → kind "invokes-command";
- reading or writing a STATE FILE with a verb ("update the checkpoint in test-wizard-state.json", "load progress from …") → kind "reads" or "writes" — this is the only case where you may report a file that is also in backticks, because the scanner records it as a bare mention without direction;
- anything else notable but weaker → kind "mentions".

Rules:
- "target" MUST be one of the names from the KNOWN ENTITIES list (copy it exactly; prefer the canonical agent name over the short alias). Do not invent names. If prose refers to something not in the list, you may still report it with a low confidence and the name as written — it will be flagged for a human.
- "evidence" MUST be a verbatim quote from the file, at most one line, copied character for character (no paraphrase, no ellipsis, no added words). A finding without a verbatim quote is discarded.
- "confidence" is 0..1: 0.9 for an unambiguous instruction, 0.6 for a strong implication, 0.3 for a hint.
- "summary": one sentence (max 25 words) saying what this prompt makes the model do. No preamble.
- "group": the family/subsystem this file belongs to (e.g. "test-wizard", "gauge", "opsx"), or "" if unclear; "groupConfidence" 0..1 (0 when group is "").
- "checkpoints": places where the agent stops and waits for a human decision (questions, approvals, "ask the user before…"). Quote or closely paraphrase each in ≤ 20 words. [] if none.
- "risks": destructive or irreversible actions, production URLs, missing guardrails, contradictions inside the prompt. ≤ 20 words each. [] if none.
- Return [] for findings when nothing beyond the static rules is described. Precision matters more than recall.`;

export const RESULT_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    group: { type: "string" },
    groupConfidence: { type: "number" },
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          target: { type: "string" },
          kind: { type: "string", enum: [...EDGE_KINDS] },
          evidence: { type: "string" },
          confidence: { type: "number" },
        },
        required: ["target", "kind", "evidence", "confidence"],
        additionalProperties: false,
      },
    },
    checkpoints: { type: "array", items: { type: "string" } },
    risks: { type: "array", items: { type: "string" } },
  },
  required: ["summary", "group", "groupConfidence", "findings", "checkpoints", "risks"],
  additionalProperties: false,
} as const;

export function formatKnownEntities(known: KnownEntities): string {
  const agents = known.agents.map((a) => (a.short && a.short !== a.name ? `${a.name} (short alias: ${a.short})` : a.name));
  const section = (title: string, items: string[]) => `${title} (${items.length}):\n${items.length ? items.map((x) => `- ${x}`).join("\n") : "- (none)"}`;
  return [
    "KNOWN ENTITIES of this project — the only valid targets:",
    section("agents", agents),
    section("skills", known.skills),
    section("commands", known.commands),
    section("state files", known.stateFiles),
  ].join("\n\n");
}

export function buildUserMessage(input: { nodeId: string; kind: NodeKind; path: string; content: string }): string {
  return [`FILE: ${input.path}`, `KIND: ${input.kind}`, `NODE: ${input.nodeId}`, "", "<file>", input.content, "</file>", "", "Report the prose-only relationships of this file as JSON."].join("\n");
}
