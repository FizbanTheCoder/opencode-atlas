import type { TraceEntry, InvocationReport } from '../types.js';

/** Pattern matching `.opencode/skills/<name>/SKILL.md` file reads. */
const SKILL_PATH_RE = /\.opencode\/skills\/([^/]+)\/SKILL\.md$/;

const TASK_AGENT_KEYS = ['subagent_type', 'subagent', 'agent', 'name'];

/** Pull hidden-subagent names out of an OpenCode `task` tool payload. */
export function extractTaskSubagentNames(input: string): string[] {
  const names = new Set<string>();
  const at = /@([a-zA-Z][\w-]*)/g;
  let m: RegExpExecArray | null;
  while ((m = at.exec(input)) !== null) {
    if (m[1]) names.add(m[1]);
  }
  try {
    const parsed = JSON.parse(input) as Record<string, unknown>;
    for (const key of TASK_AGENT_KEYS) {
      const v = parsed[key];
      if (typeof v === 'string' && v.trim()) names.add(v.trim().replace(/^@/, ''));
    }
  } catch {
    /* not JSON — @mentions above still count */
  }
  return [...names];
}

/**
 * Build an invocation report from execution trace entries.
 *
 * Scans the trace to determine which skills were loaded (by detecting
 * `file_read` entries whose input matches a skill SKILL.md path), which
 * subagents were called (`subagent` type entries), and total tool call
 * counts by name.
 *
 * @param trace - Execution trace entries from an agent run.
 * @param agentName - Name of the agent that produced the trace.
 * @param expectedSkills - Skills that were expected to be loaded.
 * @param expectedSubagents - Subagents that were expected to be called.
 * @returns A report of what was actually invoked vs. what was expected.
 */
export function buildInvocationReport(
  trace: TraceEntry[],
  agentName: string,
  expectedSkills: string[],
  expectedSubagents: string[],
): InvocationReport {
  const skillsLoadedSet = new Set<string>();
  const subagentsCalledSet = new Set<string>();
  const toolCallCount: Record<string, number> = {};

  for (const entry of trace) {
    // Count every entry by type
    toolCallCount[entry.type] = (toolCallCount[entry.type] ?? 0) + 1;

    // Detect skill loads from file_read of SKILL.md paths
    if (entry.type === 'file_read' && entry.input) {
      const match = SKILL_PATH_RE.exec(entry.input);
      if (match?.[1]) {
        skillsLoadedSet.add(match[1]);
      }
    }

    // Detect subagent calls (native subtask parts)
    if (entry.type === 'subagent') {
      subagentsCalledSet.add(entry.name);
    }

    // OpenCode often records delegation as a `task` tool call, not a subtask part.
    if (entry.type === 'tool_call' && /^task$/i.test(entry.name) && entry.input) {
      for (const name of extractTaskSubagentNames(entry.input)) {
        subagentsCalledSet.add(name);
      }
    }
  }

  const skillsLoaded = [...skillsLoadedSet];
  const subagentsCalled = [...subagentsCalledSet];

  const skillsMissing = expectedSkills.filter(
    (s) => !skillsLoadedSet.has(s),
  );
  const subagentsMissing = expectedSubagents.filter(
    (s) => !subagentsCalledSet.has(s),
  );

  return {
    agentName,
    skillsLoaded,
    skillsExpected: expectedSkills,
    skillsMissing,
    subagentsCalled,
    subagentsExpected: expectedSubagents,
    subagentsMissing,
    toolCallCount,
  };
}
