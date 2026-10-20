import type { TraceEntry, InvocationReport } from '../types.js';

/** Pattern matching `.opencode/skills/<name>/SKILL.md` file reads (posix or Windows separators). */
const SKILL_PATH_RE = /\.opencode[\\/]skills[\\/]([^\\/]+)[\\/]SKILL\.md$/;

/** Pattern matching `.opencode/commands/<name>.md` file reads (posix or Windows separators). */
const COMMAND_PATH_RE = /\.opencode[\\/]commands[\\/]([^\\/]+)\.md$/;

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
 * @param expectedCommands - OpenCode commands expected to be loaded.
 * @returns A report of what was actually invoked vs. what was expected.
 */
function skillToolName(input: string): string | undefined {
  try {
    const parsed = JSON.parse(input) as { name?: unknown; id?: unknown };
    const v = typeof parsed.name === 'string' ? parsed.name : typeof parsed.id === 'string' ? parsed.id : undefined;
    return v?.trim() || undefined;
  } catch {
    return undefined;
  }
}

export function buildInvocationReport(
  trace: TraceEntry[],
  agentName: string,
  expectedSkills: string[],
  expectedSubagents: string[],
  expectedCommands: string[] = [],
): InvocationReport {
  const skillsLoadedSet = new Set<string>();
  const commandsLoadedSet = new Set<string>();
  const subagentsCalledSet = new Set<string>();
  const toolCallCount: Record<string, number> = {};

  for (const entry of trace) {
    // Count every entry by type
    toolCallCount[entry.type] = (toolCallCount[entry.type] ?? 0) + 1;

    // Detect skill / command loads from file_read paths
    if (entry.type === 'file_read' && entry.input) {
      const skillMatch = SKILL_PATH_RE.exec(entry.input);
      if (skillMatch?.[1]) {
        skillsLoadedSet.add(skillMatch[1]);
      }
      const commandMatch = COMMAND_PATH_RE.exec(entry.input);
      if (commandMatch?.[1]) {
        commandsLoadedSet.add(commandMatch[1]);
      }
    }

    // OpenCode's `skill` tool: v1 passes {"name": …}, v2 {"id": …}
    if (entry.type === 'tool_call' && /^skill$/i.test(entry.name) && entry.input) {
      const loaded = skillToolName(entry.input);
      if (loaded) skillsLoadedSet.add(loaded);
    }

    // Detect subagent calls (native subtask parts)
    if (entry.type === 'subagent') {
      subagentsCalledSet.add(entry.name);
    }

    // OpenCode often records delegation as a `task` tool call, not a subtask part.
    // v1 calls the delegation tool `task`, OpenCode 2 `subagent` ({ agent, description, prompt }).
    if (entry.type === 'tool_call' && /^(task|subagent)$/i.test(entry.name) && entry.input) {
      for (const name of extractTaskSubagentNames(entry.input)) {
        subagentsCalledSet.add(name);
      }
    }
  }

  const skillsLoaded = [...skillsLoadedSet];
  const commandsLoaded = [...commandsLoadedSet];
  const subagentsCalled = [...subagentsCalledSet];

  const skillsMissing = expectedSkills.filter(
    (s) => !skillsLoadedSet.has(s),
  );
  const commandsMissing = expectedCommands.filter(
    (s) => !commandsLoadedSet.has(s),
  );
  const subagentsMissing = expectedSubagents.filter(
    (s) => !subagentsCalledSet.has(s),
  );

  return {
    agentName,
    skillsLoaded,
    skillsExpected: expectedSkills,
    skillsMissing,
    commandsLoaded,
    commandsExpected: expectedCommands,
    commandsMissing,
    subagentsCalled,
    subagentsExpected: expectedSubagents,
    subagentsMissing,
    toolCallCount,
  };
}
